import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createSupabaseMock, type SupabaseMock } from '../helpers/supabase-mock'

const g = vi.hoisted(() => ({
  supabase: null as unknown as SupabaseMock,
  getAvailableSlots: vi.fn(),
  isSlotAvailable: vi.fn(),
  sendWaitlistTemplate: vi.fn(),
  sendWaitlistSpecificTemplate: vi.fn(),
}))

vi.mock('@/lib/cron-auth', () => ({ requireCronAuth: () => null }))
vi.mock('@/lib/supabase/server', () => ({ createAdminClient: () => g.supabase.client }))
vi.mock('@/lib/google/availability', () => ({
  getAvailableSlots: g.getAvailableSlots,
  isSlotAvailable: g.isSlotAvailable,
}))
vi.mock('@/lib/whatsapp/send', () => ({
  sendWaitlistTemplate: g.sendWaitlistTemplate,
  sendWaitlistSpecificTemplate: g.sendWaitlistSpecificTemplate,
}))
vi.mock('@/lib/crypto', () => ({ decryptToken: () => 'token' }))
vi.mock('@/lib/analytics/posthog-server', () => ({ trackWaitlistPatientNotified: vi.fn() }))

import { POST } from '@/app/api/cron/waitlist/route'

const entry = (id: string, workspace_id: string) => ({
  id, workspace_id, account_id: 'acc1', patient_name: 'Paciente', patient_phone: '5511999990000',
  notified_at: null, desired_date: null, desired_time: null, source: 'manual',
})

function setup(prodoctor: { select: { data: unknown; error?: unknown } }) {
  g.supabase = createSupabaseMock({
    waitlist: { select: { data: [entry('e1', 'wP'), entry('e2', 'wG')] } },
    workspaces: { select: { data: [{ id: 'wP', name: 'Unidade P' }, { id: 'wG', name: 'Unidade G' }] } },
    bot_config: { select: { data: [{ account_id: 'acc1', phone_number_id: 'pn', meta_token: 'enc' }] } },
    prodoctor_connections: { select: prodoctor.select },
  })
}

describe('cron da lista de espera e unidades ProDoctor', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    g.getAvailableSlots.mockResolvedValue([{ start: new Date('2026-12-10T13:00:00Z'), available: true }])
  })

  it('cron da lista de espera pula unidade ProDoctor', async () => {
    setup({ select: { data: [{ workspace_id: 'wP' }] } })
    const res = await POST(new Request('https://app.test/api/cron/waitlist', { method: 'POST' }) as never)
    expect(res.status).toBe(200)
    const calledFor = g.getAvailableSlots.mock.calls.map((c) => c[0])
    expect(calledFor).not.toContain('wP')
    expect(calledFor).toContain('wG')
    expect(g.sendWaitlistTemplate).toHaveBeenCalledTimes(1)
  })

  it('erro ao ler as conexões ProDoctor não derruba o cron (nenhuma unidade pulada)', async () => {
    setup({ select: { data: null, error: { message: 'boom' } } })
    await POST(new Request('https://app.test/api/cron/waitlist', { method: 'POST' }) as never)
    const calledFor = g.getAvailableSlots.mock.calls.map((c) => c[0])
    expect(calledFor).toContain('wP')
    expect(calledFor).toContain('wG')
  })

  it('entrada da Clara com horário numa unidade de 60 min é avisada', async () => {
    g.isSlotAvailable.mockResolvedValue(true)
    g.supabase = createSupabaseMock({
      waitlist: { select: { data: [{ ...entry('e3', 'wG'), source: 'bot', desired_date: '2026-12-10', desired_time: '08:00:00' }] } },
      workspaces: { select: { data: [{ id: 'wG', name: 'Unidade G' }] } },
      bot_config: { select: { data: [{ account_id: 'acc1', phone_number_id: 'pn', meta_token: 'enc' }] } },
      prodoctor_connections: { select: { data: [] } },
    })
    await POST(new Request('https://app.test/api/cron/waitlist', { method: 'POST' }) as never)
    expect(g.isSlotAvailable).toHaveBeenCalledWith('wG', expect.any(Date))
    expect(g.isSlotAvailable.mock.calls[0]).toHaveLength(2)
    expect(g.sendWaitlistSpecificTemplate).toHaveBeenCalledTimes(1)
  })
})
