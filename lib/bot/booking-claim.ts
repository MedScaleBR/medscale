// Trava do "agendado" sem registro: detecta quando a Clara afirma que marcou uma
// consulta NOVA. A decisão de usar (ou não) o resultado fica em planEffects.

const MONTHS = ['janeiro', 'fevereiro', 'marco', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro']

function normalize(text: string): string {
  return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
}

// Pergunta ou outro paciente na frase toda: não afirma nada.
const NEVER_A_CLAIM = /\b(outro paciente|outra pessoa)\b|\?/
// Negação, condição ou oferta só vale ANTES do verbo/particípio ("ainda não está agendada");
// depois dele é outra oração ("agendada, não esqueça de levar...").
const BEFORE_CLAIM_CANCELS = /(?<![-\w])(nao|ainda|quando|se|depois que|posso|quer que|gostaria)\b|assim que|para deixar/

const FIRST_PERSON = /\b(agendei|marquei|reservei)\b/
const LEADING_PARTICIPLE = /^\W*(agendado|marcado|reservado|confirmado)\b/
const NOUN_PARTICIPLE = /\b(consulta|horario|agendamento)\b.{0,60}?\b(agendad|marcad|reservad|confirmad)[oa]\b/

/** Onde começa a palavra que afirma a marcação, ou -1. */
function claimIndex(sentence: string): number {
  const first = FIRST_PERSON.exec(sentence)
  if (first) return first.index
  if (LEADING_PARTICIPLE.test(sentence)) return 0
  const noun = NOUN_PARTICIPLE.exec(sentence)
  if (!noun) return -1
  return noun.index + noun[0].length - noun[2].length - 1
}

/** Dias citados na frase, como "dia-mês" (mês 1–12): "14 de janeiro", "14/01" ou "14/1". */
function citedDates(sentence: string): string[] {
  const dates: string[] = []
  for (const m of sentence.matchAll(/\b(\d{1,2})\s+de\s+([a-z]+)/g)) {
    const month = MONTHS.indexOf(m[2])
    if (month >= 0) dates.push(`${Number(m[1])}-${month + 1}`)
  }
  for (const m of sentence.matchAll(/\b(\d{1,2})\/(\d{1,2})\b/g)) dates.push(`${Number(m[1])}-${Number(m[2])}`)
  return dates
}

/** A frase diz que uma consulta nova foi marcada? Consulta já existente do paciente não conta. */
export function claimsNewBooking(text: string, upcoming: { label: string }[]): boolean {
  const upcomingDates = new Set(upcoming.flatMap((a) => citedDates(normalize(a.label))))
  // "Dr." e afins não encerram a frase.
  const sentences = normalize(text).replace(/\b(dr|dra|sr|sra|prof|profa)\./g, '$1').split(/(?<=[.!?])\s+|\n+/)

  return sentences.some((sentence) => {
    if (NEVER_A_CLAIM.test(sentence)) return false
    const at = claimIndex(sentence)
    if (at < 0 || BEFORE_CLAIM_CANCELS.test(sentence.slice(0, at))) return false
    if (upcoming.length === 0) return true
    // Com consulta futura, só uma data diferente das dela indica marcação nova.
    const dates = citedDates(sentence)
    return dates.length > 0 && !dates.some((d) => upcomingDates.has(d))
  })
}

export const UNREGISTERED_BOOKING_MESSAGE =
  'Ainda não registrei sua consulta no sistema. Posso confirmar o horário que combinamos?'
