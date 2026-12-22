import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createSupabaseMock, type SupabaseMock, type SupabaseMockConfig } from '../helpers/supabase-mock'
import { encryptToken } from '@/lib/crypto'

const g = vi.hoisted(() => ({
  supabase: null as unknown as SupabaseMock,
  session: { userId: 'u1', accountId: 'acc1', workspaceId: 'w1', role: 'member', modules: ['agenda'] as string[] },
  createEvent: vi.fn(),
  cancelEvent: vi.fn(),
  getAvailableSlots: vi.fn(),
  bookOnProdoctor: vi.fn(),
  cancelOnProdoctor: vi.fn(),
  applyAppointmentRevenue: vi.fn(),
  syncRevenue: vi.fn(),
}))

vi.mock('@/lib/supabase/server', () => ({
  createAdminClient: () => g.supabase.client,
  createClient: async () => g.supabase.client,
}))
vi.mock('@/lib/session/api', () => ({
  requireWorkspaceSession: async () => ({ session: g.session }),
  requireModule: (session: { modules: string[] }, mod: string) =>
    session.modules.includes(mod) ? null : new Response(JSON.stringify({ error: 'módulo' }), { status: 403 }),
}))
vi.mock('@/lib/google/calendar', () => ({
  createEvent: g.createEvent,
  cancelEvent: g.cancelEvent,
  deleteEvent: vi.fn(),
  updateEvent: vi.fn(),
}))
vi.mock('@/lib/google/auth', () => ({ isGoogleConnected: async () => ({ connected: true, email: 'dr@x.com' }) }))
vi.mock('@/lib/google/availability', () => ({ getAvailableSlots: g.getAvailableSlots, botSlotsLookaheadDays: () => 30 }))
vi.mock('@/lib/google/reconcile', () => ({ reconcileAccountCalendars: vi.fn() }))
vi.mock('@/lib/revenue/cycle', () => ({
  applyAppointmentRevenue: g.applyAppointmentRevenue,
  syncRevenueEntryToAppointmentStatus: g.syncRevenue,
}))
vi.mock('@/lib/billing/guides', () => ({ ensureGuideSafely: vi.fn() }))
vi.mock('@/lib/billing/insurer-units', () => ({ unitPaymentProblem: async () => null }))
vi.mock('@/lib/meta/conversions', () => ({ appointmentDedupKey: (id: string) => id, queueLeadConversion: vi.fn() }))
vi.mock('@/lib/prodoctor/booking', () => ({
  bookOnProdoctor: g.bookOnProdoctor,
  cancelOnProdoctor: g.cancelOnProdoctor,
}))

import { POST } from '@/app/api/appointments/route'
import { PATCH, DELETE } from '@/app/api/appointments/[id]/route'
import { GET as SLOTS } from '@/app/api/agenda/slots/route'
import {
  PRODOCTOR_CANCEL_MISMATCH_QUESTION,
  PRODOCTOR_MIRROR_UNDONE_ERROR,
  PRODOCTOR_NO_INSURER_ERROR,
  PRODOCTOR_SLOT_TAKEN_ERROR,
  PRODOCTOR_UNAVAILABLE_SLOTS_ERROR,
} from '@/lib/prodoctor/panel'
import { PRODOCTOR_READONLY_ERROR } from '@/lib/prodoctor/readonly'

beforeEach(() => {
  process.env.TOKEN_ENCRYPTION_KEY = 'a'.repeat(64)
  vi.clearAllMocks()
  vi.restoreAllMocks()
  g.session = { userId: 'u1', accountId: 'acc1', workspaceId: 'w1', role: 'member', modules: ['agenda'] }
})

const connection = (over: Record<string, unknown> = {}) => ({
  enabled: true,
  api_key_enc: encryptToken('k'),
  api_password_enc: encryptToken('p'),
  local_codigo: 3,
  usuario_codigo: 7,
  particular_convenio_codigo: 9,
  ...over,
})

function setup(prodoctor: 'off' | 'on' | 'unreadable', config: SupabaseMockConfig = {}) {
  const conn = prodoctor === 'off' ? null : prodoctor === 'on' ? connection() : connection({ api_key_enc: 'lixo' })
  g.supabase = createSupabaseMock({
    prodoctor_connections: { select: { data: conn } },
    ...config,
  })
}

const post = (body: unknown) =>
  new Request('https://app.test/api/appointments', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }) as never

