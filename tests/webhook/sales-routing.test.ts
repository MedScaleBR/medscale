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

const s = vi.hoisted(() => ({ handleSalesWebhook: vi.fn(async () => undefined) }))
vi.mock('@/lib/sales/connection', () => ({ getSalesPhoneNumberId: async () => 'pn-vendas' }))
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
})
