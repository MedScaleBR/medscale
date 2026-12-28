import type { AppointmentModality } from '@/types/database'

// Mensagens da escolha entre presencial e teleconsulta (unidade ProDoctor com a
// opção ligada). Puro.

export const MODALITY_REQUIRED_MESSAGE =
  'Só preciso confirmar: a consulta vai ser presencial ou por teleconsulta (a distância)?'

/** Vai no lugar do endereço no lembrete da véspera. */
export const TELECONSULTA_REMINDER_PLACE = 'Teleconsulta (o link chega por e-mail)'

function whenText(startIso: string): string {
  const start = new Date(startIso)
  const timeZone = 'America/Sao_Paulo'
  const day = start.toLocaleDateString('pt-BR', { timeZone, weekday: 'long', day: 'numeric', month: 'long' })
  const time = start.toLocaleTimeString('pt-BR', { timeZone, hour: '2-digit', minute: '2-digit' })
  return `${day}, às ${time}`
}

/** Fixa, para o endereço da unidade nunca ir junto. */
export function teleconsultaConfirmedMessage(startIso: string): string {
  return `Prontinho, sua teleconsulta está marcada para ${whenText(startIso)}. O atendimento é a distância e o link chega no seu e-mail. Também te mando um lembrete por aqui.`
}

/** O horário foi marcado, mas o ProDoctor não confirmou que é teleconsulta. */
export function teleconsultaUnconfirmedMessage(startIso: string): string {
  return `Seu horário está reservado para ${whenText(startIso)}. A equipe vai confirmar com você por aqui os detalhes da teleconsulta.`
}

/** Texto da confirmação com a modalidade garantida. */
export function confirmationWithModality(text: string, modality: AppointmentModality, startIso: string): string {
  if (modality === 'teleconsulta') return teleconsultaConfirmedMessage(startIso)
  if (/presencial/i.test(text)) return text
  return text ? `${text}\n\nA consulta é presencial.` : 'A consulta é presencial.'
}

/** O e-mail aparece numa mensagem do paciente desta conversa. */
export function saidEmail(email: string, history: readonly { role: string; content: string }[]): boolean {
  return history.some(
    (m) =>
      m.role === 'user' &&
      (m.content.toLowerCase().match(/[^\s<>,;:()"']+@[^\s<>,;:()"']+/g) ?? []).some((e) => e.replace(/[.!?]+$/, '') === email.toLowerCase()),
  )
}