// Amanhã às 09:00 em São Paulo (sempre no futuro).
function tomorrowAt9() {
  const d = new Date(Date.now() + 24 * 3600_000)
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(d)
  return `${day}T09:00:00-03:00`
}

const validBody = () => ({
  patient_name: 'Maria Souza',
  patient_phone: '(61) 99999-0000',
  scheduled_at: tomorrowAt9(),
  birth_date: '1990-05-20',
  sex: 'feminino',
  type: 'consulta',
  status: 'realizado', // ignorado no ProDoctor
  notes: 'nota interna',
})

describe('POST /api/appointments', () => {
  it('unidade sem ProDoctor: segue pelo Google como hoje', async () => {
    setup('off', {
      workspaces: { select: { data: { name: 'Centro' } } },
      appointments: { insert: { data: { id: 'a1', status: 'agendado', patient_phone: '5561999990000', billing_type: null } } },
    })
    g.createEvent.mockResolvedValue({ id: 'gcal1' })
    const res = await POST(post({ patient_name: 'Maria', patient_phone: '(61) 99999-0000', scheduled_at: '2026-12-20T12:00:00Z' }))
    expect(res.status).toBe(201)
    expect(g.createEvent).toHaveBeenCalledTimes(1)
    expect(g.bookOnProdoctor).not.toHaveBeenCalled()
    expect(g.supabase.callsTo('appointments', 'insert')[0].payload).toMatchObject({ gcal_event_id: 'gcal1' })
  })

  it('ligada com segredo ilegível: 503, nada gravado e nada no Google', async () => {
    setup('unreadable')
    const res = await POST(post(validBody()))
    expect(res.status).toBe(503)
    expect(g.supabase.callsTo('appointments', 'insert')).toHaveLength(0)
    expect(g.createEvent).not.toHaveBeenCalled()
    expect(g.bookOnProdoctor).not.toHaveBeenCalled()
  })

  it('marcação ok: espelho com os três códigos, source manual, agendado, sem Google', async () => {
    setup('on', {
      patients: { select: { data: null }, insert: { data: { id: 'pat1', full_name: 'Maria Souza', birth_date: '1990-05-20', cpf: null, email: null } } },
      appointments: { insert: { data: { id: 'a1', status: 'agendado', patient_phone: '5561999990000', billing_type: null } } },
    })
    g.bookOnProdoctor.mockResolvedValue({ ok: true, pacienteCodigo: 55 })
    const res = await POST(post(validBody()))
    expect(res.status).toBe(201)
    expect(g.createEvent).not.toHaveBeenCalled()
    const input = g.bookOnProdoctor.mock.calls[0][2]
    expect(input).toMatchObject({ convenioCodigo: 9, tipo: 'consulta', origin: 'painel', reason: null })
    expect(input.patient).toMatchObject({ patientId: 'pat1', fullName: 'Maria Souza', birthDate: '1990-05-20', sex: 'feminino' })
    expect(g.supabase.callsTo('appointments', 'insert')[0].payload).toMatchObject({
      source: 'manual',
      status: 'agendado',
      gcal_event_id: null,
      patient_id: 'pat1',
      duration_min: 30,
      prodoctor_local_codigo: 3,
      prodoctor_usuario_codigo: 7,
      prodoctor_paciente_codigo: 55,
    })
    expect(g.applyAppointmentRevenue).toHaveBeenCalledTimes(1)
  })

  it('retorno vai como retorno; outros tipos como consulta', async () => {
    setup('on', {
      patients: { select: { data: null }, insert: { data: { id: 'pat1', full_name: 'Maria Souza', birth_date: null, cpf: null, email: null } } },
      appointments: { insert: { data: { id: 'a1', status: 'agendado', billing_type: null } } },
    })
    g.bookOnProdoctor.mockResolvedValue({ ok: true, pacienteCodigo: 55 })
    await POST(post({ ...validBody(), type: 'retorno' }))
    await POST(post({ ...validBody(), type: 'avaliacao' }))
    expect(g.bookOnProdoctor.mock.calls.map((c) => c[2].tipo)).toEqual(['retorno', 'consulta'])
  })

  it('slot_taken: 409 e nada gravado', async () => {
    setup('on', { patients: { select: { data: null }, insert: { data: { id: 'pat1', full_name: 'Maria Souza', birth_date: null, cpf: null, email: null } } } })
    g.bookOnProdoctor.mockResolvedValue({ ok: false, reason: 'slot_taken' })
    const res = await POST(post(validBody()))
    expect(res.status).toBe(409)
    expect((await res.json()).error).toBe(PRODOCTOR_SLOT_TAKEN_ERROR)
    expect(g.supabase.callsTo('appointments', 'insert')).toHaveLength(0)
  })

  it('needs_team: 422 com a orientação, nada gravado', async () => {
    setup('on', { patients: { select: { data: null }, insert: { data: { id: 'pat1', full_name: 'Maria Souza', birth_date: null, cpf: null, email: null } } } })
    g.bookOnProdoctor.mockResolvedValue({ ok: false, reason: 'needs_team', detail: 'Paciente com cadastro duplicado no ProDoctor' })
    const res = await POST(post(validBody()))
    expect(res.status).toBe(422)
    expect((await res.json()).error).toContain('Confira a agenda de lá antes de tentar de novo.')
    expect(g.supabase.callsTo('appointments', 'insert')).toHaveLength(0)
  })

  it.each([
    ['sem nascimento', { birth_date: undefined }],
    ['sem sexo', { sex: undefined }],
    ['nome "Paciente"', { patient_name: 'Paciente' }],
    ['horário no passado', { scheduled_at: '2020-01-01T09:00:00-03:00' }],
  ])('%s: 400 sem chamar o ProDoctor', async (_label, over) => {
    setup('on')
    const res = await POST(post({ ...validBody(), ...over }))
    expect(res.status).toBe(400)
    expect(g.bookOnProdoctor).not.toHaveBeenCalled()
    expect(g.supabase.callsTo('appointments', 'insert')).toHaveLength(0)
  })

  it('convênio sem correspondente: 400 com a orientação', async () => {
    setup('on', {
      health_insurers: { select: { data: [{ id: 'ins1' }] } },
      prodoctor_insurer_map: { select: { data: [] } },
    })
    const res = await POST(post({ ...validBody(), health_plan: 'Unimed' }))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe(PRODOCTOR_NO_INSURER_ERROR)
    expect(g.bookOnProdoctor).not.toHaveBeenCalled()
  })

  it('nome de convênio que casa com dois: 400', async () => {
    setup('on', { health_insurers: { select: { data: [{ id: 'a' }, { id: 'b' }] } } })
    const res = await POST(post({ ...validBody(), health_plan: 'Unimed' }))
    expect(res.status).toBe(400)
    expect(g.bookOnProdoctor).not.toHaveBeenCalled()
  })

  it('mesmo telefone com outro nome: cadastro intacto e patient_id nulo', async () => {
    setup('on', {
      patients: { select: { data: { id: 'mae', full_name: 'Joana Souza', birth_date: '1965-01-01', cpf: '111', email: 'j@x.com' } } },
      appointments: { insert: { data: { id: 'a1', status: 'agendado', billing_type: null } } },
    })
    g.bookOnProdoctor.mockResolvedValue({ ok: true, pacienteCodigo: 56 })
    const res = await POST(post(validBody()))
    expect(res.status).toBe(201)
    expect(g.supabase.callsTo('patients', 'update')).toHaveLength(0)
    expect(g.bookOnProdoctor.mock.calls[0][2].patient).toMatchObject({ patientId: null, cpf: null, email: null })
    expect(g.supabase.callsTo('appointments', 'insert')[0].payload).toMatchObject({ patient_id: null, patient_name: 'Maria Souza' })
  })

  it('espelho falhou depois de marcar: desfaz lá e avisa', async () => {
    setup('on', {
      patients: { select: { data: null }, insert: { data: { id: 'pat1', full_name: 'Maria Souza', birth_date: null, cpf: null, email: null } } },
      appointments: { insert: { data: null, error: { message: 'falhou' } } },
    })
    g.bookOnProdoctor.mockResolvedValue({ ok: true, pacienteCodigo: 55 })
    g.cancelOnProdoctor.mockResolvedValue({ ok: true })
    const res = await POST(post(validBody()))
    expect(res.status).toBe(500)
    expect((await res.json()).error).toBe(PRODOCTOR_MIRROR_UNDONE_ERROR)
    expect(g.cancelOnProdoctor).toHaveBeenCalledTimes(1)
  })

  it('unidade de outra account (ou sem acesso): recusada antes do ProDoctor', async () => {
    setup('on', { workspaces: { select: { data: null } } })
    const res = await POST(post({ ...validBody(), workspace_id: 'outra' }))
    expect(res.status).toBe(400)
    expect(g.bookOnProdoctor).not.toHaveBeenCalled()
  })
})

