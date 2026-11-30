// Janela de atendimento da Meta: pela API, texto livre só chega ao paciente
// até 24h depois da última mensagem dele. Fora dela a Meta aceita o envio
// (200) e descarta depois, em silêncio — a mensagem "sai" do painel e nunca
// aparece no WhatsApp. O app do WhatsApp Business no celular não tem esse
// limite, e o que a equipe manda por lá é importado no painel (coexistência).

export const SERVICE_WINDOW_MS = 24 * 60 * 60 * 1000

export const OUTSIDE_WINDOW_MESSAGE =
  'Já passaram mais de 24h desde a última mensagem do paciente, e o WhatsApp não deixa o sistema mandar mensagem nesse caso. ' +
  'Responda pelo app do WhatsApp no celular: a mensagem aparece aqui no painel automaticamente.'

/** Última mensagem do paciente (role 'user'), ou null se ele nunca escreveu. */
export function lastPatientMessageAt(messages: { role: string; sent_at: string }[]): string | null {
  let last: string | null = null
  for (const m of messages) {
    if (m.role === 'user' && (!last || new Date(m.sent_at) > new Date(last))) last = m.sent_at
  }
  return last
}

/** true quando o painel ainda consegue mandar texto livre para o paciente. */
export function isInsideServiceWindow(lastPatientAt: string | null | undefined, now: Date = new Date()): boolean {
  if (!lastPatientAt) return false
  const at = new Date(lastPatientAt).getTime()
  if (Number.isNaN(at)) return false
  return now.getTime() - at < SERVICE_WINDOW_MS
}
