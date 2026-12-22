import { describe, it, expect, vi } from 'vitest'
import { createSupabaseMock, type SupabaseMock } from '../helpers/supabase-mock'

const g = vi.hoisted(() => ({ supabase: null as unknown as SupabaseMock, listEvents: vi.fn(async () => []) }))
vi.mock('@/lib/supabase/server', () => ({ createAdminClient: () => g.supabase.client }))
vi.mock('@/lib/google/calendar', () => ({ listEvents: g.listEvents }))

import { getAttendanceSlotsByDay, isAttendanceSlot } from '@/lib/google/availability'

const NOW = new Date('2026-12-22T11:00:00-03:00')
// Segunda 14:00–16:40 e sexta 08:20–11:00, consultas de 40 min.
const RULES = [
  { day_of_week: 1, start_time: '14:00:00', end_time: '16:40:00', slot_duration: 40, interval_weeks: 1, anchor_date: null },
  { day_of_week: 5, start_time: '08:20:00', end_time: '11:00:00', slot_duration: 40, interval_weeks: 1, anchor_date: null },
]

function setup(exceptions: unknown[] = [], over: Parameters<typeof createSupabaseMock>[0] = {}) {
  g.supabase = createSupabaseMock({
    availability_rules: { select: { data: RULES } },
    availability_exceptions: { select: { data: exceptions } },
    ...over,
  })
}

describe('horários de atendimento cadastrados', () => {
  it('só os dias e horários do expediente, sem os bloqueados', async () => {
    setup([
      { date: '2027-01-01', type: 'blocked', start_time: null, end_time: null },
      { date: '2027-01-04', type: 'blocked', start_time: '14:00', end_time: '15:00' },
    ])
    const r = await getAttendanceSlotsByDay('w1', NOW)
    expect(Object.keys(r).slice(0, 4)).toEqual(['2026-12-25', '2026-12-28', '2027-01-04', '2027-01-08'])
    expect(r['2026-12-28']).toEqual(['14:00', '14:40', '15:20', '16:00'])
    expect(r['2027-01-04']).toEqual(['15:20', '16:00'])
    expect(g.listEvents).not.toHaveBeenCalled()
  })

  it('isAttendanceSlot recusa outro dia e horário fora da grade', async () => {
    setup()
    expect(await isAttendanceSlot('w1', new Date('2026-12-28T14:40:00-03:00'))).toBe(true)
    expect(await isAttendanceSlot('w1', new Date('2026-12-28T14:20:00-03:00'))).toBe(false)
    expect(await isAttendanceSlot('w1', new Date('2026-12-28T17:00:00-03:00'))).toBe(false)
    expect(await isAttendanceSlot('w1', new Date('2026-12-29T09:00:00-03:00'))).toBe(false)
  })

  it('erro de leitura lança, em vez de parecer sem expediente', async () => {
    setup([], { availability_rules: { select: { data: null, error: { message: 'x' } } } })
    await expect(getAttendanceSlotsByDay('w1', NOW)).rejects.toThrow()
    setup([], { availability_exceptions: { select: { data: null, error: { message: 'x' } } } })
    await expect(isAttendanceSlot('w1', NOW)).rejects.toThrow()
  })
})
