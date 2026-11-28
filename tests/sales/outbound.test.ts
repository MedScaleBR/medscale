import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createSupabaseMock, filterValue, type SupabaseMock } from '../helpers/supabase-mock'
import { MetaApiError } from '@/lib/meta/graph'

const g = vi.hoisted(() => ({
  supabase: null as unknown as SupabaseMock,
  conn: { wabaId: 'waba', phoneNumberId: 'pn', token: 'tok' } as Record<string, string> | null,
  sendText: vi.fn(),
  sendTemplate: vi.fn(),
  upload: vi.fn(),
  sendMedia: vi.fn(),
}))
vi.mock('@/lib/supabase/server', () => ({ createAdminClient: () => g.supabase.client }))
vi.mock('@/lib/sales/connection', () => ({ getSalesConnection: async () => g.conn }))
vi.mock('@/lib/sales/meta', () => ({
  sendSalesText: g.sendText,
  sendSalesTemplate: g.sendTemplate,
  uploadSalesMedia: g.upload,
  sendSalesMedia: g.sendMedia,
  listApprovedTemplates: async () => [
    { name: 'medscale_retomar_conversa', language: 'pt_BR', category: 'MARKETING', body: 'Oi, {{1}}!', variableCount: 1, supported: true, reason: null },
    { name: 'com_midia', language: 'pt_BR', category: 'MARKETING', body: 'x', variableCount: 0, supported: false, reason: 'cabeçalho com mídia' },
  ],
}))

import { sendFromPanel, retrySend, parseOutboundRequest } from '@/lib/sales/outbound'

const now = new Date('2026-11-28T12:00:00Z')
const openLead = { id: 'l1', phone: '5571999990000', last_inbound_at: '2026-11-28T10:00:00Z' }
const closedLead = { ...openLead, last_inbound_at: '2026-11-26T10:00:00Z' }

function mock(lead: Record<string, unknown> | null, extra: Record<string, unknown> = {}) {
  g.supabase = createSupabaseMock({
    sales_leads: { select: { data: lead } },
    sales_messages: { insert: { data: { id: 'm1' } } },
    ...extra,
  })
}

beforeEach(() => {
  g.conn = { wabaId: 'waba', phoneNumberId: 'pn', token: 'tok' }
  for (const f of [g.sendText, g.sendTemplate, g.upload, g.sendMedia]) f.mockReset()
  mock(openLead)
})

describe('parseOutboundRequest', () => {
  it('valida o formato', () => {
    expect(parseOutboundRequest({ type: 'text', body: '  oi ' })).toEqual({ type: 'text', body: 'oi' })
    expect(parseOutboundRequest({ type: 'text', body: '   ' })).toBeNull()
    expect(parseOutboundRequest({ type: 'template', templateName: 't', language: 'pt_BR', variables: ['a'] }))
      .toEqual({ type: 'template', templateName: 't', language: 'pt_BR', variables: ['a'] })
    expect(parseOutboundRequest({ type: 'media', mediaPath: 'l1/x.pdf', mime: 'application/pdf' }))
      .toEqual({ type: 'media', mediaPath: 'l1/x.pdf', mime: 'application/pdf', filename: null, caption: null })
    expect(parseOutboundRequest({ type: 'outra' })).toBeNull()
  })
})

