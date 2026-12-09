// Cliente HTTP da Open API do ProDoctor. Módulo puro: sem Supabase, sem Sentry.
// A chave e a senha só vão nos cabeçalhos; nunca entram em mensagens de erro ou logs.

export const PRODOCTOR_BASE_URL = 'https://open-api.prodoctor.net'
const TIMEOUT_MS = 8000

export interface ProdoctorCredentials {
  apiKey: string
  apiPassword: string
}

export interface ProdoctorAlert {
  titulo: string
  mensagem: string
  tipo: number
}

export class ProdoctorError extends Error {
  status: number | null
  constructor(message: string, status: number | null = null) {
    super(message)
    this.name = new.target.name
    this.status = status
  }
}

// 401/403
export class ProdoctorAuthError extends ProdoctorError {}
// 429
export class ProdoctorRateLimitError extends ProdoctorError {}
// 5xx, timeout, rede, JSON inválido
export class ProdoctorUnavailableError extends ProdoctorError {}
// 400 ou 200 com message.system/model/suprimirAlerta
export class ProdoctorValidationError extends ProdoctorError {
  alerts: ProdoctorAlert[]
  constructor(message: string, status: number | null = null, alerts: ProdoctorAlert[] = []) {
    super(message, status)
    this.alerts = alerts
  }
}

interface Envelope {
  payload?: unknown
  message?: {
    model?: { model?: string; field?: string; errors?: string[] }[] | null
    system?: { title?: string; message?: string; messageType?: number } | null
    suprimirAlerta?: ProdoctorAlert[] | null
  } | null
}

// Junta as mensagens de erro do envelope; devolve null se não houver falha.
// Um system preenchido (título ou mensagem) ou qualquer item em model já é falha,
// mesmo com texto vazio: nesse caso cai no título, no nome do campo ou numa frase genérica.
function envelopeErrorText(env: Envelope): string | null {
  const partes: string[] = []
  const sys = env.message?.system
  const models = env.message?.model ?? []
  if (sys && (sys.message || sys.title)) partes.push(sys.message || sys.title || '')
  for (const m of models) {
    const erros = (m.errors ?? []).filter(Boolean)
    if (erros.length) partes.push(...erros)
    else partes.push(m.field ? `Campo inválido: ${m.field}` : '')
  }
  if (!partes.length && models.length === 0) return null
  const texto = partes.filter(Boolean).join('; ')
  return texto || 'O ProDoctor recusou a operação.'
}

export async function prodoctorRequest<T>(
  creds: ProdoctorCredentials,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  body?: unknown
): Promise<T> {
  const base = (process.env.PRODOCTOR_BASE_URL || PRODOCTOR_BASE_URL).replace(/\/+$/, '')
  let res: Response
  try {
    res = await fetch(`${base}${path}`, {
      method,
      headers: {
        'X-APIKEY': creds.apiKey,
        'X-APIPASSWORD': creds.apiPassword,
        'X-APITIMEZONE': '-03:00',
        'X-APITIMEZONENAME': 'America/Sao_Paulo',
        'Content-Type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  } catch {
    // Mensagem fixa: o erro original da rede/timeout não é repassado.
    throw new ProdoctorUnavailableError('ProDoctor sem resposta (rede ou tempo esgotado)')
  }

  if (res.status === 401 || res.status === 403) {
    throw new ProdoctorAuthError('ProDoctor recusou as credenciais', res.status)
  }
  if (res.status === 429) {
    throw new ProdoctorRateLimitError('Limite de requisições do ProDoctor atingido', 429)
  }
  if (res.status >= 500) {
    throw new ProdoctorUnavailableError(`ProDoctor indisponível (HTTP ${res.status})`, res.status)
  }

  let env: Envelope | null = null
  try {
    env = (await res.json()) as Envelope
  } catch {
    if (res.status === 400) throw new ProdoctorValidationError('ProDoctor recusou a requisição', 400)
    throw new ProdoctorUnavailableError('Resposta inválida do ProDoctor', res.status)
  }

  const alerts = env?.message?.suprimirAlerta ?? []
  if (alerts.length > 0) {
    const texto = alerts.map(a => a.mensagem || a.titulo).filter(Boolean).join('; ')
    throw new ProdoctorValidationError(texto || 'ProDoctor devolveu alertas', res.status, alerts)
  }
  const erro = env ? envelopeErrorText(env) : null
  if (erro) throw new ProdoctorValidationError(erro, res.status)
  if (res.status >= 400) {
    throw new ProdoctorValidationError(`ProDoctor recusou a requisição (HTTP ${res.status})`, res.status)
  }
  return (env?.payload ?? null) as T
}

// 'AAAA-MM-DD' -> 'DD/MM/AAAA'
export function toProdoctorDate(isoDate: string): string {
  const [y, m, d] = isoDate.slice(0, 10).split('-')
  return `${d}/${m}/${y}`
}

// 'DD/MM/AAAA' (ou ISO com hora) -> 'AAAA-MM-DD'
export function fromProdoctorDate(br: string): string {
  if (/^\d{4}-\d{2}-\d{2}/.test(br)) return br.slice(0, 10)
  const [d, m, y] = br.slice(0, 10).split('/')
  return `${y}-${m}-${d}`
}

// Texto curto em pt-BR para last_error e telas.
export function prodoctorErrorText(err: unknown): string {
  if (err instanceof ProdoctorAuthError) return 'Chave ou senha do ProDoctor recusadas (ou contrato inativo).'
  if (err instanceof ProdoctorRateLimitError) return 'Limite de requisições do ProDoctor atingido.'
  if (err instanceof ProdoctorUnavailableError) return 'ProDoctor fora do ar ou sem resposta.'
  if (err instanceof ProdoctorValidationError) return err.message
  return 'Erro inesperado ao falar com o ProDoctor.'
}
