import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createSupabaseMock, filterValue, type SupabaseMock } from '../helpers/supabase-mock'

const g = vi.hoisted(() => ({
  supabase: null as unknown as SupabaseMock,
  push: vi.fn(async () => undefined),
  download: vi.fn(),
}))
vi.mock('@/lib/supabase/server', () => ({ createAdminClient: () => g.supabase.client }))
vi.mock('@/lib/sales/push', () => ({ sendSalesPush: g.push }))
vi.mock('@/lib/sales/connection', () => ({
  getSalesConnection: async () => ({ wabaId: 'w', phoneNumberId: 'pn-vendas', token: 'tok', displayPhoneNumber: null, verifiedName: null, templatesSeededAt: null }),
}))
vi.mock('@/lib/bot/insurance-card', () => ({ downloadWhatsAppMedia: g.download }))
vi.mock('@sentry/nextjs', () => ({ captureException: vi.fn() }))

import { handleSalesWebhook, parseSalesInbound, mapMetaStatus } from '@/lib/sales/webhook'

const contacts = [{ wa_id: '5571999990000', profile: { name: 'Ana' } }]

beforeEach(() => {
  g.push.mockClear()
  g.download.mockReset()
  g.supabase = createSupabaseMock({
    sales_leads: { select: { data: { display_name: null, profile_name: 'Ana', phone: '5571999990000' } } },
  })
  g.supabase.rpc.mockImplementation(async (fn: string) =>
    fn === 'sales_record_inbound' ? { data: [{ message_id: 'm1', lead_id: 'l1' }], error: null } : { data: null, error: null }
  )
})

describe('parseSalesInbound', () => {
  it('tipo que a Meta não repassa: explica em vez de "[mensagem não suportada]"', () => {
    expect(parseSalesInbound({ type: 'unsupported', unsupported: { type: 'poll' } }).body).toContain('enquete')
    expect(parseSalesInbound({ type: 'unsupported', errors: [{ code: 131051 }] }).body).toContain('peça para reenviar')
    expect(parseSalesInbound({ type: 'request_welcome' }).body).toBe('[a pessoa abriu a conversa e ainda não escreveu nada]')
  })

  it('tipo desconhecido guarda o nome do tipo para dar para investigar', () => {
    expect(parseSalesInbound({ type: 'novo_tipo' })).toMatchObject({ type: 'outro', body: '[tipo de mensagem que o sistema ainda não mostra: novo_tipo]' })
  })

  it('interactive sem título cai em [mensagem]', () => {
    expect(parseSalesInbound({ type: 'interactive', interactive: {} })).toMatchObject({ type: 'text', body: '[mensagem]' })
  })

  it('texto, mídia, botão e tipos sem suporte', () => {
    expect(parseSalesInbound({ type: 'text', text: { body: 'oi' } })).toMatchObject({ type: 'text', body: 'oi', mediaId: null })
    expect(parseSalesInbound({ type: 'audio', audio: { id: 'a1', mime_type: 'audio/ogg; codecs=opus' } })).toMatchObject({ type: 'audio', mediaId: 'a1', mime: 'audio/ogg' })
    expect(parseSalesInbound({ type: 'document', document: { id: 'd1', mime_type: 'application/pdf', filename: 'x.pdf', caption: 'c' } }))
      .toMatchObject({ type: 'document', mediaId: 'd1', filename: 'x.pdf', body: 'c' })
    expect(parseSalesInbound({ type: 'sticker', sticker: { id: 's1', mime_type: 'image/webp' } })).toMatchObject({ type: 'image', mediaId: 's1' })
    expect(parseSalesInbound({ type: 'button', button: { text: 'Quero' } })).toMatchObject({ type: 'text', body: 'Quero' })
    expect(parseSalesInbound({ type: 'location', location: {} })).toMatchObject({ type: 'outro', body: '[localização]' })
  })
})

describe('mapMetaStatus', () => {
  it('traduz os status da Meta', () => {
    expect(mapMetaStatus('sent')).toBe('enviada')
    expect(mapMetaStatus('delivered')).toBe('entregue')
    expect(mapMetaStatus('read')).toBe('lida')
    expect(mapMetaStatus('failed')).toBe('falhou')
    expect(mapMetaStatus('deleted')).toBeNull()
  })
})

