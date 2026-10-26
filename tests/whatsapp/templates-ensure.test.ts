import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { createSupabaseMock, filterValue, type SupabaseMock, type SupabaseMockConfig } from '../helpers/supabase-mock'

const g = vi.hoisted(() => ({ supabase: null as unknown as { client: unknown } }))

vi.mock('@/lib/supabase/server', () => ({ createAdminClient: () => g.supabase.client }))
vi.mock('@/lib/crypto', () => ({ decryptToken: (t: string) => t.replace(/^enc:/, '') }))

import { ensureTemplates, isTemplateApproved, syncTemplateStatus } from '@/lib/whatsapp/templates/ensure'
import { APPOINTMENT_REMINDER, SOLICITACAO_AGENDAMENTO, WAITLIST_SLOT_AVAILABLE } from '@/lib/whatsapp/templates/registry'

const TOKEN = 'segredo-do-token'
const ok = (payload: unknown) => new Response(JSON.stringify(payload), { status: 200 })
const metaError = (message: string, code: number, status = 400) =>
  new Response(JSON.stringify({ error: { message, code } }), { status })

let supabase: SupabaseMock

function setup(overrides: SupabaseMockConfig = {}, modules = ['agenda']) {
  supabase = createSupabaseMock({
    bot_config: { select: { data: { waba_id: 'waba-1', meta_token: `enc:${TOKEN}` } } },
    accounts: { select: { data: { modules } } },
    workspaces: { select: { data: [] } },
    whatsapp_templates: { select: { data: [] }, upsert: { data: null } },
    ...overrides,
  })
  g.supabase = supabase
}

const upserts = () => supabase.callsTo('whatsapp_templates', 'upsert').map((c) => c.payload as Record<string, unknown>)
const posts = () => vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST')

