import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/types/database'
import { PENDING_EXTERNAL_STATUS } from '@/types/database'
import { isBotPaused } from '@/lib/bot/pause'
import { decryptToken } from '@/lib/crypto'
import { brazilianPhoneKey } from '@/lib/phone'
import { ProdoctorValidationError } from '@/lib/prodoctor/client'
import { getProdoctorUnitState } from '@/lib/prodoctor/connection'
import { getProdoctorPatientContact, hasProdoctorAppointment } from '@/lib/prodoctor/returns'
import { firstName, isSendingTime, normalizeName, saoPauloDay, type HoldReason } from '@/lib/returns/config'
import { phoneLikePattern } from '@/lib/returns/opt-out'
import { renderReturnMessage, returnTemplateParams } from '@/lib/returns/template'
import { addDaysToDate } from '@/lib/scheduling/recurrence'
import { sendReturnReminderTemplate } from '@/lib/whatsapp/send'

type SupabaseAdmin = SupabaseClient<Database>
type Reminder = Database['public']['Tables']['return_reminders']['Row']
type Send = Database['public']['Tables']['return_reminder_sends']['Row']

const BATCH = 100
const SECOND_ATTEMPT_DAYS = 7
const PRODOCTOR_GAP_MS = 1000
const DAY_MS = 86_400_000
const RETRY_MS = 20 * 60 * 60 * 1000

export interface DispatchOptions {
  now?: Date
  deadline?: number
  sleep?: (ms: number) => Promise<void>
}

export interface DispatchSummary {
  outsideHours: boolean
  checked: number
  sent: number
  rejected: number
  /** Sem resposta clara da Meta: a equipe confere, nunca reenvia sozinho. */
  uncertain: number
  held: Partial<Record<HoldReason, number>>
}

/** Qual tentativa cabe agora; null = nenhuma (já saiu, espera os 7 dias ou está para verificar). */
export function nextAttempt(sends: Pick<Send, 'attempt' | 'status' | 'reserved_at'>[], now: Date): 1 | 2 | null {
  // Recusado pela Meta: tenta no dia seguinte (mesma trava de claim_return_reminder_send).
  const canRetry = (s: Pick<Send, 'reserved_at'>) => now.getTime() - new Date(s.reserved_at).getTime() > RETRY_MS
  const second = sends.find((s) => s.attempt === 2)
  if (second) return second.status === 'failed' && canRetry(second) ? 2 : null
  const first = sends.find((s) => s.attempt === 1)
  if (!first) return 1
  if (first.status === 'failed') return canRetry(first) ? 1 : null
  if (first.status === 'reserved') return null
  return now.getTime() - new Date(first.reserved_at).getTime() >= SECOND_ATTEMPT_DAYS * DAY_MS ? 2 : null
}

/** Consulta no MedScale depois do dia do registro (marcada ou já realizada), da mesma pessoa. */
async function hasMedscaleAppointment(supabase: SupabaseAdmin, r: Reminder): Promise<boolean> {
  const nextDay = addDaysToDate(saoPauloDay(new Date(r.created_at)), 1)
  const { data, error } = await supabase
    .from('appointments')
    .select('patient_name, patient_phone')
    .eq('account_id', r.account_id)
    .ilike('patient_phone', phoneLikePattern(r.phone_key))
    .gte('scheduled_at', `${nextDay}T00:00:00-03:00`)
    .in('status', ['agendado', 'confirmado', 'realizado', PENDING_EXTERNAL_STATUS])
  if (error) throw new Error('appointments')
  const wanted = normalizeName(firstName(r.patient_name))
  return (data ?? []).some((a) => {
    const name = normalizeName(firstName(a.patient_name))
    // "Paciente" = nome ainda desconhecido: na dúvida, conta como dele.
    return brazilianPhoneKey(a.patient_phone) === r.phone_key && (name === wanted || name === 'paciente')
  })
}

async function findConversations(supabase: SupabaseAdmin, r: Reminder) {
  const { data, error } = await supabase
    .from('conversations')
    .select('id, status, bot_paused, bot_paused_until, patient_phone')
    .eq('account_id', r.account_id)
    .ilike('patient_phone', phoneLikePattern(r.phone_key))
    .order('started_at', { ascending: false })
  if (error) throw new Error('conversations')
  return (data ?? []).filter((c) => brazilianPhoneKey(c.patient_phone) === r.phone_key)
}

