// Sincronização da agenda do ProDoctor para prodoctor_agenda_events (só leitura
// lá; só service role aqui). Nunca grava em appointments nem em patients, e
// nunca escreve no ProDoctor.
//
// A atualização dos espelhos (cancelar/remarcar consultas da MedScale quando a
// recepção mexe lá) NÃO está aqui de propósito: depende do passo 0 com a
// clínica (como uma desmarcada aparece em Listar e em Detalhar). Ver
// docs/prodoctor-smoke.md, "Agenda do dia".
//
// LGPD: logs e erros só com ids e contagens.

import type { SupabaseClient } from '@supabase/supabase-js'
import { format } from 'date-fns'
import { TZDate } from '@date-fns/tz'
import type { Database } from '@/types/database'
import { decryptToken } from '@/lib/crypto'
import { ProdoctorAuthError, ProdoctorRateLimitError } from '@/lib/prodoctor/client'
import { recordProdoctorResult, type ProdoctorConnection } from '@/lib/prodoctor/connection'
import { listProdoctorDay, pacienteChave } from '@/lib/prodoctor/agenda'
import { saoPauloSlotStart } from '@/lib/prodoctor/slots'
import { addDaysToDate } from '@/lib/scheduling/recurrence'

type SupabaseAdmin = SupabaseClient<Database>

const TZ = 'America/Sao_Paulo'
export const AGENDA_SHORT_DAYS = 3 // hoje até +2
export const AGENDA_FULL_DAYS = 31 // hoje até +30
export const AGENDA_RANGE_DAYS = AGENDA_FULL_DAYS - 1
export const AGENDA_LOCK_MS = 5 * 60 * 1000
export const AGENDA_MIN_GAP_MS = 1000
export const AGENDA_RETENTION_DAYS = 60

export interface AgendaSyncOptions {
  full: boolean
  now?: Date
  /** Instante (ms) a partir do qual não começa outro dia. */
  deadline?: number
  sleep?: (ms: number) => Promise<void>
  clock?: () => number
}

export interface AgendaUnitResult {
  workspaceId: string
  outcome: 'ok' | 'partial' | 'locked' | 'blocked' | 'unreadable' | 'stopped'
  daysOk: number
  daysFailed: number
  events: number
}

export interface AgendaSyncSummary {
  full: boolean
  units: AgendaUnitResult[]
  retentionDeleted: boolean
}

interface UnitRow {
  workspace_id: string
  api_key_enc: string
  api_password_enc: string
  local_codigo: number | null
  usuario_codigo: number | null
  agenda_synced_at: string | null
}

/** Início do dia seguinte em SP, como instante. */
function dayBounds(day: string): { from: string; to: string } {
  return {
    from: new Date(saoPauloSlotStart(day, '00:00').getTime()).toISOString(),
    to: new Date(saoPauloSlotStart(addDaysToDate(day, 1), '00:00').getTime()).toISOString(),
  }
}

/** Trava condicional: só pega a unidade se não houver rodada em andamento (ou se a dela venceu). */
async function acquireLock(admin: SupabaseAdmin, workspaceId: string, now: Date): Promise<boolean> {
  const stale = new Date(now.getTime() - AGENDA_LOCK_MS).toISOString()
  const { data, error } = await admin
    .from('prodoctor_connections')
    .update({ agenda_sync_started_at: now.toISOString() })
    .eq('workspace_id', workspaceId)
    .eq('enabled', true)
    .eq('agenda_sync_enabled', true)
    .or(`agenda_sync_started_at.is.null,agenda_sync_started_at.lt.${stale}`)
    .select('workspace_id')
  return !error && Array.isArray(data) && data.length > 0
}

/** Grava um dia lido com sucesso: upsert dos vistos e remoção dos que sumiram. false = não gravou (dia conta como falho). */
async function writeDay(
  admin: SupabaseAdmin,
  conn: ProdoctorConnection,
  day: string,
  items: Awaited<ReturnType<typeof listProdoctorDay>>,
  seenAt: string,
): Promise<boolean> {
  if (items.length > 0) {
    // first_seen_at fica de fora: no insert vem do default; no update não muda.
    const rows = items.map((it) => ({
      workspace_id: conn.workspaceId,
      local_codigo: conn.localCodigo,
      usuario_codigo: conn.usuarioCodigo,
      starts_at: it.startsAt,
      paciente_codigo: it.pacienteCodigo,
      paciente_nome: it.pacienteNome,
      paciente_chave: pacienteChave(it),
      last_seen_at: seenAt,
    }))
    const { error } = await admin
      .from('prodoctor_agenda_events')
      .upsert(rows, { onConflict: 'workspace_id,local_codigo,usuario_codigo,starts_at,paciente_chave' })
    if (error) return false
  }
  // O que não veio nesta leitura (desmarcado, remarcado, ou de outro local/médico) sai.
  const { from, to } = dayBounds(day)
  const { error } = await admin
    .from('prodoctor_agenda_events')
    .delete()
    .eq('workspace_id', conn.workspaceId)
    .gte('starts_at', from)
    .lt('starts_at', to)
    .lt('last_seen_at', seenAt)
  return !error
}

