import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createSupabaseMock, type SupabaseMock } from '../helpers/supabase-mock'
import type { BotConfig, UnitContext } from '@/lib/bot/config'

const g = vi.hoisted(() => ({ supabase: null as unknown as SupabaseMock }))

vi.mock('@/lib/supabase/server', () => ({
  createAdminClient: () => g.supabase.client,
  createClient: async () => g.supabase.client,
}))

const getBotAvailability = vi.hoisted(() => vi.fn(async (): Promise<{ free: Record<string, string[]>; adjacent: Record<string, string[]> }> => ({ free: { '2026-12-09': ['08:00'] }, adjacent: {} })))
vi.mock('@/lib/google/availability', () => ({
  getBotAvailability,
  getFreeSlotsForBot: vi.fn(async () => []),
  findFreeSlot: vi.fn(async () => ({ durationMin: 30 })),
  botSlotsLookaheadDays: () => 30,
}))

const getProdoctorFreeSlotsByDay = vi.hoisted(() => vi.fn())
vi.mock('@/lib/prodoctor/slots', () => ({ getProdoctorFreeSlotsByDay }))

const loadProdoctorConnection = vi.hoisted(() => vi.fn())
const recordProdoctorResult = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('@/lib/prodoctor/connection', () => ({ loadProdoctorConnection, recordProdoctorResult }))

import { getAccountUnits } from '@/lib/bot/config'
import { buildAgentContext } from '@/lib/llm/agent-context'

const NOW = new Date('2026-12-08T12:00:00-03:00')

const CONN = {
  workspaceId: 'w-pd', enabled: true, apiKey: 'k', apiPassword: 'p',
  localCodigo: 3, usuarioCodigo: 7, particularConvenioCodigo: null,
}

const BOT_CONFIG = { acceptsPrivate: true } as BotConfig

function unit(id: string, over: Partial<UnitContext> = {}): UnitContext {
  return {
    id,
    name: `Unidade ${id}`,
    address: null,
    businessHours: null,
    directionsParking: null,
    contactInfo: null,
    handoffNumber: null,
    isOutsourced: false,
    externalClinicPhone: null,
    botSettings: { schedulingMode: 'internal', intakeFields: [], botInstructions: null },
    prodoctorEnabled: false,
    bookingOpenUntil: '2027-01-31',
    ...over,
  }
}

function context(units: UnitContext[]) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const supabase = g.supabase.client as any
  return buildAgentContext({
    supabase,
    accountId: 'acc-1',
    botConfig: BOT_CONFIG,
    account: { units, accountName: 'Clínica', waitlistEnabled: false },
    patientPhone: '5511999990000',
    patient: null,
    storedIntake: null,
    conversation: { id: null, workspace_id: null },
    message: 'oi',
    history: [{ role: 'user', content: 'oi', sent_at: null }],
    now: NOW,
    channelReady: true,
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  g.supabase = createSupabaseMock()
})

describe('getAccountUnits — ProDoctor', () => {
  it('getAccountUnits marca prodoctorEnabled e força nome, nascimento e convênio', async () => {
    g.supabase = createSupabaseMock({
      workspaces: { select: { data: [
        { id: 'w-pd', name: 'ProDoctor', scheduling_mode: 'internal', intake_fields: ['email'] },
        { id: 'w2', name: 'Comum', scheduling_mode: 'internal', intake_fields: ['email'] },
      ] } },
      prodoctor_connections: { select: { data: [{ workspace_id: 'w-pd' }] } },
    })

    const [pd, comum] = await getAccountUnits('acc-pd-1')

    expect(pd.prodoctorEnabled).toBe(true)
    expect(pd.botSettings.intakeFields).toEqual(['full_name', 'birth_date', 'sex', 'insurance', 'email'])
    expect(comum.prodoctorEnabled).toBe(false)
    expect(comum.botSettings.intakeFields).toEqual(['email'])
    const call = g.supabase.callsTo('prodoctor_connections', 'select')[0]
    expect(call.filters).toContainEqual(['select', 'workspace_id'])
    expect(call.filters).toContainEqual(['eq', 'account_id', 'acc-pd-1'])
    expect(call.filters).toContainEqual(['eq', 'enabled', true])
  })

  it('getAccountUnits ignora ProDoctor em unidade externa', async () => {
    g.supabase = createSupabaseMock({
      workspaces: { select: { data: [
        { id: 'w-ext', name: 'Externa', scheduling_mode: 'external', intake_fields: ['full_name', 'insurance'] },
        { id: 'w-terc', name: 'Terceirizada', is_outsourced: true, external_clinic_phone: '+5511988887777' },
      ] } },
      prodoctor_connections: { select: { data: [{ workspace_id: 'w-ext' }, { workspace_id: 'w-terc' }] } },
    })

    const [ext, terc] = await getAccountUnits('acc-pd-2')

    expect(ext.prodoctorEnabled).toBe(false)
    expect(ext.botSettings.intakeFields).toEqual(['full_name', 'insurance'])
    expect(terc.prodoctorEnabled).toBe(false)
    expect(terc.botSettings.intakeFields).toEqual([])
  })

  it('getAccountUnits segue sem a tabela', async () => {
    g.supabase = createSupabaseMock({
      workspaces: { select: { data: [{ id: 'w1', name: 'Centro' }] } },
      prodoctor_connections: { select: { data: null, error: { message: 'relation "prodoctor_connections" does not exist' } } },
    })

    const units = await getAccountUnits('acc-pd-3')

    expect(units).toHaveLength(1)
    expect(units[0].prodoctorEnabled).toBe(false)
    expect(units[0].botSettings.intakeFields).toEqual([])
  })
})

