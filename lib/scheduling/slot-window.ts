import { format } from 'date-fns'
import { TZDate } from '@date-fns/tz'
import { addDaysToDate } from '@/lib/scheduling/recurrence'

const TZ = 'America/Sao_Paulo'

/** Até quantos dias à frente a Clara procura horários (BOT_SLOTS_LOOKAHEAD_DAYS, padrão 35). */
export function botSlotsLookaheadDays(): number {
  const n = Number(process.env.BOT_SLOTS_LOOKAHEAD_DAYS ?? 35)
  return Number.isInteger(n) && n > 0 && n <= 120 ? n : 35
}

/** Último dia da janela de horários da Clara: hoje (SP) + lookahead, 'AAAA-MM-DD'. */
export function slotsWindowEnd(now: Date): string {
  return addDaysToDate(format(new TZDate(now, TZ), 'yyyy-MM-dd'), botSlotsLookaheadDays())
}
