/** Erro de uma rota da agenda, com o status e o code devolvidos (ex.: 'prodoctor_mismatch'). */
export class AgendaApiError extends Error {
  status: number
  code: string | null
  constructor(message: string, status: number, code: string | null = null) {
    super(message)
    this.name = 'AgendaApiError'
    this.status = status
    this.code = code
  }
}

/** Dia ('AAAA-MM-DD') de um instante no fuso de São Paulo, sem depender do fuso do navegador. */
export function saoPauloDay(instant: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(instant)
}