describe('handleSalesWebhook', () => {
  it('grava a mensagem recebida pelo RPC e avisa por push', async () => {
    await handleSalesWebhook({
      contacts,
      messages: [{ id: 'wamid.1', from: '5571999990000', timestamp: '1764331200', type: 'text', text: { body: 'Oi, quero saber' } }],
    })
    expect(g.supabase.rpc).toHaveBeenCalledWith('sales_record_inbound', expect.objectContaining({
      p_phone: '5571999990000', p_profile_name: 'Ana', p_whatsapp_id: 'wamid.1', p_type: 'text',
      p_body: 'Oi, quero saber', p_preview: 'Oi, quero saber', p_at: '2025-11-28T12:00:00.000Z',
    }))
    expect(g.push).toHaveBeenCalledWith({ title: 'Ana', body: 'Oi, quero saber', url: '/admin/conversas?lead=l1' })
  })

  it('mensagem repetida (RPC sem linhas) não avisa de novo', async () => {
    g.supabase.rpc.mockResolvedValue({ data: [], error: null })
    await handleSalesWebhook({ contacts, messages: [{ id: 'wamid.1', from: '5571999990000', type: 'text', text: { body: 'x' } }] })
    expect(g.push).not.toHaveBeenCalled()
  })

  it('baixa a mídia e guarda no bucket', async () => {
    g.download.mockResolvedValue({ ok: true, bytes: new ArrayBuffer(4), mime: 'audio/ogg' })
    await handleSalesWebhook({ contacts, messages: [{ id: 'wamid.2', from: '5571999990000', type: 'audio', audio: { id: 'a1', mime_type: 'audio/ogg' } }] })
    expect(g.download).toHaveBeenCalledWith('a1', 'tok', fetch, expect.objectContaining({ maxBytes: 100 * 1024 * 1024 }))
    expect(g.supabase.storage.upload).toHaveBeenCalledWith('l1/m1.ogg', expect.any(ArrayBuffer), { contentType: 'audio/ogg', upsert: true })
    const upd = g.supabase.callsTo('sales_messages', 'update')[0]
    expect(upd.payload).toEqual({ media_path: 'l1/m1.ogg', media_mime: 'audio/ogg' })
    expect(g.push).toHaveBeenCalledWith(expect.objectContaining({ body: '[áudio]' }))
  })

  it('falha no download marca mídia indisponível', async () => {
    g.download.mockResolvedValue({ ok: false, reason: 'download_failed' })
    await handleSalesWebhook({ contacts, messages: [{ id: 'wamid.3', from: '5571999990000', type: 'image', image: { id: 'i1', mime_type: 'image/jpeg' } }] })
    const upd = g.supabase.callsTo('sales_messages', 'update')[0]
    expect(upd.payload).toEqual({ error: 'mídia indisponível' })
    expect(filterValue(upd, 'eq', 'id')).toBe('m1')
  })

  it('aplica status pelo RPC, com o erro da Meta em falha', async () => {
    await handleSalesWebhook({
      statuses: [
        { id: 'wamid.9', status: 'read' },
        { id: 'wamid.8', status: 'failed', errors: [{ title: 'Re-engagement message', error_data: { details: 'janela fechada' } }] },
      ],
    })
    expect(g.supabase.rpc).toHaveBeenCalledWith('sales_apply_status', { p_whatsapp_id: 'wamid.9', p_status: 'lida', p_error: null })
    expect(g.supabase.rpc).toHaveBeenCalledWith('sales_apply_status', { p_whatsapp_id: 'wamid.8', p_status: 'falhou', p_error: 'janela fechada' })
  })

  it('falha na mídia ainda avisa por push e marca indisponível', async () => {
    g.download.mockRejectedValue(new Error('boom'))
    await handleSalesWebhook({ contacts, messages: [{ id: 'wamid.4', from: '5571999990000', type: 'audio', audio: { id: 'a1', mime_type: 'audio/ogg' } }] })
    expect(g.push).toHaveBeenCalledTimes(1)
    const upd = g.supabase.callsTo('sales_messages', 'update')[0]
    expect(upd.payload).toEqual({ error: 'mídia indisponível' })
  })

  it('avisa por push antes de baixar a mídia', async () => {
    g.download.mockResolvedValue({ ok: false, reason: 'download_failed' })
    await handleSalesWebhook({ contacts, messages: [{ id: 'wamid.5', from: '5571999990000', type: 'image', image: { id: 'i1', mime_type: 'image/jpeg' } }] })
    expect(g.push.mock.invocationCallOrder[0]).toBeLessThan(g.download.mock.invocationCallOrder[0])
  })

  it('ignora mensagem de grupo', async () => {
    await handleSalesWebhook({ messages: [{ id: 'g1', from: '1', group_id: 'grp', type: 'text', text: { body: 'x' } }] })
    expect(g.supabase.rpc).not.toHaveBeenCalled()
  })
})
