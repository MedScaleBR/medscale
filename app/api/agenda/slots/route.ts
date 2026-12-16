import { NextRequest, NextResponse } from 'next/server'
import { addMinutes, format } from 'date-fns'
import { getAvailableSlots } from '@/lib/google/availability'
import { requireModule, requireWorkspaceSession } from '@/lib/session/api'
import { createAdminClient } from '@/lib/supabase/server'
import { getProdoctorUnitState, recordProdoctorResult } from '@/lib/prodoctor/connection'
import { getProdoctorFreeSlotsForDay, saoPauloSlotStart } from '@/lib/prodoctor/slots'
import { PRODOCTOR_UNAVAILABLE_SLOTS_ERROR, saoPauloToday } from '@/lib/prodoctor/panel'

const SLOT_MIN = 30
const ISO_WITH_OFFSET = "yyyy-MM-dd'T'HH:mm:ssXXX"

// A unidade vem de ?workspace_id= (requireWorkspaceSession confere o acesso);
// sem ela, a unidade ativa.
export async function GET(req: NextRequest) {
  const result = await requireWorkspaceSession(req)
  if ('error' in result) return result.error
  const { session } = result
  // Quem usa estes horários marca pelo POST /api/appointments, que já exige o módulo.
  const moduleCheck = requireModule(session, 'agenda')
  if (moduleCheck) return moduleCheck

  const { searchParams } = new URL(req.url)
  const now = new Date()
  const dateParam = searchParams.get('date')

  const admin = createAdminClient()
  const prodoctor = await getProdoctorUnitState(admin, session.workspaceId)

  if (prodoctor.kind === 'unavailable') {
    return NextResponse.json({ error: PRODOCTOR_UNAVAILABLE_SLOTS_ERROR, source: 'prodoctor' }, { status: 503 })
  }

  if (prodoctor.kind === 'on') {
    const dateStr = dateParam && /^\d{4}-\d{2}-\d{2}$/.test(dateParam) ? dateParam : saoPauloToday(now)
    let free: string[]
    try {
      free = await getProdoctorFreeSlotsForDay(prodoctor.conn, dateStr)
      await recordProdoctorResult(admin, session.workspaceId, null)
    } catch (err) {
      await recordProdoctorResult(admin, session.workspaceId, err)
      console.warn(`[prodoctor] painel: horários indisponíveis workspace=${session.workspaceId}`)
      return NextResponse.json({ error: PRODOCTOR_UNAVAILABLE_SLOTS_ERROR, source: 'prodoctor' }, { status: 503 })
    }
    const slots = free
      .map((hm) => ({ hm, start: saoPauloSlotStart(dateStr, hm) }))
      // Hoje: só o que ainda não passou.
      .filter((s) => s.start.getTime() > now.getTime())
      .map((s) => ({
        start: format(s.start, ISO_WITH_OFFSET),
        end: format(addMinutes(s.start, SLOT_MIN), ISO_WITH_OFFSET),
        available: true,
        label: s.hm,
      }))
    return NextResponse.json({ date: dateStr, source: 'prodoctor', slots })
  }

  const dateStr = dateParam ?? format(new Date(), 'yyyy-MM-dd')
  const date = new Date(`${dateStr}T00:00:00-03:00`)
  const slots = await getAvailableSlots(session.workspaceId, date)

  return NextResponse.json({
    date: dateStr,
    source: 'medscale',
    slots: slots.map((s) => ({
      start: s.start.toISOString(),
      end: s.end.toISOString(),
      available: s.available,
      label: format(s.start, 'HH:mm'),
    })),
  })
}
