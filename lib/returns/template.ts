import { dueMonthLabel, firstName } from '@/lib/returns/config'

// Texto único do aviso: vai para a Meta (lib/meta/whatsapp-templates.ts), para o
// envio e para o histórico da conversa. Nunca cita diagnóstico, exame ou motivo.
export const RETURN_TEMPLATE_BODY =
  'Olá! Aqui é da equipe de {{1}}. O retorno de {{2}} está previsto para {{3}}. Quer que a gente veja um horário?'
export const RETURN_BOOK_BUTTON = 'Quero agendar'
export const RETURN_OPT_OUT_BUTTON = 'Não quero lembretes'
export const RETURN_BOOK_PAYLOAD = 'return_book:'
export const RETURN_OPT_OUT_PAYLOAD = 'return_optout:'

/** {{1}} clínica, {{2}} primeiro nome, {{3}} mês e ano. */
export function returnTemplateParams(accountName: string, patientName: string, dueDate: string): string[] {
  return [accountName, firstName(patientName), dueMonthLabel(dueDate)]
}

export function renderReturnMessage(params: string[]): string {
  return RETURN_TEMPLATE_BODY.replace(/\{\{(\d)\}\}/g, (_, n: string) => params[Number(n) - 1] ?? '')
}