describe('ensureTemplates', () => {
  let logs: ReturnType<typeof vi.spyOn>[]

  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn())
    setup()
    logs = [
      vi.spyOn(console, 'log').mockImplementation(() => {}),
      vi.spyOn(console, 'error').mockImplementation(() => {}),
      vi.spyOn(console, 'warn').mockImplementation(() => {}),
    ]
  })

  afterEach(() => {
    // Token nunca em log.
    expect(JSON.stringify(logs.map((l) => l.mock.calls))).not.toContain(TOKEN)
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('WABA vazia: cria o lembrete e registra como pending', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(ok({ data: [] }))
      .mockResolvedValueOnce(ok({ id: 'tpl-1', status: 'PENDING', category: 'UTILITY' }))

    const results = await ensureTemplates('acc1')

    expect(results).toEqual([{ name: 'appointment_reminder_2', language: 'pt_BR', status: 'pending', action: 'created' }])
    const [[url, init]] = posts()
    expect(String(url)).toContain('/waba-1/message_templates')
    const body = new URLSearchParams(String(init?.body))
    expect(body.get('name')).toBe('appointment_reminder_2')
    expect(body.get('category')).toBe('UTILITY')
    const components = JSON.parse(body.get('components')!)
    expect(components[0]).toEqual({
      type: 'BODY',
      text: APPOINTMENT_REMINDER.body,
      example: { body_text: [APPOINTMENT_REMINDER.bodyExample] },
    })
    expect(components[1]).toEqual({ type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Confirmar consulta' }] })
    expect(components.some((c: { type: string }) => c.type === 'FOOTER')).toBe(false)

    expect(upserts()).toEqual([
      expect.objectContaining({ waba_id: 'waba-1', name: 'appointment_reminder_2', status: 'pending', meta_template_id: 'tpl-1' }),
    ])
    expect(supabase.callsTo('whatsapp_templates', 'upsert')[0].options).toEqual({ onConflict: 'waba_id,name,language' })
  })

  it('rodar de novo não cria nada: só sincroniza o status', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      ok({
        data: [
          {
            id: 'tpl-1',
            name: 'appointment_reminder_2',
            language: 'pt_BR',
            status: 'APPROVED',
            category: 'UTILITY',
            components: [{ type: 'BODY', text: `${APPOINTMENT_REMINDER.body.replace(/\n/g, '\r\n')}  ` }],
          },
        ],
      })
    )

    const results = await ensureTemplates('acc1')

    expect(posts()).toHaveLength(0)
    expect(results[0]).toMatchObject({ status: 'approved', action: 'synced' })
    expect(upserts()[0]).toMatchObject({ status: 'approved', category: 'UTILITY', meta_template_id: 'tpl-1' })
  })

  it('mesmo nome com outro texto → divergent, e nada é criado, editado ou apagado na Meta', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      ok({
        data: [
          {
            id: 'tpl-9',
            name: 'appointment_reminder_2',
            language: 'pt_BR',
            status: 'APPROVED',
            components: [{ type: 'BODY', text: 'Texto que o cliente escreveu, {{1}}.' }],
          },
        ],
      })
    )

    const results = await ensureTemplates('acc1')

    expect(results[0]).toMatchObject({ status: 'divergent', action: 'divergent' })
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1) // só a listagem
    expect(vi.mocked(fetch).mock.calls[0][1]?.method ?? 'GET').toBe('GET')
    expect(upserts()[0]).toMatchObject({ status: 'divergent', meta_template_id: 'tpl-9' })
  })

  it('token sem whatsapp_business_management → no_permission, sem lançar', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(metaError('(#200) Requires whatsapp_business_management permission', 200, 403))

    const results = await ensureTemplates('acc1')

    expect(results).toEqual([
      expect.objectContaining({ name: 'appointment_reminder_2', status: 'no_permission', action: 'failed' }),
    ])
    expect(upserts()[0]).toMatchObject({ status: 'no_permission' })
  })

  it('erro na criação de um não impede os outros', async () => {
    setup({}, ['waitlist'])
    vi.mocked(fetch)
      .mockResolvedValueOnce(ok({ data: [] }))
      .mockResolvedValueOnce(metaError('Invalid parameter', 100))
      .mockResolvedValueOnce(ok({ id: 'tpl-2', status: 'PENDING' }))

    const results = await ensureTemplates('acc1')

    expect(results.map((r) => [r.name, r.status])).toEqual([
      ['waitlist_slot_available', 'error'],
      ['waitlist_slot_specific', 'pending'],
    ])
    expect(upserts()[0]).toMatchObject({ name: 'waitlist_slot_available', status: 'error', last_error: 'Invalid parameter' })
  })

  it('segue a paginação da listagem', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(ok({ data: [], paging: { next: 'https://graph/next', cursors: { after: 'CUR1' } } }))
      .mockResolvedValueOnce(
        ok({
          data: [
            {
              id: 'tpl-1',
              name: 'appointment_reminder_2',
              language: 'pt_BR',
              status: 'APPROVED',
              components: [{ type: 'BODY', text: APPOINTMENT_REMINDER.body }],
            },
          ],
        })
      )

    await ensureTemplates('acc1')

    expect(new URL(String(vi.mocked(fetch).mock.calls[1][0])).searchParams.get('after')).toBe('CUR1')
    expect(posts()).toHaveLength(0)
  })

  it('unidade terceirizada pede os dois templates; only restringe', async () => {
    setup({ workspaces: { select: { data: [{ is_outsourced: true, external_clinic_phone: '5571999990000' }] } } })
    vi.mocked(fetch).mockResolvedValueOnce(ok({ data: [] })).mockResolvedValue(ok({ id: 't', status: 'PENDING' }))

    const results = await ensureTemplates('acc1', { only: [SOLICITACAO_AGENDAMENTO.name] })

    expect(results.map((r) => r.name)).toEqual(['solicitacao_agendamento'])
  })

  it('sem WABA conectada → nada', async () => {
    setup({ bot_config: { select: { data: { waba_id: null, meta_token: null } } } })
    expect(await ensureTemplates('acc1')).toEqual([])
    expect(fetch).not.toHaveBeenCalled()
  })

  it('template que acabou de ser rejeitado vira tarefa no /admin', async () => {
    // bot_config: 1ª leitura = conexão da account; a do alerta procura as accounts da WABA.
    supabase = createSupabaseMock({
      bot_config: { select: [{ data: { waba_id: 'waba-1', meta_token: `enc:${TOKEN}` } }, { data: [{ account_id: 'acc1' }] }] },
      accounts: { select: { data: { modules: ['agenda'] } } },
      workspaces: { select: { data: [] } },
      whatsapp_templates: {
        select: { data: [{ name: 'appointment_reminder_2', language: 'pt_BR', status: 'pending', category: 'UTILITY' }] },
        upsert: { data: null },
      },
      account_tasks: { insert: { data: null } },
    })
    g.supabase = supabase
    vi.mocked(fetch).mockResolvedValueOnce(
      ok({
        data: [
          {
            id: 'tpl-1',
            name: 'appointment_reminder_2',
            language: 'pt_BR',
            status: 'REJECTED',
            rejected_reason: 'INVALID_FORMAT',
            components: [{ type: 'BODY', text: APPOINTMENT_REMINDER.body }],
          },
        ],
      })
    )

    await ensureTemplates('acc1')

    const [task] = supabase.callsTo('account_tasks', 'insert')
    expect(task.payload).toMatchObject({
      account_id: 'acc1',
      source_type: 'template_alert',
      status: 'todo',
    })
    expect((task.payload as { source_ref: string }).source_ref).toMatch(/^waba-1:appointment_reminder_2:pt_BR:rejected:\d{4}-\d{2}-\d{2}$/)
    expect(upserts()[0]).toMatchObject({ status: 'rejected', rejected_reason: 'INVALID_FORMAT' })
  })
})

