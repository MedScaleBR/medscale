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

const FIRST_PERSON = /\b(agendei|marquei|reservei|remarquei)\b/
const LEADING_PARTICIPLE = /^\W*(agendado|marcado|reservado|confirmado)\b/
const NOUN_PARTICIPLE = /\b(consulta|horario|agendamento)\b.{0,60}?\b(agendad|marcad|remarcad|reservad|confirmad)[oa]\b/
const VERB_PARTICIPLE = /\b(esta|fica|ficou|deixei)\s+(?:\w+\s+)?(?:agendad|marcad|remarcad|reservad)[oa]\b/
const DONE_BOOKING = /\bagendamento\b.{0,30}?\b(?:feito|realizado)\b/

// Referência concreta a um horário: hora, data, dia da semana, "amanhã"/"hoje".
// "24h de antecedência" e "24h antes" são prazos de política, não horário.
const POLICY_HOURS = /\b\d{1,2}\s*h\s+(?:de\s+antecedencia|antes)\b/g
const SLOT_REF = /\b\d{1,2}h(?:\d{2})?\b|\b\d{1,2}:\d{2}\b|\b\d{1,2}\s+de\s+(?:janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro)\b|\b\d{1,2}\/\d{1,2}\b|\b(?:segunda|terca|quarta|quinta|sexta|sabado|domingo)\b|\b(?:amanha|hoje)\b/

function hasSlotRef(text: string): boolean {
  return SLOT_REF.test(text.replace(POLICY_HOURS, ' '))
}

/** Onde começa a palavra que afirma a marcação, ou -1. As formas de substantivo/particípio
 *  (que também aparecem em frases genéricas) só valem com referência concreta a horário
 *  na própria frase ou na seguinte. */
function claimIndex(sentence: string, next: string): number {
  const found: number[] = []
  const first = FIRST_PERSON.exec(sentence)
  if (first) found.push(first.index)
  if (LEADING_PARTICIPLE.test(sentence)) found.push(0)
  if (hasSlotRef(sentence) || hasSlotRef(next)) {
    const verb = VERB_PARTICIPLE.exec(sentence)
    if (verb) found.push(verb.index)
    const noun = NOUN_PARTICIPLE.exec(sentence)
    if (noun) found.push(noun.index + noun[0].length - noun[2].length - 1)
    const done = DONE_BOOKING.exec(sentence)
    if (done) found.push(done.index + done[0].search(/\b(?:feito|realizado)$/))
  }
  return found.length > 0 ? Math.min(...found) : -1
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

  return sentences.some((sentence, i) => {
    if (NEVER_A_CLAIM.test(sentence)) return false
    // Frase seguinte que é oferta/pergunta não confirma nada: o horário dela não vale.
    const next = sentences[i + 1] ?? ''
    const at = claimIndex(sentence, NEVER_A_CLAIM.test(next) ? '' : next)
    if (at < 0 || BEFORE_CLAIM_CANCELS.test(sentence.slice(0, at))) return false
    if (upcoming.length === 0) return true
    // Com consulta futura, só uma data diferente das dela indica marcação nova.
    const dates = citedDates(sentence)
    return dates.length > 0 && !dates.some((d) => upcomingDates.has(d))
  })
}

export const UNREGISTERED_BOOKING_MESSAGE =
  'Ainda não registrei sua consulta no sistema. Posso confirmar o horário que combinamos?'
