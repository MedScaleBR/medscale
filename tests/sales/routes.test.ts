import { describe, it, expect, beforeEach, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'
import { createSupabaseMock, type SupabaseMock } from '../helpers/supabase-mock'

const g = vi.hoisted(() => ({
  supabase: null as unknown as SupabaseMock,
  isAdmin: true,
  send: vi.fn(),
  retry: vi.fn(),
  templates: vi.fn(),
}))
vi.mock('@/lib/supabase/server', () => ({ createAdminClient: () => g.supabase.client, createClient: async () => g.supabase.client }))
vi.mock('@/lib/admin/require-admin', () => ({
  requireMedscaleAdmin: async () =>
    g.isAdmin ? { supabase: g.supabase.client, user: { id: 'u1' } } : { error: NextResponse.json({ error: 'Acesso negado' }, { status: 403 }) },
}))
vi.mock('@/lib/sales/outbound', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/sales/outbound')>()
  return { ...actual, sendFromPanel: g.send, retrySend: g.retry }
})
vi.mock('@/lib/sales/connection', () => ({ getSalesConnection: async () => ({ wabaId: 'w', token: 't' }) }))
vi.mock('@/lib/sales/meta', () => ({ listApprovedTemplates: (...a: unknown[]) => g.templates(...a) }))

import { POST as postMessage } from '@/app/api/admin/sales/messages/route'
import { POST as postConversation } from '@/app/api/admin/sales/conversations/route'
import { POST as postUpload } from '@/app/api/admin/sales/uploads/route'
import { GET as getTemplates } from '@/app/api/admin/sales/templates/route'
import { MetaApiError } from '@/lib/meta/graph'
import { GET as getMedia } from '@/app/api/admin/sales/media/[id]/route'

const json = (url: string, body: unknown) => new NextRequest(url, { method: 'POST', body: JSON.stringify(body) })

beforeEach(() => {
  g.isAdmin = true
  g.send.mockReset()
  g.retry.mockReset()
  g.templates.mockReset().mockResolvedValue([{ name: 't' }])
  g.supabase = createSupabaseMock()
})

describe('POST /messages', () => {
  it('recusa quem não é admin', async () => {
    g.isAdmin = false
    expect((await postMessage(json('http://x/api/admin/sales/messages', { leadId: 'l1', type: 'text', body: 'oi' }))).status).toBe(403)
  })
  it('recusa corpo inválido', async () => {
    expect((await postMessage(json('http://x', { leadId: 'l1', type: 'text', body: ' ' }))).status).toBe(400)
  })
  it('repassa o status do núcleo', async () => {
    g.send.mockResolvedValue({ ok: false, status: 422, error: 'janela' })
    const res = await postMessage(json('http://x', { leadId: 'l1', type: 'text', body: 'oi' }))
    expect(res.status).toBe(422)
    expect(g.send).toHaveBeenCalledWith({ leadId: 'l1', request: { type: 'text', body: 'oi' }, userId: 'u1' })
  })
})

describe('POST /conversations', () => {
  it('normaliza o telefone, cria o lead e manda o template', async () => {
    g.supabase = createSupabaseMock({ sales_leads: { upsert: { data: { id: 'l9' } } } })
    g.send.mockResolvedValue({ ok: true, messageId: 'm1' })
    const res = await postConversation(json('http://x', { phone: '(71) 99999-0000', templateName: 't', language: 'pt_BR', variables: ['Ana'] }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, leadId: 'l9' })
    const upsert = g.supabase.callsTo('sales_leads', 'upsert')[0]
    expect(upsert.payload).toEqual({ phone: '5571999990000' })
    expect(g.send).toHaveBeenCalledWith(expect.objectContaining({ leadId: 'l9', request: expect.objectContaining({ type: 'template' }) }))
  })
  it('reaproveita o lead do mesmo celular sem o 9 em vez de criar outro', async () => {
    g.supabase = createSupabaseMock({ sales_leads: { select: { data: { id: 'l-antigo' } } } })
    g.send.mockResolvedValue({ ok: true, messageId: 'm1' })
    const res = await postConversation(json('http://x', { phone: '(71) 99999-0000', templateName: 't', language: 'pt_BR', variables: ['Ana'] }))
    expect(await res.json()).toEqual({ ok: true, leadId: 'l-antigo' })
    const find = g.supabase.callsTo('sales_leads', 'select')[0]
    expect(find.filters).toContainEqual(['in', 'phone', ['5571999990000', '557199990000']])
    expect(g.supabase.callsTo('sales_leads', 'upsert')).toHaveLength(0)
    expect(g.send).toHaveBeenCalledWith(expect.objectContaining({ leadId: 'l-antigo' }))
  })
  it('recusa telefone inválido', async () => {
    expect((await postConversation(json('http://x', { phone: '123', templateName: 't', language: 'pt_BR', variables: [] }))).status).toBe(400)
  })
})

describe('POST /uploads', () => {
  it('recusa formato e tamanho fora da regra', async () => {
    expect((await postUpload(json('http://x', { leadId: '11111111-1111-4111-8111-111111111111', filename: 'a.webm', mime: 'audio/webm', size: 10 }))).status).toBe(400)
    expect((await postUpload(json('http://x', { leadId: '11111111-1111-4111-8111-111111111111', filename: 'a.png', mime: 'image/png', size: 6 * 1024 * 1024 }))).status).toBe(400)
  })
  it('recusa leadId que não é UUID', async () => {
    expect((await postUpload(json('http://x', { leadId: '../x', filename: 'a.pdf', mime: 'application/pdf', size: 10 }))).status).toBe(400)
  })
  it('gera URL assinada num caminho do lead', async () => {
    const res = await postUpload(json('http://x', { leadId: '11111111-1111-4111-8111-111111111111', filename: 'proposta.pdf', mime: 'application/pdf', size: 1000 }))
    expect(res.status).toBe(200)
    const path = g.supabase.storage.createSignedUploadUrl.mock.calls[0][0] as string
    expect(path).toMatch(/^11111111-1111-4111-8111-111111111111\/[0-9a-f-]{36}\.pdf$/)
  })
})

describe('GET /media/[id]', () => {
  it('redireciona para URL assinada', async () => {
    g.supabase = createSupabaseMock({ sales_messages: { select: { data: { media_path: 'l1/m1.ogg' } } } })
    const res = await getMedia(new NextRequest('http://x'), { params: Promise.resolve({ id: 'm1' }) })
    expect(res.status).toBe(302)
    expect(g.supabase.storage.createSignedUrl).toHaveBeenCalledWith('l1/m1.ogg', 300)
  })
  it('404 sem mídia', async () => {
    g.supabase = createSupabaseMock({ sales_messages: { select: { data: { media_path: null } } } })
    expect((await getMedia(new NextRequest('http://x'), { params: Promise.resolve({ id: 'm1' }) })).status).toBe(404)
  })
})

describe('GET /templates', () => {
  it('lista os templates', async () => {
    const res = await getTemplates()
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ templates: [{ name: 't' }] })
  })
  it('marca tokenExpired no 502 quando a Meta devolve erro 190', async () => {
    g.templates.mockRejectedValue(new MetaApiError('token expirado', 190, null, 401))
    const res = await getTemplates()
    expect(res.status).toBe(502)
    expect((await res.json()).tokenExpired).toBe(true)
  })
  it('tokenExpired false em outras falhas', async () => {
    g.templates.mockRejectedValue(new Error('boom'))
    const res = await getTemplates()
    expect(res.status).toBe(502)
    expect((await res.json()).tokenExpired).toBe(false)
  })
})
