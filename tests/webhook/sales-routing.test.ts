import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createHmac } from 'crypto'
import { createSupabaseMock, type SupabaseMock } from '../helpers/supabase-mock'
import type { MockFn } from '../helpers/types'

const g = vi.hoisted(() => ({
  supabase: null as unknown as SupabaseMock,
  afterCallbacks: [] as Array<() => unknown>,
  processIncomingMessage: null as unknown as MockFn,
  handleUnsupportedMessage: null as unknown as MockFn,
  recordBusinessEcho: vi.fn(async () => undefined),
  resolveClinicSender: vi.fn(),
  processClinicReplyMessage: vi.fn(),
  notifyOutsourcedIssue: vi.fn(),
  parseReferral: vi.fn(),
  recordAttribution: vi.fn(),
  checkRateLimit: vi.fn(),
  confirmReminderAppointment: vi.fn(),
  sendWhatsAppMessage: vi.fn(async () => undefined),
}))

// `after()` só funciona dentro de um request scope do Next — aqui ele vira uma
// fila, executada à mão depois da resposta.
vi.mock('next/server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('next/server')>()
  return { ...actual, after: (fn: () => unknown) => g.afterCallbacks.push(fn) }
})
vi.mock('@/lib/supabase/server', () => ({
  createAdminClient: () => g.supabase.client,
  createClient: async () => g.supabase.client,
}))
vi.mock('@/lib/llm/agent', () => ({
  processIncomingMessage: (...args: unknown[]) => g.processIncomingMessage(...args),
  handleUnsupportedMessage: (...args: unknown[]) => g.handleUnsupportedMessage(...args),
  recordBusinessEcho: g.recordBusinessEcho,
}))
vi.mock('@/lib/finance/agent', () => ({ processFinancialMessage: vi.fn(), sendFinanceReply: vi.fn() }))
vi.mock('@/lib/finance/respond', () => ({ buildUnsupportedTypeMessage: () => 'Só entendo texto.' }))
vi.mock('@/lib/whatsapp/send', () => ({ sendWhatsAppMessage: g.sendWhatsAppMessage }))
vi.mock('@/lib/crypto', () => ({
  decryptToken: (t: string) => t.replace(/^enc:/, ''),
  encryptToken: (t: string) => `enc:${t}`,
}))
vi.mock('@/lib/outsourced/clinic-reply', () => ({
  resolveClinicSender: g.resolveClinicSender,
  processClinicReplyMessage: g.processClinicReplyMessage,
}))
vi.mock('@/lib/outsourced/notify', () => ({ notifyOutsourcedIssue: g.notifyOutsourcedIssue }))
vi.mock('@/lib/whatsapp/referral', () => ({ parseReferral: g.parseReferral, recordAttribution: g.recordAttribution }))
vi.mock('@/lib/rate-limit/webhook', () => ({
  checkRateLimit: g.checkRateLimit,
  RATE_LIMIT_NOTICE_MESSAGE: 'Calma!',
}))
vi.mock('@/lib/whatsapp/confirm-appointment', () => ({ confirmReminderAppointment: g.confirmReminderAppointment }))

import { POST } from '@/app/api/whatsapp/webhook/route'

const s = vi.hoisted(() => ({
  handleSalesWebhook: vi.fn(async () => undefined),
  // cached: o que o cache de 60 s devolve; fresh: o que o banco devolve agora.
  cached: 'pn-vendas' as string | null | Error,
  fresh: 'pn-vendas' as string | null | Error,
  lookups: [] as Array<{ fresh?: boolean }>,
}))
vi.mock('@/lib/sales/connection', () => ({
  getSalesPhoneNumberId: async (opts: { fresh?: boolean } = {}) => {
    s.lookups.push(opts)
    const v = opts.fresh ? s.fresh : s.cached
    if (v instanceof Error) throw v
    return v
  },
}))
vi.mock('@/lib/sales/webhook', () => ({ handleSalesWebhook: s.handleSalesWebhook }))

