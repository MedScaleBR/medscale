import type { SupabaseClient } from '@supabase/supabase-js'
import { format } from 'date-fns'
import { TZDate } from '@date-fns/tz'
import type { Database } from '@/types/database'
import { botSlotsLookaheadDays } from '@/lib/google/availability'
import { addDaysToDate } from '@/lib/scheduling/recurrence'
import { fromProdoctorDate, prodoctorRequest, toProdoctorDate } from '@/lib/prodoctor/client'
import type { ProdoctorConnection } from '@/lib/prodoctor/connection'

type SupabaseAdmin = SupabaseClient<Database>

const TZ = 'America/Sao_Paulo'

export const PRODOCTOR_SLOTS_TTL_MS = 2 * 60 * 1000

interface LivresItem {
  data?: string
  hora?: string
  localProDoctor?: { codigo?: number } | null
  usuario?: { codigo?: number } | null
}

interface SlotsCache {
  from: string
  to: string
  byDay: Record<string, string[]>
}

// O swagger diz "até 5000" e trata turnos e dias como opcionais, mas a API real
// recusa acima de 1000 e exige ao menos um turno e um dia da semana. Pedimos
// todos: quem limita os dias e horários é a agenda do ProDoctor.
const LIVRES_FILTER = {
  quantidade: 1000,
  turnos: { manha: true, tarde: true, noite: true },
  diasNaSemana: { domingo: true, segunda: true, terca: true, quarta: true, quinta: true, sexta: true, sabado: true },
}

/** Busca o período no ProDoctor: { 'AAAA-MM-DD': ['HH:mm', ...] }, ordenado e sem duplicatas. */
async function fetchSlots(conn: ProdoctorConnection, from: string, to: string): Promise<Record<string, string[]>> {
  const payload = await prodoctorRequest<{ agendamentos?: LivresItem[] } | null>(
    conn, 'POST', '/api/v1/Agenda/Livres',
    {
      ...LIVRES_FILTER,
      periodo: { dataInicial: toProdoctorDate(from), dataFinal: toProdoctorDate(to) },
      usuario: { codigo: conn.usuarioCodigo },
      localProDoctor: { codigo: conn.localCodigo },
    },
  )
  const sets = new Map<string, Set<string>>()
  for (const it of payload?.agendamentos ?? []) {
    if (!it.data || !it.hora) continue
    // Defensivo: ignora o que veio de outro local ou médico.
    if (it.localProDoctor?.codigo != null && it.localProDoctor.codigo !== conn.localCodigo) continue
    if (it.usuario?.codigo != null && it.usuario.codigo !== conn.usuarioCodigo) continue
    const day = fromProdoctorDate(it.data)
    const hm = it.hora.slice(0, 5)
    if (!sets.has(day)) sets.set(day, new Set())
    sets.get(day)!.add(hm)
  }
  const byDay: Record<string, string[]> = {}
  for (const day of [...sets.keys()].sort()) byDay[day] = [...sets.get(day)!].sort()
  return byDay
}

/** Cache válido (dentro do TTL e cobrindo o período pedido) ou null. Nunca lança. */
async function readCache(
  supabase: SupabaseAdmin, workspaceId: string, now: Date, from: string, to: string,
): Promise<SlotsCache | null> {
  try {
    const { data } = await supabase
      .from('prodoctor_connections')
      .select('slots_cache, slots_cached_at')
      .eq('workspace_id', workspaceId)
      .maybeSingle()
    const row = data as { slots_cache?: SlotsCache | null; slots_cached_at?: string | null } | null
    if (!row?.slots_cache || !row.slots_cached_at) return null
    const age = now.getTime() - new Date(row.slots_cached_at).getTime()
    if (!(age >= 0 && age < PRODOCTOR_SLOTS_TTL_MS)) return null
    const c = row.slots_cache
    if (!c.byDay || c.from > from || c.to < to) return null
    return c
  } catch {
    return null
  }
}