async function repliedSince(supabase: SupabaseAdmin, conversationIds: string[], since: string): Promise<boolean> {
  if (conversationIds.length === 0) return false
  const { data, error } = await supabase
    .from('messages')
    .select('id')
    .in('conversation_id', conversationIds)
    .eq('role', 'user')
    .gt('sent_at', since)
    .limit(1)
  if (error) throw new Error('messages')
  return (data ?? []).length > 0
}

/** Uma rodada. Problema num retorno não para os outros. */
export async function dispatchReturnReminders(supabase: SupabaseAdmin, opts: DispatchOptions = {}): Promise<DispatchSummary> {
  const now = opts.now ?? new Date()
  const deadline = opts.deadline ?? Number.POSITIVE_INFINITY
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)))
  const summary: DispatchSummary = { outsideHours: false, checked: 0, sent: 0, rejected: 0, uncertain: 0, held: {} }

  // Vale aqui, não só no agendamento do cron: disparo manual à noite não envia.
  if (!isSendingTime(now)) return { ...summary, outsideHours: true }

  const today = saoPauloDay(now)
  // Os conferidos há mais tempo primeiro: retornos parados não travam a fila.
  const { data, error } = await supabase
    .from('return_reminders')
    .select('*, return_reminder_sends(*)')
    .eq('status', 'pending')
    .eq('consent', true)
    .lte('send_from', today)
    .gt('due_date', today)
    .order('last_checked_at', { ascending: true, nullsFirst: true })
    .limit(BATCH)
  if (error) throw new Error('Falha ao listar os retornos')
  const reminders = (data ?? []) as unknown as (Reminder & { return_reminder_sends: Send[] | null })[]
  if (reminders.length === 0) return summary

  const accountIds = [...new Set(reminders.map((r) => r.account_id))]
  const workspaceIds = [...new Set(reminders.map((r) => r.workspace_id))]
  const [accounts, bots, workspaces] = await Promise.all([
    supabase.from('accounts').select('id, name, modules, is_active').in('id', accountIds),
    supabase.from('bot_config').select('account_id, is_active, phone_number_id, meta_token').in('account_id', accountIds),
    supabase.from('workspaces').select('id, is_active, booking_open_until').in('id', workspaceIds),
  ])
  if (accounts.error || bots.error || workspaces.error) throw new Error('Falha ao carregar as clínicas dos retornos')
  const accountById = new Map((accounts.data ?? []).map((a) => [a.id, a]))
  const botByAccount = new Map((bots.data ?? []).map((b) => [b.account_id, b]))
  const workspaceById = new Map((workspaces.data ?? []).map((w) => [w.id, w]))

  // ProDoctor fora do ar ou no limite: não insiste nesta rodada.
  const prodoctorDown = new Set<string>()

  async function holdReason(r: Reminder, attempt: 1 | 2, firstSentAt: string | null): Promise<HoldReason | null> {
    const bot = botByAccount.get(r.account_id)
    if (!bot?.is_active || !bot.phone_number_id || !bot.meta_token) return 'channel_off'
    const openUntil = workspaceById.get(r.workspace_id)?.booking_open_until
    if (openUntil && openUntil < r.due_date) return 'agenda_closed'

    const conversations = await findConversations(supabase, r)
    if (attempt === 2 && firstSentAt && (await repliedSince(supabase, conversations.map((c) => c.id), firstSentAt))) return 'replied'
    if (conversations.some((c) => c.status === 'handoff' || isBotPaused(c, now))) return 'paused'
    if (await hasMedscaleAppointment(supabase, r)) return 'has_appointment'

    if (prodoctorDown.has(r.workspace_id)) return 'prodoctor_unavailable'
    const state = await getProdoctorUnitState(supabase, r.workspace_id)
    if (state.kind === 'off') return null
    if (state.kind === 'unavailable') return 'prodoctor_unavailable'
    if (r.prodoctor_paciente_codigo === null) return 'prodoctor_no_code'
    try {
      const from = addDaysToDate(saoPauloDay(new Date(r.created_at)), 1)
      const booked = await hasProdoctorAppointment(state.conn, r.prodoctor_paciente_codigo, from, addDaysToDate(today, 365))
      await sleep(PRODOCTOR_GAP_MS)
      if (booked) return 'has_appointment'
      const contact = await getProdoctorPatientContact(state.conn, r.prodoctor_paciente_codigo)
      await sleep(PRODOCTOR_GAP_MS)
      return contact.blocked ? 'patient_blocked' : null
    } catch (err) {
      if (!(err instanceof ProdoctorValidationError)) prodoctorDown.add(r.workspace_id)
      return 'prodoctor_unavailable'
    }
  }

  async function checked(r: Reminder, hold: HoldReason | null) {
    if (hold) summary.held[hold] = (summary.held[hold] ?? 0) + 1
    await supabase.from('return_reminders').update({ hold_reason: hold, last_checked_at: new Date().toISOString() }).eq('id', r.id)
  }

  for (const r of reminders) {
    if (Date.now() >= deadline) break
    const account = accountById.get(r.account_id)
    // Módulo desligado, account ou unidade inativa: não mexe.
    if (!account?.is_active || !account.modules?.includes('return_reminders') || !workspaceById.get(r.workspace_id)?.is_active) continue
    const sends = r.return_reminder_sends ?? []
    const attempt = nextAttempt(sends, now)
    if (attempt === null) {
      await supabase.from('return_reminders').update({ last_checked_at: new Date().toISOString() }).eq('id', r.id)
      continue
    }
    summary.checked++

    try {
      const firstSentAt = sends.find((s) => s.attempt === 1)?.sent_at ?? null
      const hold = await holdReason(r, attempt, firstSentAt)
      await checked(r, hold)
      if (hold) continue

      const bot = botByAccount.get(r.account_id)!
      const token = decryptToken(bot.meta_token!)
      // Reserva no banco ANTES do envio; null = outra rodada pegou, opt-out ou aviso recente.
      const { data: sendId, error: claimError } = await supabase.rpc('claim_return_reminder_send', {
        p_reminder_id: r.id,
        p_attempt: attempt,
      })
      if (claimError || !sendId) continue

      const params = returnTemplateParams(account.name, r.patient_name, r.due_date)
      const result = await sendReturnReminderTemplate({
        to: r.patient_phone, phoneNumberId: bot.phone_number_id!, token, reminderId: r.id, params,
      })
      if (result.kind === 'rejected') {
        summary.rejected++
        await supabase.from('return_reminder_sends').update({ status: 'failed', error_code: result.code }).eq('id', sendId)
        console.warn(`[returns] Meta recusou reminder=${r.id} code=${result.code ?? '-'}`)
        continue
      }
      if (result.kind === 'uncertain') {
        // Fica 'reserved' para sempre: aparece como "verificar" e nunca é reenviado.
        summary.uncertain++
        console.error(`[returns] envio sem resposta clara reminder=${r.id}`)
        continue
      }
      summary.sent++
      const sentAt = new Date().toISOString()
      const { error: sentError } = await supabase
        .from('return_reminder_sends')
        .update({ status: 'sent', whatsapp_id: result.messageId, sent_at: sentAt })
        .eq('id', sendId)
      if (sentError) console.error(`[returns] enviado mas não registrado reminder=${r.id}`)
      await recordInConversation(supabase, r, result.waId ?? r.patient_phone, renderReturnMessage(params))
    } catch {
      console.error(`[returns] falha no retorno reminder=${r.id}`)
      await checked(r, 'check_failed')
    }
  }
  return summary
}

/** O aviso entra na conversa, para a equipe e a Clara verem. Falha aqui não desfaz o envio. */
async function recordInConversation(supabase: SupabaseAdmin, r: Reminder, waId: string, content: string) {
  try {
    let conversationId = (await findConversations(supabase, r))[0]?.id
    if (!conversationId) {
      // O número como a Meta devolve: a resposta do paciente chega com ele.
      const { data } = await supabase
        .from('conversations')
        .insert({ account_id: r.account_id, workspace_id: r.workspace_id, patient_phone: waId })
        .select('id')
        .single()
      // Corrida com uma mensagem do paciente: a conversa já existe.
      conversationId = data?.id ?? (await findConversations(supabase, r))[0]?.id
    }
    // Sem whatsapp_id de propósito: 'assistant' com id é lido como resposta da
    // secretária pelo celular (hadEarlierPhoneEcho).
    const { error } = conversationId
      ? await supabase.from('messages').insert({ conversation_id: conversationId, role: 'assistant', content })
      : { error: true }
    if (error) console.error(`[returns] histórico não gravado reminder=${r.id}`)
  } catch {
    console.error(`[returns] histórico não gravado reminder=${r.id}`)
  }
}
