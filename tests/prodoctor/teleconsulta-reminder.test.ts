import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createSupabaseMock, type SupabaseMock } from '../helpers/supabase-mock'

const g = vi.hoisted(() => ({ supabase: null as unknown as SupabaseMock, send: vi.fn<(p: { appointmentId: string; address: string }) => Promise<unknown>>(async () => ({})) }))
vi.mock('@/lib/supabase/server', () => ({ createAdminClient: () => g.supabase.client }))
vi.mock('@/lib/whatsapp/send', () => ({ sendReminderTemplate: g.send }))
vi.mock('@/lib/crypto', () => ({ decryptToken: (t: string) => t }))

import { POST } from '@/app/api/cron/reminders/route'

const appt = (id: string) => ({
  id, workspace_id: 'w1', account_id: 'a1', patient_name: 'Maria', patient_phone: '5511', scheduled_at: '2026-12-16T12:00:00Z',
})

async function run(modality: { data: unknown; error?: unknown }) {
  g.supabase = createSupabaseMock({
    appointments: {
      select: (call) =>
        call.filters.some((f) => f[0] === 'select' && String(f[1]).includes('modality'))
          ? modality
          : { data: [appt('tele'), appt('pres')] },
    },
    workspaces: { select: { data: [{ id: 'w1', name: 'Moema', address: 'Rua das Flores, 120', city: null, state: null, zip_code: null }] } },
    bot_config: { select: { data: [{ account_id: 'a1', phone_number_id: 'pn', meta_token: 't' }] } },
  })
  const res = await POST(new Request('https://app.test/api/cron/reminders', {
    method: 'POST', headers: { authorization: 'Bearer cron-secret-test' },
  }) as never)
  const addresses = Object.fromEntries(g.send.mock.calls.map(([p]) => [p.appointmentId, p.address]))
  return { body: await res.json(), addresses }
}

describe('lembrete da teleconsulta', () => {
  beforeEach(() => { g.send.mockClear() })

  it('teleconsulta não leva o endereço; presencial leva', async () => {
    const { addresses } = await run({ data: [{ id: 'tele', modality: 'teleconsulta' }, { id: 'pres', modality: 'presencial' }] })
    expect(addresses).toEqual({ tele: 'Teleconsulta (o link chega por e-mail)', pres: 'Rua das Flores, 120' })
  })

  it('sem a migration, os lembretes saem como antes', async () => {
    const { body, addresses } = await run({ data: null, error: { code: '42703' } })
    expect(body.sent).toBe(2)
    expect(addresses.tele).toBe('Rua das Flores, 120')
  })
})
