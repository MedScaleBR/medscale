import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createHmac } from 'crypto'
import { createSupabaseMock, type SupabaseMock } from '../helpers/supabase-mock'

const g = vi.hoisted(() => ({
  supabase: null as unknown as { client: unknown },
  afterCallbacks: [] as Array<() => unknown>,
  processIncomingMessage: vi.fn(),
  handleUnsupportedMessage: vi.fn(),
  resolveClinicSender: vi.fn(),
}))

vi.mock('next/server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('next/server')>()
  return { ...actual, after: (fn: () => unknown) => g.afterCallbacks.push(fn) }
})
vi.mock('@/lib/supabase/server', () => ({
  createAdminClient: () => g.supabase.client,
  createClient: async () => g.supabase.client,
}))
vi.mock('@/lib/llm/agent', () => ({
  processIncomingMessage: g.processIncomingMessage,
  handleUnsupportedMessage: g.handleUnsupportedMessage,
}))
vi.mock('@/lib/finance/agent', () => ({ processFinancialMessage: vi.fn(), sendFinanceReply: vi.fn() }))
vi.mock('@/lib/outsourced/clinic-reply', () => ({ resolveClinicSender: g.resolveClinicSender, processClinicReplyMessage: vi.fn() }))
vi.mock('@/lib/crypto', () => ({ decryptToken: (t: string) => t }))

import { POST } from '@/app/api/whatsapp/webhook/route'
import { handleTemplateWebhookChange } from '@/lib/whatsapp/templates/webhook'

const SECRET = 'global-app-secret'
let supabase: SupabaseMock

function statusPayload(event: string, name = 'solicitacao_agendamento', reason: string | null = null) {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'waba-1',
        changes: [
          {
            field: 'message_template_status_update',
            value: { event, message_template_id: 123, message_template_name: name, message_template_language: 'pt_BR', reason },
          },
        ],
      },
    ],
  }
}

async function deliver(payload: unknown, signature?: string) {
  const body = JSON.stringify(payload)
  const sig = signature ?? 'sha256=' + createHmac('sha256', SECRET).update(body).digest('hex')
  const headers = new Headers({ 'content-type': 'application/json', 'x-hub-signature-256': sig })
  const res = await POST(new Request('https://app.test/api/whatsapp/webhook', { method: 'POST', body, headers }) as never)
  const callbacks = [...g.afterCallbacks]
  g.afterCallbacks.length = 0
  for (const cb of callbacks) await cb()
  return res
}

beforeEach(() => {
  supabase = createSupabaseMock({
    whatsapp_templates: { select: { data: [] }, upsert: { data: null } },
    bot_config: { select: { data: [{ account_id: 'acc1' }] } },
    account_tasks: { insert: { data: null } },
  })
  g.supabase = supabase
  g.afterCallbacks = []
  g.processIncomingMessage.mockReset()
  g.handleUnsupportedMessage.mockReset()
  g.resolveClinicSender.mockReset()
  process.env.META_APP_SECRET = SECRET
  delete process.env.FINANCE_PHONE_NUMBER_ID
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => vi.restoreAllMocks())

describe('webhook — eventos de template', () => {
  it('APPROVED atualiza a linha pela WABA e não passa pelo fluxo de mensagem', async () => {
    const res = await deliver(statusPayload('APPROVED'))

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ status: 'ok' })
    const [upsert] = supabase.callsTo('whatsapp_templates', 'upsert')
    expect(upsert.payload).toMatchObject({
      waba_id: 'waba-1',
      name: 'solicitacao_agendamento',
      language: 'pt_BR',
      status: 'approved',
      meta_template_id: '123',
    })
    expect(supabase.callsTo('webhook_logs')).toHaveLength(0)
    expect(g.resolveClinicSender).not.toHaveBeenCalled()
    expect(g.processIncomingMessage).not.toHaveBeenCalled()
  })

  it('assinatura inválida continua barrada', async () => {
    const res = await deliver(statusPayload('APPROVED'), 'sha256=errada')
    expect(res.status).toBe(401)
    expect(supabase.callsTo('whatsapp_templates')).toHaveLength(0)
  })

  it('REJECTED grava o motivo e avisa os admins da MedScale', async () => {
    await deliver(statusPayload('REJECTED', 'solicitacao_agendamento', 'INVALID_FORMAT'))

    expect(supabase.callsTo('whatsapp_templates', 'upsert')[0].payload).toMatchObject({
      status: 'rejected',
      rejected_reason: 'INVALID_FORMAT',
    })
    expect(supabase.callsTo('account_tasks', 'insert')[0].payload).toMatchObject({
      account_id: 'acc1',
      source_type: 'template_alert',
    })
  })

  it('mensagem comum continua no fluxo de sempre', async () => {
    supabase = createSupabaseMock({
      webhook_logs: { insert: { data: { id: 'log-1' } } },
      bot_config: { select: { data: { account_id: 'acc1', phone_number_id: 'pn-1', meta_token: 'tok' } } },
    })
    g.supabase = supabase
    g.resolveClinicSender.mockResolvedValue({ kind: 'conflict', workspaceIds: [] })

    await deliver({
      entry: [{ changes: [{ value: { metadata: { phone_number_id: 'pn-1' }, messages: [{ from: '5571', id: 'm', type: 'text', text: { body: 'Oi' } }] } }] }],
    })

    expect(g.resolveClinicSender).toHaveBeenCalled()
    expect(supabase.callsTo('whatsapp_templates')).toHaveLength(0)
  })
})

describe('handleTemplateWebhookChange', () => {
  it('template fora do registro é ignorado', async () => {
    await handleTemplateWebhookChange(
      { field: 'message_template_status_update', value: { event: 'APPROVED', message_template_name: 'promo_do_cliente' } },
      'waba-1'
    )
    expect(supabase.calls).toHaveLength(0)
  })

  it('FLAGGED não muda nada', async () => {
    await handleTemplateWebhookChange(
      { field: 'message_template_status_update', value: { event: 'FLAGGED', message_template_name: 'consulta_confirmada', message_template_language: 'pt_BR' } },
      'waba-1'
    )
    expect(supabase.callsTo('whatsapp_templates', 'upsert')).toHaveLength(0)
  })

  it('recategorização para MARKETING mantém o status e avisa os admins', async () => {
    supabase = createSupabaseMock({
      whatsapp_templates: {
        select: [
          { data: { status: 'approved' } },
          { data: [{ name: 'consulta_confirmada', language: 'pt_BR', status: 'approved', category: 'UTILITY' }] },
        ],
        upsert: { data: null },
      },
      bot_config: { select: { data: [{ account_id: 'acc1' }, { account_id: 'acc2' }] } },
      account_tasks: { insert: { data: null } },
    })
    g.supabase = supabase

    await handleTemplateWebhookChange(
      {
        field: 'template_category_update',
        value: { message_template_name: 'consulta_confirmada', message_template_language: 'pt_BR', new_category: 'MARKETING' },
      },
      'waba-medscale'
    )

    expect(supabase.callsTo('whatsapp_templates', 'upsert')[0].payload).toMatchObject({
      status: 'approved',
      category: 'MARKETING',
    })
    // WABA compartilhada por duas accounts → tarefa interna (sem account).
    expect(supabase.callsTo('account_tasks', 'insert')[0].payload).toMatchObject({ account_id: null, source_type: 'template_alert' })
  })
})
