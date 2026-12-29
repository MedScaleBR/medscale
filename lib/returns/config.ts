import { addDaysToDate, weekdayOfDate } from '@/lib/scheduling/recurrence'
import { brazilianPhoneKey } from '@/lib/phone'

// Regras puras do lembrete de retorno. Sem imports de servidor: a tela usa.

export const RETURN_PRESETS = [1, 3, 6, 12] as const
export const MIN_DAYS_AHEAD = 7
export const MAX_DAYS_AHEAD = 731

/** Até aqui o retorno é "curto" (1 mês): avisa com 10 dias em vez de 15. */
const SHORT_RETURN_DAYS = 45

export type HoldReason =
  | 'agenda_closed'
  | 'has_appointment'
  | 'replied'
  | 'paused'
  | 'prodoctor_unavailable'
  | 'prodoctor_no_code'
  | 'patient_blocked'
  | 'channel_off'
  | 'check_failed'

export const HOLD_LABEL: Record<HoldReason, string> = {
  agenda_closed: 'Esperando a agenda abrir para a data',
  has_appointment: 'Já tem consulta marcada ou já voltou',
  replied: 'Paciente respondeu',
  paused: 'Conversa pausada ou com a equipe',
  prodoctor_unavailable: 'Não deu para conferir no ProDoctor',
  prodoctor_no_code: 'Sem cadastro no ProDoctor para conferir',
  patient_blocked: 'Inativo ou não aceita mensagens no ProDoctor',
  channel_off: 'WhatsApp desconectado ou Clara desligada',
  check_failed: 'Não deu para conferir agora',
}

export function saoPauloDay(at: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(at)
}

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000)
}

/** Data real no formato AAAA-MM-DD (30/02 não passa). */
export function isRealDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const d = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value
}

/** Mesma data N meses depois; 31/01 + 1 mês = último dia de fevereiro. */
export function addMonths(date: string, months: number): string {
  const [y, m, d] = date.split('-').map(Number)
  const lastDay = new Date(Date.UTC(y, m - 1 + months + 1, 0)).getUTCDate()
  return new Date(Date.UTC(y, m - 1 + months, Math.min(d, lastDay))).toISOString().slice(0, 10)
}

/** Primeiro dia em que o aviso pode sair. */
export function sendFrom(today: string, dueDate: string): string {
  const ahead = daysBetween(today, dueDate)
  const lead = ahead <= SHORT_RETURN_DAYS ? Math.min(10, Math.floor(ahead / 2)) : 15
  return addDaysToDate(dueDate, -lead)
}

export function dueDateProblem(today: string, dueDate: unknown): string | null {
  if (!isRealDate(dueDate)) return 'Informe uma data válida.'
  const ahead = daysBetween(today, dueDate)
  if (ahead < MIN_DAYS_AHEAD) return `O retorno precisa ser daqui a pelo menos ${MIN_DAYS_AHEAD} dias.`
  if (ahead > MAX_DAYS_AHEAD) return 'O retorno pode ser no máximo daqui a 2 anos.'
  return null
}

/** Dias úteis, das 10h às 16h, em São Paulo. */
export function isSendingTime(at: Date): boolean {
  const weekday = weekdayOfDate(saoPauloDay(at))
  const hour = Number(
    new Intl.DateTimeFormat('en-US', { timeZone: 'America/Sao_Paulo', hour: '2-digit', hourCycle: 'h23' }).format(at)
  )
  return weekday >= 1 && weekday <= 5 && hour >= 10 && hour < 16
}

export function normalizeName(name: string): string {
  return name.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim()
}

export function patientKey(phone: string, name: string): string {
  return `${brazilianPhoneKey(phone)}|${normalizeName(name)}`
}

export function firstName(name: string): string {
  const first = name.trim().split(/\s+/)[0] ?? ''
  // Cadastros do ProDoctor costumam vir em maiúsculas.
  return first === first.toUpperCase() ? first.charAt(0) + first.slice(1).toLowerCase() : first
}

/** "abril de 2027" */
export function dueMonthLabel(dueDate: string): string {
  return new Date(`${dueDate}T12:00:00Z`).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric', timeZone: 'UTC' })
}

export interface ReturnSendView {
  attempt: number
  status: 'reserved' | 'sent' | 'failed' | 'undelivered'
  sent_at: string | null
}

export interface ReturnView {
  id: string
  patient_name: string
  patient_phone: string
  due_date: string
  send_from: string
  consent: boolean
  status: 'pending' | 'closed' | 'cancelled' | 'opted_out'
  hold_reason: string | null
  sends: ReturnSendView[]
}

export type ReturnTone = 'neutral' | 'info' | 'ok' | 'attention'

/** O que a equipe lê na lista. `attention` = alguém precisa agir. */
export function describeReturn(r: ReturnView, today: string): { label: string; tone: ReturnTone } {
  if (r.status === 'opted_out') return { label: 'Pediu para não receber', tone: 'neutral' }
  if (r.status !== 'pending') return { label: 'Encerrado', tone: 'neutral' }
  if (r.hold_reason === 'has_appointment' || r.hold_reason === 'replied') return { label: HOLD_LABEL[r.hold_reason], tone: 'ok' }

  const last = [...r.sends].sort((a, b) => b.attempt - a.attempt)[0]
  if (last?.status === 'reserved') return { label: 'Verificar: não sabemos se o aviso saiu', tone: 'attention' }
  if (r.due_date <= today) return { label: 'Data chegou: ligar para o paciente', tone: 'attention' }
  if (!r.consent) return { label: 'Sem aceite: contato pela equipe', tone: 'neutral' }
  if (last?.status === 'undelivered') return { label: 'WhatsApp não entregou o aviso', tone: 'attention' }
  if (last?.status === 'failed') return { label: 'Meta recusou o envio; nova tentativa amanhã', tone: 'attention' }
  if (last?.status === 'sent') return { label: last.attempt === 1 ? '1º aviso enviado' : '2º aviso enviado', tone: 'info' }
  if (r.hold_reason && r.hold_reason in HOLD_LABEL) return { label: HOLD_LABEL[r.hold_reason as HoldReason], tone: 'attention' }
  return { label: `Aviso a partir de ${r.send_from.split('-').reverse().slice(0, 2).join('/')}`, tone: 'neutral' }
}