describe('GET /api/agenda/slots', () => {
  const get = (qs: string) => new Request(`https://app.test/api/agenda/slots?${qs}`) as never

  it('unidade sem ProDoctor: mesma resposta, com source medscale', async () => {
    setup('off')
    g.getAvailableSlots.mockResolvedValue([
      { start: new Date('2026-12-20T12:00:00Z'), end: new Date('2026-12-20T12:30:00Z'), available: true },
    ])
    const res = await SLOTS(get('date=2026-12-20'))
    const json = await res.json()
    expect(json.source).toBe('medscale')
    expect(json.slots[0]).toMatchObject({ start: '2026-12-20T12:00:00.000Z', available: true })
  })

  it('ProDoctor: só os livres de lá, com offset de São Paulo e 30 min', async () => {
    setup('on')
    vi.spyOn(global, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      payload: { agendamentos: [{ data: '20/12/2030', hora: '09:00', localProDoctor: { codigo: 3 }, usuario: { codigo: 7 } }] },
    })))
    const res = await SLOTS(get('date=2030-12-20'))
    const json = await res.json()
    expect(res.status).toBe(200)
    expect(json).toEqual({
      date: '2030-12-20',
      source: 'prodoctor',
      slots: [{ start: '2030-12-20T09:00:00-03:00', end: '2030-12-20T09:30:00-03:00', available: true, label: '09:00' }],
    })
    expect(g.getAvailableSlots).not.toHaveBeenCalled()
  })

  it('hoje: tira os horários que já passaram', async () => {
    setup('on')
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date())
    const [y, m, d] = today.split('-')
    vi.spyOn(global, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      payload: { agendamentos: [
        { data: `${d}/${m}/${y}`, hora: '00:00' },
        { data: `${d}/${m}/${y}`, hora: '23:59' },
      ] },
    })))
    const json = await (await SLOTS(get(`date=${today}`))).json()
    expect(json.slots.map((s: { label: string }) => s.label)).toEqual(['23:59'])
  })

  it('ProDoctor fora do ar: 503, nunca horários da MedScale', async () => {
    setup('on')
    vi.spyOn(global, 'fetch').mockResolvedValue(new Response('', { status: 503 }))
    const res = await SLOTS(get('date=2030-12-20'))
    expect(res.status).toBe(503)
    expect(await res.json()).toEqual({ error: PRODOCTOR_UNAVAILABLE_SLOTS_ERROR, source: 'prodoctor' })
    expect(g.getAvailableSlots).not.toHaveBeenCalled()
  })

  it('segredo ilegível: 503', async () => {
    setup('unreadable')
    expect((await SLOTS(get('date=2030-12-20'))).status).toBe(503)
  })

  it('sem o módulo agenda: recusado', async () => {
    setup('off')
    g.session.modules = []
    expect((await SLOTS(get('date=2030-12-20'))).status).toBe(403)
  })
})