describe('buildAgentContext — ProDoctor', () => {
  it('contexto usa horários do ProDoctor na unidade ligada', async () => {
    loadProdoctorConnection.mockResolvedValue(CONN)
    getProdoctorFreeSlotsByDay.mockResolvedValue({ '2026-12-10': ['09:00', '09:30'] })

    const ctx = await context([unit('w-pd', { prodoctorEnabled: true }), unit('w2')])

    expect(ctx.freeSlotsByUnit['w-pd']).toEqual({ '2026-12-10': ['09:00', '09:30'] })
    expect(ctx.freeSlotsByUnit.w2).toEqual({ '2026-12-09': ['08:00'] })
    expect(ctx.adjacentSlotsByUnit['w-pd']).toEqual({})
    expect(ctx.prodoctorUnavailableUnitIds).toEqual([])
    expect(loadProdoctorConnection).toHaveBeenCalledWith(expect.anything(), 'w-pd')
    expect(getProdoctorFreeSlotsByDay).toHaveBeenCalledWith(expect.anything(), CONN, NOW, { openUntil: '2027-01-31' })
    expect(getBotAvailability).toHaveBeenCalledTimes(1)
    expect(getBotAvailability.mock.calls[0]).toEqual(['w2', NOW, expect.anything()])
    expect(recordProdoctorResult).not.toHaveBeenCalled()
  })

  it('ProDoctor fora do ar deixa a unidade sem horários e marca indisponível', async () => {
    loadProdoctorConnection.mockResolvedValue(CONN)
    const err = new Error('timeout')
    getProdoctorFreeSlotsByDay.mockRejectedValue(err)

    const ctx = await context([unit('w-pd', { prodoctorEnabled: true })])

    expect(ctx.freeSlotsByUnit['w-pd']).toEqual({})
    expect(ctx.prodoctorUnavailableUnitIds).toEqual(['w-pd'])
    expect(recordProdoctorResult).toHaveBeenCalledWith(expect.anything(), 'w-pd', err)
    expect(getBotAvailability).not.toHaveBeenCalled()
  })

  it('conexão ilegível ou desligada também marca indisponível, sem chamar o ProDoctor', async () => {
    loadProdoctorConnection.mockResolvedValue(null)

    const ctx = await context([unit('w-pd', { prodoctorEnabled: true })])

    expect(ctx.freeSlotsByUnit['w-pd']).toEqual({})
    expect(ctx.prodoctorUnavailableUnitIds).toEqual(['w-pd'])
    expect(getProdoctorFreeSlotsByDay).not.toHaveBeenCalled()
    expect(getBotAvailability).not.toHaveBeenCalled()
  })
  it('falha ao carregar a conexão marca a unidade indisponível sem derrubar o contexto', async () => {
    loadProdoctorConnection.mockRejectedValue(new Error('db down'))

    const ctx = await context([unit('w-pd', { prodoctorEnabled: true }), unit('w2')])

    expect(ctx.freeSlotsByUnit['w-pd']).toEqual({})
    expect(ctx.prodoctorUnavailableUnitIds).toEqual(['w-pd'])
    expect(ctx.freeSlotsByUnit.w2).toEqual({ '2026-12-09': ['08:00'] })
    expect(getProdoctorFreeSlotsByDay).not.toHaveBeenCalled()
  })
})

