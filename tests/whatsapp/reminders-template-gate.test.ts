import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { createSupabaseMock, filterValue, type SupabaseMock } from '../helpers/supabase-mock'

const g = vi.hoisted(() => ({
  supabase: null as unknown as { client: unknown },
  sendReminderTemplate: vi.fn(),
}))

vi.mock('@/lib/supabase/server', () => ({ createAdminClient: () => g.supabase.client }))
vi.mock('@/lib/cron-auth', () => ({ requireCronAuth: () => null }))
vi.mock('@/lib/whatsapp/send', () => ({ sendReminderTemplate: g.sendReminderTemplate }))
vi.mock('@/lib/crypto', () => ({ decryptToken: (t: string) => t }))

import { POST } from '@/app/api/cron/reminders/route'

const APPT = (id: string, account: string) => ({
  id,
  workspace_id: `w-${account}`,
  account_id: account,
  patient_name: 'Paciente',
  patient_phone: '5571999990000',
  scheduled_at: new Date(Date.now() + 24 * 3600_000).toISOString(),
})

let supabase: SupabaseMock

beforeEach(() => {
  g.sendReminderTemplate.mockReset().mockResolvedValue({})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  supabase = createSupabaseMock({
    appointments: { select: { data: [APPT('ap-ok', 'acc-ok'), APPT('ap-pend', 'acc-pend'), APPT('ap-pend-2', 'acc-pend')] } },
    workspaces: { select: { data: [{ id: 'w-acc-ok', name: 'A' }, { id: 'w-acc-pend', name: 'B' }] } },
    bot_config: {
      select: (call) => {
        // Lista das conexões (in account_id) vs. leitura da WABA de uma account (eq).
        const account = filterValue(call, 'eq', 'account_id') as string | undefined
        if (!account) {
          return {
            data: [
              { account_id: 'acc-ok', phone_number_id: 'pn-ok', meta_token: 't' },
              { account_id: 'acc-pend', phone_number_id: 'pn-pend', meta_token: 't' },
            ],
          }
        }
        return { data: { waba_id: `waba-${account}` } }
      },
    },
    whatsapp_templates: {
      select: (call) => ({ data: { status: filterValue(call, 'eq', 'waba_id') === 'waba-acc-ok' ? 'approved' : 'pending' } }),
    },
  })
  g.supabase = supabase
})

afterEach(() => vi.restoreAllMocks())

describe('cron de lembretes', () => {
  it('pula a account cujo template não está aprovado, sem tentar enviar', async () => {
    const res = await POST(new NextRequest('http://localhost/api/cron/reminders', { method: 'POST' }))
    const json = await res.json()

    expect(g.sendReminderTemplate).toHaveBeenCalledTimes(1)
    expect(g.sendReminderTemplate).toHaveBeenCalledWith(expect.objectContaining({ appointmentId: 'ap-ok' }))
    expect(json).toMatchObject({ sent: 1, skipped: 2 })
    // A account pendente não é marcada como lembrada: tenta de novo na próxima hora.
    const marked = supabase.callsTo('appointments', 'update').map((c) => filterValue(c, 'eq', 'id'))
    expect(marked).toEqual(['ap-ok'])
    // Status lido uma vez por account, não por consulta.
    expect(supabase.callsTo('whatsapp_templates', 'select')).toHaveLength(2)
  })
})