describe('DELETE e PATCH de consulta do ProDoctor', () => {
  const mirror = (over: Record<string, unknown> = {}) => ({
    id: 'a1', workspace_id: 'w1', account_id: 'acc1', patient_id: 'pat1', status: 'agendado',
    gcal_event_id: null, health_plan: null, procedure_id: null, insurer_id: null, duration_min: 30,
    scheduled_at: '2030-12-20T12:00:00Z', prodoctor_local_codigo: 4, prodoctor_usuario_codigo: 8,
    prodoctor_paciente_codigo: 55, billing_type: null, ...over,
  })
  const req = (method: string, url = 'https://app.test/api/appointments/a1', body?: unknown) =>
    new Request(url, {
      method,
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }) as never
  const ctx = { params: Promise.resolve({ id: 'a1' }) }

  it('cancela no ProDoctor com os códigos da consulta e só depois aqui', async () => {
    setup('on', { appointments: { select: { data: mirror() } } })
    g.cancelOnProdoctor.mockResolvedValue({ ok: true })
    const res = await DELETE(req('DELETE'), ctx)
    expect(res.status).toBe(200)
    expect(g.cancelOnProdoctor.mock.calls[0][1]).toEqual({
      id: 'a1', localCodigo: 4, usuarioCodigo: 8, pacienteCodigo: 55, start: new Date('2030-12-20T12:00:00Z'),
    })
    expect(g.supabase.callsTo('appointments', 'update')[0].payload).toEqual({ status: 'cancelado' })
    expect(g.syncRevenue).toHaveBeenCalledWith(expect.anything(), 'a1', 'cancelado')
  })

  it('já cancelada: ok sem chamar o ProDoctor', async () => {
    setup('on', { appointments: { select: { data: mirror({ status: 'cancelado' }) } } })
    const res = await DELETE(req('DELETE'), ctx)
    expect(res.status).toBe(200)
    expect(g.cancelOnProdoctor).not.toHaveBeenCalled()
  })

  it('mismatch: 409 com code, nada muda', async () => {
    setup('on', { appointments: { select: { data: mirror() } } })
    g.cancelOnProdoctor.mockResolvedValue({ ok: false, mismatch: true, detail: 'x' })
    const res = await DELETE(req('DELETE'), ctx)
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: PRODOCTOR_CANCEL_MISMATCH_QUESTION, code: 'prodoctor_mismatch' })
    expect(g.supabase.callsTo('appointments', 'update')).toHaveLength(0)
  })

  it('local_only: confere de novo lá e cancela só aqui no mismatch', async () => {
    setup('on', { appointments: { select: { data: mirror() } } })
    g.cancelOnProdoctor.mockResolvedValue({ ok: false, mismatch: true, detail: 'x' })
    const res = await DELETE(req('DELETE', 'https://app.test/api/appointments/a1?local_only=1'), ctx)
    expect(res.status).toBe(200)
    expect(g.cancelOnProdoctor).toHaveBeenCalledTimes(1)
    expect(g.supabase.callsTo('appointments', 'update')[0].payload).toEqual({ status: 'cancelado' })
  })

  it('local_only com o ProDoctor fora do ar: nada muda', async () => {
    setup('on', { appointments: { select: { data: mirror() } } })
    g.cancelOnProdoctor.mockResolvedValue({ ok: false, detail: 'ProDoctor fora do ar ou sem resposta.' })
    const res = await DELETE(req('DELETE', 'https://app.test/api/appointments/a1?local_only=1'), ctx)
    expect(res.status).toBe(502)
    expect(g.supabase.callsTo('appointments', 'update')).toHaveLength(0)
  })

  it('ProDoctor fora do ar: 502 e a consulta continua', async () => {
    setup('on', { appointments: { select: { data: mirror() } } })
    g.cancelOnProdoctor.mockResolvedValue({ ok: false, detail: 'fora' })
    const res = await DELETE(req('DELETE'), ctx)
    expect(res.status).toBe(502)
    expect(g.supabase.callsTo('appointments', 'update')).toHaveLength(0)
  })

  it('conexão desligada ou ilegível: 503 sem chamar o ProDoctor', async () => {
    setup('unreadable', { appointments: { select: { data: mirror() } } })
    expect((await DELETE(req('DELETE'), ctx)).status).toBe(503)
    setup('off', { appointments: { select: { data: mirror() } } })
    expect((await DELETE(req('DELETE'), ctx)).status).toBe(503)
    expect(g.cancelOnProdoctor).not.toHaveBeenCalled()
  })

  it('PATCH aceita realizado, que fica só aqui', async () => {
    setup('on', { appointments: { select: { data: mirror() }, update: { data: mirror({ status: 'realizado' }) } } })
    const res = await PATCH(req('PATCH', undefined, { status: 'realizado' }), ctx)
    expect(res.status).toBe(200)
    expect(g.supabase.callsTo('appointments', 'update')[0].payload).toMatchObject({ status: 'realizado' })
    expect(g.cancelOnProdoctor).not.toHaveBeenCalled()
    expect(g.bookOnProdoctor).not.toHaveBeenCalled()
  })

  it('PATCH recusa cancelado, mudança de horário e consulta já cancelada', async () => {
    setup('on', { appointments: { select: { data: mirror() } } })
    const cancel = await PATCH(req('PATCH', undefined, { status: 'cancelado' }), ctx)
    expect(cancel.status).toBe(400)
    expect((await cancel.json()).error).toBe(PRODOCTOR_READONLY_ERROR)
    expect((await PATCH(req('PATCH', undefined, { scheduled_at: '2030-12-20T13:00:00Z' }), ctx)).status).toBe(400)
    setup('on', { appointments: { select: { data: mirror({ status: 'cancelado' }) } } })
    expect((await PATCH(req('PATCH', undefined, { notes: 'x' }), ctx)).status).toBe(400)
    expect(g.supabase.callsTo('appointments', 'update')).toHaveLength(0)
  })
})