describe('syncTemplateStatus', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn())
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('WABA compartilhada: uma linha por template, independente de quantas accounts', async () => {
    supabase = createSupabaseMock({
      whatsapp_templates: {
        select: { data: [{ name: WAITLIST_SLOT_AVAILABLE.name, language: 'pt_BR', status: 'pending' }] },
        upsert: { data: null },
      },
      bot_config: { select: { data: { meta_token: `enc:${TOKEN}` } } },
    })
    g.supabase = supabase
    vi.mocked(fetch).mockResolvedValueOnce(
      ok({
        data: [
          {
            id: 'tpl-3',
            name: WAITLIST_SLOT_AVAILABLE.name,
            language: 'pt_BR',
            status: 'APPROVED',
            components: [{ type: 'BODY', text: WAITLIST_SLOT_AVAILABLE.body }],
          },
        ],
      })
    )

    await syncTemplateStatus('waba-medscale')

    const calls = supabase.callsTo('whatsapp_templates', 'upsert')
    expect(calls).toHaveLength(1)
    expect(calls[0].payload).toMatchObject({ waba_id: 'waba-medscale', name: WAITLIST_SLOT_AVAILABLE.name, status: 'approved' })
  })
})

describe('isTemplateApproved', () => {
  afterEach(() => vi.restoreAllMocks())

  const check = (config: SupabaseMockConfig) => {
    const mock = createSupabaseMock(config)
    return { mock, run: () => isTemplateApproved('acc1', APPOINTMENT_REMINDER.name, mock.client as never) }
  }

  it('approved → true, lendo pela WABA da account', async () => {
    const { mock, run } = check({
      bot_config: { select: { data: { waba_id: 'waba-1' } } },
      whatsapp_templates: { select: { data: { status: 'approved' } } },
    })
    expect(await run()).toBe(true)
    const q = mock.callsTo('whatsapp_templates', 'select')[0]
    expect(filterValue(q, 'eq', 'waba_id')).toBe('waba-1')
    expect(filterValue(q, 'eq', 'name')).toBe('appointment_reminder_2')
    expect(filterValue(q, 'eq', 'language')).toBe('pt_BR')
  })

  it('pending ou sem linha → false', async () => {
    expect(
      await check({ bot_config: { select: { data: { waba_id: 'w' } } }, whatsapp_templates: { select: { data: { status: 'pending' } } } }).run()
    ).toBe(false)
    expect(await check({ bot_config: { select: { data: { waba_id: 'w' } } }, whatsapp_templates: { select: { data: null } } }).run()).toBe(false)
  })

  it('erro de leitura (migration pendente) → true, para não calar envios que já funcionam', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(
      await check({
        bot_config: { select: { data: { waba_id: 'w' } } },
        whatsapp_templates: { select: { data: null, error: { message: 'relation does not exist' } } },
      }).run()
    ).toBe(true)
  })
})