describe('sendFromPanel', () => {
  it('texto com janela aberta: grava enviando, envia e marca enviada', async () => {
    g.sendText.mockResolvedValue('wamid.1')
    const r = await sendFromPanel({ leadId: 'l1', request: { type: 'text', body: 'oi' }, userId: 'u1', now })
    expect(r).toEqual({ ok: true, messageId: 'm1' })
    expect(g.supabase.callsTo('sales_messages', 'insert')[0].payload).toMatchObject({
      lead_id: 'l1', direction: 'out', type: 'text', body: 'oi', status: 'enviando', sent_by: 'u1',
    })
    expect(g.sendText).toHaveBeenCalledWith({ phoneNumberId: 'pn', token: 'tok', to: '5571999990000', body: 'oi' })
    const upd = g.supabase.callsTo('sales_messages', 'update')[0]
    expect(upd.payload).toEqual({ whatsapp_id: 'wamid.1', status: 'enviada', error: null })
    expect(g.supabase.callsTo('sales_leads', 'update')[0].payload).toMatchObject({ last_message_preview: 'oi' })
  })

  it('texto com janela fechada é recusado sem chamar a Meta', async () => {
    mock(closedLead)
    const r = await sendFromPanel({ leadId: 'l1', request: { type: 'text', body: 'oi' }, userId: 'u1', now })
    expect(r).toMatchObject({ ok: false, status: 422 })
    expect(g.sendText).not.toHaveBeenCalled()
    expect(g.supabase.callsTo('sales_messages', 'insert')).toHaveLength(0)
  })

  it('template com janela fechada é aceito e grava o texto renderizado', async () => {
    mock(closedLead)
    g.sendTemplate.mockResolvedValue('wamid.2')
    const r = await sendFromPanel({
      leadId: 'l1', userId: 'u1', now,
      request: { type: 'template', templateName: 'medscale_retomar_conversa', language: 'pt_BR', variables: ['Ana'] },
    })
    expect(r.ok).toBe(true)
    expect(g.supabase.callsTo('sales_messages', 'insert')[0].payload).toMatchObject({
      type: 'template', body: 'Oi, Ana!', template_name: 'medscale_retomar_conversa', template_language: 'pt_BR', template_variables: ['Ana'],
    })
  })

  it('template inexistente, sem suporte ou com variável faltando é recusado', async () => {
    const base = { leadId: 'l1', userId: 'u1', now }
    expect(await sendFromPanel({ ...base, request: { type: 'template', templateName: 'nao_existe', language: 'pt_BR', variables: [] } })).toMatchObject({ ok: false, status: 400 })
    expect(await sendFromPanel({ ...base, request: { type: 'template', templateName: 'com_midia', language: 'pt_BR', variables: [] } })).toMatchObject({ ok: false, status: 400 })
    expect(await sendFromPanel({ ...base, request: { type: 'template', templateName: 'medscale_retomar_conversa', language: 'pt_BR', variables: [' '] } })).toMatchObject({ ok: false, status: 400 })
  })

  it('mídia: baixa do bucket, sobe para a Meta e envia', async () => {
    const blob = new Blob([new Uint8Array(10)], { type: 'application/pdf' })
    g.supabase.storage.download.mockResolvedValue({ data: blob, error: null })
    g.upload.mockResolvedValue('media-1')
    g.sendMedia.mockResolvedValue('wamid.3')
    const r = await sendFromPanel({
      leadId: 'l1', userId: 'u1', now,
      request: { type: 'media', mediaPath: 'l1/abc.pdf', mime: 'application/pdf', filename: 'proposta.pdf', caption: 'Segue' },
    })
    expect(r.ok).toBe(true)
    expect(g.sendMedia).toHaveBeenCalledWith(expect.objectContaining({ kind: 'document', mediaId: 'media-1', filename: 'proposta.pdf', caption: 'Segue' }))
    expect(g.supabase.callsTo('sales_messages', 'insert')[0].payload).toMatchObject({ type: 'document', media_path: 'l1/abc.pdf' })
  })

  it('mídia de outro lead ou acima do limite é recusada', async () => {
    const other = await sendFromPanel({ leadId: 'l1', userId: 'u1', now, request: { type: 'media', mediaPath: 'l2/x.pdf', mime: 'application/pdf', filename: null, caption: null } })
    expect(other).toMatchObject({ ok: false, status: 400 })
    g.supabase.storage.download.mockResolvedValue({ data: new Blob([new Uint8Array(6 * 1024 * 1024)]), error: null })
    const big = await sendFromPanel({ leadId: 'l1', userId: 'u1', now, request: { type: 'media', mediaPath: 'l1/x.png', mime: 'image/png', filename: null, caption: null } })
    expect(big).toMatchObject({ ok: false, status: 400 })
  })

  it('erro da Meta marca falhou e avisa token expirado', async () => {
    g.sendText.mockRejectedValue(new MetaApiError('Session expired', 190, null, 401))
    const r = await sendFromPanel({ leadId: 'l1', request: { type: 'text', body: 'oi' }, userId: 'u1', now })
    expect(r).toMatchObject({ ok: false, status: 502, tokenExpired: true, messageId: 'm1' })
    expect(g.supabase.callsTo('sales_messages', 'update')[0].payload).toEqual({ status: 'falhou', error: 'Session expired' })
  })

  it('sem número conectado devolve 409', async () => {
    g.conn = null
    expect(await sendFromPanel({ leadId: 'l1', request: { type: 'text', body: 'oi' }, userId: 'u1', now })).toMatchObject({ ok: false, status: 409 })
  })
})

describe('retrySend', () => {
  it('reenvia a mesma linha que falhou', async () => {
    g.supabase = createSupabaseMock({
      sales_messages: { select: { data: { id: 'm9', lead_id: 'l1', direction: 'out', status: 'falhou', type: 'text', body: 'oi' } } },
      sales_leads: { select: { data: openLead } },
    })
    g.sendText.mockResolvedValue('wamid.9')
    const r = await retrySend({ messageId: 'm9', userId: 'u1', now })
    expect(r).toEqual({ ok: true, messageId: 'm9' })
    expect(g.supabase.callsTo('sales_messages', 'insert')).toHaveLength(0)
    const updates = g.supabase.callsTo('sales_messages', 'update')
    expect(updates[0].payload).toEqual({ status: 'enviando', error: null, sent_by: 'u1' })
    expect(filterValue(updates[1], 'eq', 'id')).toBe('m9')
  })

  it('não reenvia mensagem que não falhou', async () => {
    g.supabase = createSupabaseMock({ sales_messages: { select: { data: { id: 'm9', lead_id: 'l1', direction: 'out', status: 'lida', type: 'text', body: 'oi' } } } })
    expect(await retrySend({ messageId: 'm9', userId: 'u1', now })).toMatchObject({ ok: false, status: 409 })
  })
})