import { NextRequest } from 'next/server'

const SECRET = 'global-app-secret'
const sign = (body: string) => 'sha256=' + createHmac('sha256', SECRET).update(body).digest('hex')
const post = (value: Record<string, unknown>) => {
  const body = JSON.stringify({ entry: [{ changes: [{ value: { metadata: { phone_number_id: 'pn-vendas' }, ...value } }] }] })
  return POST(new NextRequest('http://localhost/api/whatsapp/webhook', { method: 'POST', body, headers: { 'x-hub-signature-256': sign(body) } }))
}

beforeEach(() => {
  vi.stubEnv('META_APP_SECRET', SECRET)
  g.afterCallbacks = []
  g.processIncomingMessage = vi.fn()
  g.handleUnsupportedMessage = vi.fn()
  g.checkRateLimit.mockClear()
  g.recordBusinessEcho.mockClear()
  g.supabase = createSupabaseMock()
  s.handleSalesWebhook.mockClear()
  s.cached = 'pn-vendas'
  s.fresh = 'pn-vendas'
  s.lookups = []
})
afterEach(() => vi.unstubAllEnvs())

describe('número comercial no webhook', () => {
  it('vai para o módulo comercial e nada da Clara roda', async () => {
    const value = { contacts: [], messages: [{ id: 'w1', from: '5571999990000', type: 'text', text: { body: 'oi' } }] }
    const res = await post(value)
    expect(res.status).toBe(200)
    for (const fn of g.afterCallbacks) await fn()
    expect(s.handleSalesWebhook).toHaveBeenCalledWith(expect.objectContaining({ messages: value.messages }))
    expect(g.processIncomingMessage).not.toHaveBeenCalled()
    expect(g.handleUnsupportedMessage).not.toHaveBeenCalled()
    expect(g.recordBusinessEcho).not.toHaveBeenCalled()
    expect(g.checkRateLimit).not.toHaveBeenCalled()
    expect(g.supabase.callsTo('bot_config')).toHaveLength(0)
    expect(g.supabase.callsTo('webhook_logs')).toHaveLength(0)
  })

  it('status também vai para o módulo comercial', async () => {
    await post({ statuses: [{ id: 'w1', status: 'read' }] })
    for (const fn of g.afterCallbacks) await fn()
    expect(s.handleSalesWebhook).toHaveBeenCalledTimes(1)
  })

  it('assinatura inválida é recusada antes do desvio', async () => {
    const body = JSON.stringify({ entry: [{ changes: [{ value: { metadata: { phone_number_id: 'pn-vendas' } } }] }] })
    const res = await POST(new NextRequest('http://localhost/api/whatsapp/webhook', { method: 'POST', body, headers: { 'x-hub-signature-256': 'sha256=errada' } }))
    expect(res.status).toBe(401)
    expect(s.handleSalesWebhook).not.toHaveBeenCalled()
  })

  it('echo do app no número comercial vai para o módulo comercial, não para recordBusinessEcho', async () => {
    const value = { message_echoes: [{ id: 'e1', from: 'pn-vendas', to: '5571999990000', type: 'text', text: { body: 'oi' }, timestamp: '1700000000' }] }
    const res = await post(value)
    expect(res.status).toBe(200)
    for (const fn of g.afterCallbacks) await fn()
    expect(s.handleSalesWebhook).toHaveBeenCalledWith(expect.objectContaining({ message_echoes: value.message_echoes }))
    expect(g.recordBusinessEcho).not.toHaveBeenCalled()
  })

  it('null no cache e número recém-conectado: o recheck fresco desvia para o comercial', async () => {
    s.cached = null
    g.supabase = createSupabaseMock({ bot_config: { select: { data: null } } })
    const value = { contacts: [], messages: [{ id: 'w1', from: '5571999990000', type: 'text', text: { body: 'oi' } }] }
    const res = await post(value)
    expect(res.status).toBe(200)
    for (const fn of g.afterCallbacks) await fn()
    expect(s.lookups).toContainEqual({ fresh: true })
    expect(s.handleSalesWebhook).toHaveBeenCalledWith(expect.objectContaining({ messages: value.messages }))
    expect(g.processIncomingMessage).not.toHaveBeenCalled()
    expect(g.supabase.callsTo('webhook_logs')).toHaveLength(0)
  })

  it('número que não é nem comercial nem de clínica continua account_not_found', async () => {
    s.cached = null
    s.fresh = null
    g.supabase = createSupabaseMock({ bot_config: { select: { data: null } } })
    const res = await post({ contacts: [], messages: [{ id: 'w1', from: '5571999990000', type: 'text', text: { body: 'oi' } }] })
    expect(await res.json()).toEqual({ status: 'account_not_found' })
    expect(s.handleSalesWebhook).not.toHaveBeenCalled()
  })

  it('erro ao consultar o número comercial: 500 (a Meta reentrega) e nada mais roda', async () => {
    s.cached = new Error('db fora')
    g.supabase = createSupabaseMock({ bot_config: { select: { data: null } } })
    const res = await post({ contacts: [], messages: [{ id: 'w1', from: '5571999990000', type: 'text', text: { body: 'oi' } }] })
    expect(res.status).toBe(500)
    for (const fn of g.afterCallbacks) await fn()
    expect(g.afterCallbacks).toHaveLength(0)
    expect(s.handleSalesWebhook).not.toHaveBeenCalled()
    expect(g.processIncomingMessage).not.toHaveBeenCalled()
    expect(g.recordBusinessEcho).not.toHaveBeenCalled()
    expect(g.checkRateLimit).not.toHaveBeenCalled()
    expect(g.supabase.callsTo('webhook_logs')).toHaveLength(0)
  })

  it('erro na consulta comercial mas número é da clínica (bot_config existe): fluxo normal da Clara segue', async () => {
    s.cached = new Error('tabela sales_whatsapp_connection fora do schema cache')
    vi.spyOn(console, 'error').mockImplementation(() => {})
    g.supabase = createSupabaseMock({
      webhook_logs: { insert: { data: { id: 'log-1' } } },
      bot_config: { select: { data: { account_id: 'acc1', phone_number_id: 'pn-vendas', meta_token: 'enc:tok' } } },
    })
    g.resolveClinicSender.mockReset().mockResolvedValue({ kind: 'none' })
    g.parseReferral.mockReset().mockReturnValue(null)
    g.recordAttribution.mockReset().mockResolvedValue(undefined)
    g.checkRateLimit.mockReset().mockResolvedValue({ allowed: true, shouldNotify: false })
    g.confirmReminderAppointment.mockReset().mockResolvedValue({ handled: false, reply: null })
    g.processIncomingMessage = vi.fn(async () => undefined)
    const res = await post({ contacts: [], messages: [{ id: 'w1', from: '5571988887777', type: 'text', text: { body: 'Oi' } }] })
    expect(res.status).toBe(200)
    for (const fn of g.afterCallbacks) await fn()
    expect(g.processIncomingMessage).toHaveBeenCalledWith(expect.objectContaining({ accountId: 'acc1', message: 'Oi' }))
    expect(s.handleSalesWebhook).not.toHaveBeenCalled()
    vi.restoreAllMocks()
  })

  it('erro no recheck fresco também devolve 500 sem rodar nada da Clara', async () => {
    s.cached = null
    s.fresh = new Error('db fora')
    g.supabase = createSupabaseMock({ bot_config: { select: { data: null } } })
    const res = await post({ message_echoes: [{ id: 'e1', from: 'pn-vendas', to: '5571999990000', type: 'text', text: { body: 'oi' } }] })
    expect(res.status).toBe(500)
    expect(g.afterCallbacks).toHaveLength(0)
    expect(g.supabase.callsTo('webhook_logs')).toHaveLength(0)
  })
})
