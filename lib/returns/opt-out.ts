import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/types/database'
import { brazilianPhoneKey } from '@/lib/phone'
import { RETURN_BOOK_BUTTON, RETURN_BOOK_PAYLOAD, RETURN_OPT_OUT_PAYLOAD } from '@/lib/returns/template'

type SupabaseAdmin = SupabaseClient<Database>

export const OPT_OUT_REPLY =
  'Pronto, você não vai mais receber lembretes de retorno. Se quiser marcar uma consulta, é só me chamar por aqui.'

/** ILIKE pelos 8 dígitos finais, com ou sem máscara: 55DD88887777 → %8888%7777. */
export function phoneLikePattern(phoneKey: string): string {
  const last8 = phoneKey.slice(-8)
  return `%${last8.slice(0, 4)}%${last8.slice(4)}`
}

/** Vale para a account toda e encerra os retornos em aberto deste telefone. Lança se não gravar. */
export async function optOutOfReturns(
  supabase: SupabaseAdmin, accountId: string, phone: string, source: 'button' | 'clara' | 'team',
): Promise<void> {
  const phoneKey = brazilianPhoneKey(phone)
  const { error } = await supabase
    .from('return_reminder_opt_outs')
    .upsert({ account_id: accountId, phone_key: phoneKey, source }, { onConflict: 'account_id,phone_key' })
  if (error) throw new Error('Falha ao registrar o pedido para não receber lembretes')
  const { error: closeError } = await supabase
    .from('return_reminders')
    .update({ status: 'opted_out' })
    .eq('account_id', accountId)
    .eq('phone_key', phoneKey)
    .eq('status', 'pending')
  // O opt-out já bloqueia o envio (claim_return_reminder_send); aqui é só a lista.
  if (closeError) console.error(`[returns] retornos não encerrados após opt-out account=${accountId}`)
}

export type ReturnButton = { kind: 'book'; text: string } | { kind: 'opt_out' }

/** Botões do lembrete de retorno. null = não é um deles. */
export function parseReturnButton(message: {
  type?: string
  button?: { payload?: string; text?: string }
}): ReturnButton | null {
  const payload = message.type === 'button' ? message.button?.payload : undefined
  if (payload?.startsWith(RETURN_OPT_OUT_PAYLOAD)) return { kind: 'opt_out' }
  if (payload?.startsWith(RETURN_BOOK_PAYLOAD)) return { kind: 'book', text: message.button?.text ?? RETURN_BOOK_BUTTON }
  return null
}

const NOTICE_DAYS = 15

/**
 * Texto do último lembrete enviado a este telefone, para a Clara entender um
 * "sim" ou "quero". null se não houve ou em qualquer erro (o atendimento segue).
 */
export async function loadRecentReturnNotice(
  supabase: SupabaseAdmin, accountId: string, phone: string, now = new Date(),
): Promise<{ patientName: string; dueDate: string } | null> {
  try {
    const { data } = await supabase
      .from('return_reminders')
      .select('patient_name, due_date, return_reminder_sends!inner(status, reserved_at)')
      .eq('account_id', accountId)
      .eq('phone_key', brazilianPhoneKey(phone))
      .eq('status', 'pending')
      .neq('return_reminder_sends.status', 'failed')
      .gte('return_reminder_sends.reserved_at', new Date(now.getTime() - NOTICE_DAYS * 86_400_000).toISOString())
      .order('due_date', { ascending: true })
      .limit(1)
    const row = (data as unknown as { patient_name: string; due_date: string }[] | null)?.[0]
    return row ? { patientName: row.patient_name, dueDate: row.due_date } : null
  } catch {
    return null
  }
}
