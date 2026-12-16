import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createSupabaseMock, type SupabaseMock, type SupabaseMockConfig } from '../helpers/supabase-mock'

const g = vi.hoisted(() => ({
  supabase: null as unknown as SupabaseMock,
  cancelEvent: vi.fn(),
}))

vi.mock('@/lib/supabase/server', () => ({
  createAdminClient: () => g.supabase.client,
  createClient: async () => g.supabase.client,
}))
vi.mock('@/lib/session/api', () => ({
  requireWorkspaceSession: async () => ({
    session: { userId: 'u1', accountId: 'acc1', workspaceId: 'w1', role: 'member', modules: ['agenda'] },
  }),
  requireModule: () => null,
}))
vi.mock('@/lib/google/calendar', () => ({
  createEvent: vi.fn(),
  cancelEvent: g.cancelEvent,
  deleteEvent: vi.fn(),
  updateEvent: vi.fn(),
}))
vi.mock('@/lib/google/auth', () => ({ isGoogleConnected: async () => ({ connected: false, email: null }) }))
vi.mock('@/lib/revenue/cycle', () => ({
  applyAppointmentRevenue: vi.fn(),
  syncRevenueEntryToAppointmentStatus: vi.fn(),
}))
vi.mock('@/lib/billing/guides', () => ({ ensureGuideSafely: vi.fn() }))

import { PATCH, DELETE } from '@/app/api/appointments/[id]/route'
import { PRODOCTOR_READONLY_ERROR } from '@/lib/prodoctor/connection'

const baseAppointment = {
  id: 'a1', workspace_id: 'w1', account_id: 'acc1', patient_id: 'pat1',
  status: 'agendado', gcal_event_id: null, health_plan: null, procedure_id: null,
  duration_min: 30, scheduled_at: '2026-12-10T13:00:00Z',
}

function setup(prodoctorCode: number | null, config: SupabaseMockConfig = {}) {
  g.supabase = createSupabaseMock({
    appointments: {
      select: { data: { ...baseAppointment, prodoctor_paciente_codigo: prodoctorCode } },
      update: { data: { ...baseAppointment, prodoctor_paciente_codigo: prodoctorCode, billing_type: null } },
    },
    ...config,
  })
}

const request = (method: string, body?: unknown) =>
  new Request('https://app.test/api/appointments/a1', {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }) as never
const ctx = { params: Promise.resolve({ id: 'a1' }) }

describe('consulta espelhada do ProDoctor: horário e paciente só leitura', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('PATCH recusa mudar horário de consulta ProDoctor', async () => {
    setup(777)
    const res = await PATCH(request('PATCH', { scheduled_at: '2026-12-10T14:00:00Z' }), ctx)
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe(PRODOCTOR_READONLY_ERROR)
    expect(g.supabase.callsTo('appointments', 'update')).toHaveLength(0)
  })

  it('PATCH recusa cancelar', async () => {
    setup(777)
    const res = await PATCH(request('PATCH', { status: 'cancelado' }), ctx)
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe(PRODOCTOR_READONLY_ERROR)
    expect(g.supabase.callsTo('appointments', 'update')).toHaveLength(0)
  })

  it('PATCH aceita notas', async () => {
    setup(777)
    const res = await PATCH(request('PATCH', { notes: 'trazer exames' }), ctx)
    expect(res.status).toBe(200)
    expect(g.supabase.callsTo('appointments', 'update')).toHaveLength(1)
  })

  it('PATCH aceita registrar a presença (no_show, realizado, confirmado)', async () => {
    for (const status of ['no_show', 'realizado', 'confirmado']) {
      setup(777)
      const res = await PATCH(request('PATCH', { status }), ctx)
      expect(res.status).toBe(200)
      expect(g.supabase.callsTo('appointments', 'update')[0].payload).toMatchObject({ status })
    }
  })

  it('DELETE sem conexão com o ProDoctor: 503 e nada muda (cancelar é pelo ProDoctor)', async () => {
    setup(777)
    const res = await DELETE(request('DELETE'), ctx)
    expect(res.status).toBe(503)
    expect(g.supabase.callsTo('appointments', 'update')).toHaveLength(0)
    expect(g.cancelEvent).not.toHaveBeenCalled()
  })

  it('consulta sem ProDoctor segue editável', async () => {
    setup(null)
    const patch = await PATCH(request('PATCH', { status: 'cancelado' }), ctx)
    expect(patch.status).toBe(200)
    const del = await DELETE(request('DELETE'), ctx)
    expect(del.status).toBe(200)
  })
})