describe('teleconsulta por unidade', () => {
  const isTeleQuery = (call: { filters: unknown[][] }) =>
    call.filters.some((f) => f[0] === 'select' && String(f[1]).includes('teleconsulta_enabled'))
  const setupUnits = (tele: { data: unknown; error?: unknown }) => {
    g.supabase = createSupabaseMock({
      workspaces: { select: { data: [
        { id: 'w-pd', name: 'ProDoctor', scheduling_mode: 'internal' },
        { id: 'w-ext', name: 'Externa', scheduling_mode: 'external' },
      ] } },
      prodoctor_connections: {
        select: (call) => (isTeleQuery(call) ? tele : { data: [{ workspace_id: 'w-pd' }, { workspace_id: 'w-ext' }] }),
      },
    })
  }

  it('liga só na unidade com a opção e com o ProDoctor valendo', async () => {
    setupUnits({ data: [{ workspace_id: 'w-pd', teleconsulta_enabled: true }, { workspace_id: 'w-ext', teleconsulta_enabled: true }] })
    const [pd, ext] = await getAccountUnits('acc-tele-1')
    expect(pd.teleconsultaEnabled).toBe(true)
    expect(ext.teleconsultaEnabled).toBe(false)
  })

  it('opção desligada fica desligada', async () => {
    setupUnits({ data: [{ workspace_id: 'w-pd', teleconsulta_enabled: false }] })
    expect((await getAccountUnits('acc-tele-2'))[0].teleconsultaEnabled).toBe(false)
  })

  it('sem a migration: desligada, e o ProDoctor continua ligado', async () => {
    setupUnits({ data: null, error: { code: '42703', message: 'column does not exist' } })
    const [pd] = await getAccountUnits('acc-tele-3')
    expect(pd).toMatchObject({ prodoctorEnabled: true, teleconsultaEnabled: false })
  })

  describe('consultas já agendadas no contexto', () => {
    const PATIENT = { id: 'p1', full_name: 'Maria', birth_date: null, persisted: true }
    const ROW = { id: 'ap1', scheduled_at: '2026-12-10T12:00:00Z', workspace_id: 'w-pd', status: 'agendado' }
    const hasModality = (call: { filters: unknown[][] }) =>
      call.filters.some((f) => f[0] === 'select' && String(f[1]).includes('modality'))

    async function labels(teleconsultaEnabled: boolean, modality: { data: unknown; error?: unknown }) {
      loadProdoctorConnection.mockResolvedValue(CONN)
      getProdoctorFreeSlotsByDay.mockResolvedValue({})
      g.supabase = createSupabaseMock({
        appointments: { select: (call) => (hasModality(call) ? modality : { data: [ROW] }) },
      })
      const ctx = await buildAgentContext({
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        supabase: g.supabase.client as any,
        accountId: 'acc-1', botConfig: BOT_CONFIG,
        account: { units: [unit('w-pd', { prodoctorEnabled: true, teleconsultaEnabled })], accountName: 'C', waitlistEnabled: false },
        patientPhone: '5511999990000', patient: PATIENT, storedIntake: null,
        conversation: { id: null, workspace_id: null }, message: 'oi',
        history: [{ role: 'user', content: 'oi', sent_at: null }], now: NOW, channelReady: true,
      })
      return { ctx, label: ctx.upcomingAppointments[0].label, modalityQueries: g.supabase.callsTo('appointments', 'select').filter(hasModality).length }
    }

    it('com a opção ligada, diz a modalidade e coleta o e-mail', async () => {
      const { ctx, label } = await labels(true, { data: [{ id: 'ap1', modality: 'teleconsulta' }] })
      expect(label).toMatch(/ — teleconsulta$/)
      expect(ctx.collectedFieldsAnywhere.has('email')).toBe(true)
    })

    it('erro ao ler a modalidade não derruba a lista', async () => {
      const { ctx, label } = await labels(true, { data: null, error: { message: 'x' } })
      expect(label).toMatch(/status: agendada$/)
      expect(ctx.upcomingAppointmentsAvailable).toBe(true)
    })

    it('com a opção desligada, nem consulta a modalidade', async () => {
      const { ctx, label, modalityQueries } = await labels(false, { data: [{ id: 'ap1', modality: 'teleconsulta' }] })
      expect(modalityQueries).toBe(0)
      expect(label).toMatch(/status: agendada$/)
      expect(ctx.collectedFieldsAnywhere.has('email')).toBe(false)
    })
  })
})