/** Uma rodada. Nunca lança por causa de uma unidade: cada uma registra o próprio resultado. */
export async function syncProdoctorAgenda(admin: SupabaseAdmin, opts: AgendaSyncOptions): Promise<AgendaSyncSummary> {
  const now = opts.now ?? new Date()
  const clock = opts.clock ?? (() => Date.now())
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const deadline = opts.deadline ?? Number.POSITIVE_INFINITY
  const summary: AgendaSyncSummary = { full: opts.full, units: [], retentionDeleted: false }

  // Unidade sincronizada há mais tempo primeiro: se o tempo acabar, ela não fica para trás de novo.
  const { data, error } = await admin
    .from('prodoctor_connections')
    .select('workspace_id, api_key_enc, api_password_enc, local_codigo, usuario_codigo, agenda_synced_at')
    .eq('enabled', true)
    .eq('agenda_sync_enabled', true)
    .order('agenda_synced_at', { ascending: true, nullsFirst: true })
  if (error) throw new Error('Falha ao listar unidades com a agenda do ProDoctor')

  const today = format(new TZDate(now, TZ), 'yyyy-MM-dd')
  const dayCount = opts.full ? AGENDA_FULL_DAYS : AGENDA_SHORT_DAYS
  const days = Array.from({ length: dayCount }, (_, i) => addDaysToDate(today, i))

  // 120 req/min por contrato (chave), dividido com a Clara: chamadas em sequência,
  // com pelo menos 1 s entre elas, e 429/401 para o contrato inteiro nesta rodada.
  const blockedContracts = new Set<string>()
  let lastCallAt = Number.NEGATIVE_INFINITY
  let outOfTime = false

  for (const row of (data ?? []) as UnitRow[]) {
    const result: AgendaUnitResult = { workspaceId: row.workspace_id, outcome: 'ok', daysOk: 0, daysFailed: 0, events: 0 }
    summary.units.push(result)

    if (outOfTime || clock() >= deadline) {
      outOfTime = true
      result.outcome = 'stopped'
      continue
    }
    if (row.local_codigo == null || row.usuario_codigo == null) {
      result.outcome = 'unreadable'
      continue
    }
    let conn: ProdoctorConnection
    try {
      conn = {
        workspaceId: row.workspace_id,
        enabled: true,
        apiKey: decryptToken(row.api_key_enc),
        apiPassword: decryptToken(row.api_password_enc),
        localCodigo: row.local_codigo,
        usuarioCodigo: row.usuario_codigo,
        particularConvenioCodigo: null,
      }
    } catch {
      result.outcome = 'unreadable'
      continue
    }
    if (blockedContracts.has(conn.apiKey)) {
      result.outcome = 'blocked'
      continue
    }
    if (!(await acquireLock(admin, conn.workspaceId, new Date(clock())))) {
      result.outcome = 'locked'
      continue
    }

    const seenAt = new Date(clock()).toISOString()
    let failure: unknown | null = null
    for (const day of days) {
      if (clock() >= deadline) {
        outOfTime = true
        break
      }
      const wait = lastCallAt + AGENDA_MIN_GAP_MS - clock()
      if (wait > 0) await sleep(wait)
      lastCallAt = clock()
      try {
        const items = await listProdoctorDay(conn, day)
        if (await writeDay(admin, conn, day, items, seenAt)) {
          result.daysOk++
          result.events += items.length
        } else {
          result.daysFailed++
        }
      } catch (err) {
        // Dia que falhou não muda nada: nenhum evento apagado.
        result.daysFailed++
        failure = err
        if (err instanceof ProdoctorRateLimitError || err instanceof ProdoctorAuthError) {
          blockedContracts.add(conn.apiKey)
          break
        }
      }
    }

    const complete = result.daysOk === days.length
    result.outcome = complete ? 'ok' : blockedContracts.has(conn.apiKey) ? 'blocked' : result.daysOk + result.daysFailed < days.length ? 'stopped' : 'partial'
    const patch: Database['public']['Tables']['prodoctor_connections']['Update'] = { agenda_sync_started_at: null }
    if (complete) patch.agenda_synced_at = new Date(clock()).toISOString()
    await admin.from('prodoctor_connections').update(patch).eq('workspace_id', conn.workspaceId)
    if (failure !== null || complete) await recordProdoctorResult(admin, conn.workspaceId, failure)
    console.log(
      `[prodoctor-agenda] workspace=${conn.workspaceId} resultado=${result.outcome} dias_ok=${result.daysOk} dias_falhos=${result.daysFailed} eventos=${result.events}`,
    )
  }

  // Retenção: a rodada completa apaga o que tem mais de 60 dias.
  if (opts.full) {
    const cutoff = new Date(now.getTime() - AGENDA_RETENTION_DAYS * 24 * 3600 * 1000).toISOString()
    const { error: delError } = await admin.from('prodoctor_agenda_events').delete().lt('starts_at', cutoff)
    summary.retentionDeleted = !delError
  }

  return summary
}