/** Grava o cache; best-effort, nunca lança. */
async function writeCache(supabase: SupabaseAdmin, workspaceId: string, now: Date, cache: SlotsCache | null) {
  try {
    await supabase
      .from('prodoctor_connections')
      .update({ slots_cache: cache, slots_cached_at: cache ? now.toISOString() : null } as never)
      .eq('workspace_id', workspaceId)
  } catch {
    // cache é só otimização
  }
}

/**
 * { 'AAAA-MM-DD': ['HH:mm', ...] } a partir de amanhã (fuso SP), até `maxDays` dias com vaga,
 * sem passar de `openUntil` (null = sem limite) nem de botSlotsLookaheadDays(). Usa cache de 2 min.
 * `attendance`: horários de atendimento da MedScale; com ele, só fica o que está nos dois.
 * Lança erros do cliente (quem chama registra o resultado).
 */
export async function getProdoctorFreeSlotsByDay(
  supabase: SupabaseAdmin,
  conn: ProdoctorConnection,
  now: Date,
  opts: { maxDays: number; openUntil: string | null; attendance?: Record<string, string[]> },
): Promise<Record<string, string[]>> {
  const today = format(new TZDate(now, TZ), 'yyyy-MM-dd')
  const from = addDaysToDate(today, 1)
  const lookaheadEnd = addDaysToDate(today, botSlotsLookaheadDays())
  const to = opts.openUntil && opts.openUntil < lookaheadEnd ? opts.openUntil : lookaheadEnd
  if (to < from) return {}

  let cache = await readCache(supabase, conn.workspaceId, now, from, to)
  if (!cache) {
    cache = { from, to, byDay: await fetchSlots(conn, from, to) }
    await writeCache(supabase, conn.workspaceId, now, cache)
  }

  const result: Record<string, string[]> = {}
  for (const day of Object.keys(cache.byDay).sort()) {
    if (day < from || day > to) continue
    const free = opts.attendance
      ? cache.byDay[day].filter((hm) => opts.attendance![day]?.includes(hm))
      : cache.byDay[day]
    if (free.length === 0) continue
    if (Object.keys(result).length >= opts.maxDays) break
    result[day] = free
  }
  return result
}

/** Data ('AAAA-MM-DD') e hora ('HH:mm') do instante no fuso de São Paulo. */
export function saoPauloDayAndTime(start: Date): { day: string; hm: string } {
  const local = new TZDate(start, TZ)
  return { day: format(local, 'yyyy-MM-dd'), hm: format(local, 'HH:mm') }
}

/** Instante de um horário do ProDoctor ('AAAA-MM-DD' + 'HH:mm', fuso de São Paulo). */
export function saoPauloSlotStart(day: string, hm: string): TZDate {
  const [y, m, d] = day.split('-').map(Number)
  const [h, mi] = hm.split(':').map(Number)
  return new TZDate(y, m - 1, d, h, mi, TZ)
}

/**
 * Horários livres de um dia ('HH:mm'), direto do ProDoctor e sem cache — é a
 * tela da equipe escolhendo agora. Inclui hoje; quem chama tira os que já passaram.
 * Lança erros do cliente (quem chama registra o resultado).
 */
export async function getProdoctorFreeSlotsForDay(conn: ProdoctorConnection, day: string): Promise<string[]> {
  const byDay = await fetchSlots(conn, day, day)
  return byDay[day] ?? []
}

/** Revalidação sem cache: o horário (data+hora SP) ainda está livre? Lança erros do cliente. */
export async function isProdoctorSlotFree(conn: ProdoctorConnection, start: Date): Promise<boolean> {
  const { day, hm } = saoPauloDayAndTime(start)
  const byDay = await fetchSlots(conn, day, day)
  return (byDay[day] ?? []).includes(hm)
}

/** Descarta o cache (ex.: depois de criar ou cancelar um agendamento). Nunca lança. */
export async function invalidateProdoctorSlots(supabase: SupabaseAdmin, workspaceId: string): Promise<void> {
  await writeCache(supabase, workspaceId, new Date(), null)
}
