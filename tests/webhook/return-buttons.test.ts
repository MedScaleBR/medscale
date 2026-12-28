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

vi.mock('@/lib/sales/connection', () => ({ getSalesPhoneNumberId: async () => 'pn-vendas' }))

import { POST } from '@/app/api/whatsapp/webhook/route'

const SECRET = 'global-app-secret'
const PHONE_NUMBER_ID = 'pn-clinica-1'

function makeSignature(body: string) {
  return 'sha256=' + createHmac('sha256', SECRET).update(body).digest('hex')
}

function payload(message: Record<string, unknown>) {
  return JSON.stringify({
    entry: [{ changes: [{ value: { metadata: { phone_number_id: PHONE_NUMBER_ID }, ...message } }] }],
  })
}


async function deliver(message: Record<string, unknown>) {
  const body = payload(message)
  const headers = new Headers({ 'content-type': 'application/json', 'x-hub-signature-256': makeSignature(body) })
  const res = await POST(new Request('https://app.test/api/whatsapp/webhook', { method: 'POST', body, headers }) as never)
  const callbacks = [...g.afterCallbacks]
  g.afterCallbacks.length = 0
  for (const cb of callbacks) await cb()
  return res
}

const PATIENT = '551188887777'
const button = (payload: string, text: string) => ({ messages: [{ from: PATIENT, id: 'wamid.b', type: 'button', button: { payload, text } }] })

describe('webhook — lembrete de retorno', () => {
  const setup = (extra = {}) => {
    g.supabase = createSupabaseMock({
      webhook_logs: { insert: { data: { id: 'log-1' } } },
      bot_config: { select: { data: { account_id: 'acc1', phone_number_id: PHONE_NUMBER_ID, meta_token: 'enc:tok' } } },
      ...extra,
    })
  }
  beforeEach(() => {
    vi.stubEnv('WHATSAPP_APP_SECRET', SECRET)
    vi.stubEnv('META_APP_SECRET', SECRET)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    setup()
    g.afterCallbacks = []
    g.processIncomingMessage = vi.fn(async () => undefined)
    g.handleUnsupportedMessage = vi.fn(async () => undefined)
    g.resolveClinicSender.mockReset().mockResolvedValue({ kind: 'none' })
    g.parseReferral.mockReset().mockReturnValue(null)
    g.checkRateLimit.mockReset().mockResolvedValue({ allowed: true })
    g.confirmReminderAppointment.mockReset().mockResolvedValue({ handled: false })
    g.sendWhatsAppMessage.mockClear()
  })
  afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks() })

  it('"Quero agendar" vai para a Clara como texto', async () => {
    await deliver(button('return_book:r1', 'Quero agendar'))
    expect(g.processIncomingMessage).toHaveBeenCalledWith(expect.objectContaining({ message: 'Quero agendar', patientPhone: PATIENT }))
    expect(g.handleUnsupportedMessage).not.toHaveBeenCalled()
  })

  it('"Não quero lembretes" grava, confirma e não chama a Clara', async () => {
    await deliver(button('return_optout:r1', 'Não quero lembretes'))
    expect(g.supabase.callsTo('return_reminder_opt_outs', 'upsert')[0].payload).toEqual({ account_id: 'acc1', phone_key: PATIENT, source: 'button' })
    expect(g.sendWhatsAppMessage).toHaveBeenCalledTimes(1)
    expect(g.processIncomingMessage).not.toHaveBeenCalled()
  })

  it('se o pedido não gravar, não confirma', async () => {
    setup({ return_reminder_opt_outs: { upsert: { error: { message: 'x' } } } })
    await deliver(button('return_optout:r1', 'Não quero lembretes'))
    expect(g.sendWhatsAppMessage).not.toHaveBeenCalled()
  })

  it('status failed marca o aviso como não entregue, só na account do número', async () => {
    await deliver({ statuses: [{ id: 'wamid.1', status: 'failed' }, { id: 'wamid.2', status: 'delivered' }] })
    const [call] = g.supabase.callsTo('return_reminder_sends', 'update')
    expect(call.payload).toEqual({ status: 'undelivered' })
    expect(call.filters).toEqual(expect.arrayContaining([['eq', 'account_id', 'acc1'], ['in', 'whatsapp_id', ['wamid.1']]]))
  })
})
