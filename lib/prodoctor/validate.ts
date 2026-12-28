// Validação dos corpos das rotas de configuração do ProDoctor. Módulo puro.

const MAX_TEXT = 200
// Chave curta demais: os 4 últimos exibidos no card revelariam boa parte dela.
const MIN_API_KEY = 12
const MAX_MAP_ITEMS = 1000

export interface ConnectionBody {
  apiKey?: string
  apiPassword?: string
  localCodigo?: number | null
  localNome?: string | null
  usuarioCodigo?: number | null
  usuarioNome?: string | null
  particularConvenioCodigo?: number | null
  particularConvenioNome?: string | null
  enabled?: boolean
  /** Mostrar na /agenda as consultas marcadas no ProDoctor. */
  agendaSyncEnabled?: boolean
  /** A Clara pergunta se a consulta é presencial ou teleconsulta. */
  teleconsultaEnabled?: boolean
}

export interface InsurerMapItem {
  insurerId: string
  convenioCodigo: number | null
  convenioNome: string | null
}

type Parsed<T> = { ok: true; value: T } | { ok: false; error: string }

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

function codigoOk(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= 2147483647
}

export function parseConnectionBody(body: unknown): Parsed<ConnectionBody> {
  if (!isObject(body)) return { ok: false, error: 'Corpo inválido.' }
  const value: ConnectionBody = {}

  for (const [key, label] of [['apiKey', 'Chave'], ['apiPassword', 'Senha']] as const) {
    const raw = body[key]
    if (raw === undefined || raw === null) continue
    if (typeof raw !== 'string') return { ok: false, error: `${label} inválida.` }
    if (raw.length > MAX_TEXT) return { ok: false, error: `${label} muito longa (máximo ${MAX_TEXT} caracteres).` }
    value[key] = raw.trim()
  }
  if (value.apiKey && value.apiKey.length < MIN_API_KEY) return { ok: false, error: 'Chave da API inválida.' }

  for (const key of ['localCodigo', 'usuarioCodigo', 'particularConvenioCodigo'] as const) {
    const raw = body[key]
    if (raw === undefined) continue
    if (raw !== null && !codigoOk(raw)) return { ok: false, error: 'Código inválido.' }
    value[key] = raw as number | null
  }

  for (const key of ['localNome', 'usuarioNome', 'particularConvenioNome'] as const) {
    const raw = body[key]
    if (raw === undefined) continue
    if (raw !== null && typeof raw !== 'string') return { ok: false, error: 'Nome inválido.' }
    if (typeof raw === 'string' && raw.length > MAX_TEXT) {
      return { ok: false, error: `Nome muito longo (máximo ${MAX_TEXT} caracteres).` }
    }
    value[key] = typeof raw === 'string' ? raw.trim() || null : null
  }

  if (body.enabled !== undefined) {
    if (typeof body.enabled !== 'boolean') return { ok: false, error: 'Valor inválido para ativar.' }
    value.enabled = body.enabled
  }
  if (body.agendaSyncEnabled !== undefined) {
    if (typeof body.agendaSyncEnabled !== 'boolean') return { ok: false, error: 'Valor inválido para a agenda do ProDoctor.' }
    value.agendaSyncEnabled = body.agendaSyncEnabled
  }
  if (body.teleconsultaEnabled !== undefined) {
    if (typeof body.teleconsultaEnabled !== 'boolean') return { ok: false, error: 'Valor inválido para a teleconsulta.' }
    value.teleconsultaEnabled = body.teleconsultaEnabled
  }

  return { ok: true, value }
}

export function parseInsurerMapBody(body: unknown): Parsed<InsurerMapItem[]> {
  if (!isObject(body) || !Array.isArray(body.items)) return { ok: false, error: 'Corpo inválido.' }
  if (body.items.length > MAX_MAP_ITEMS) return { ok: false, error: 'Itens demais.' }
  const seen = new Set<string>()
  const items: InsurerMapItem[] = []
  for (const raw of body.items) {
    if (!isObject(raw) || typeof raw.insurerId !== 'string' || !raw.insurerId) {
      return { ok: false, error: 'Convênio inválido.' }
    }
    if (seen.has(raw.insurerId)) return { ok: false, error: 'Convênio repetido.' }
    seen.add(raw.insurerId)
    const codigo = raw.convenioCodigo ?? null
    if (codigo !== null && !codigoOk(codigo)) return { ok: false, error: 'Código inválido.' }
    const nome = raw.convenioNome ?? null
    if (nome !== null && (typeof nome !== 'string' || nome.length > MAX_TEXT)) {
      return { ok: false, error: 'Nome inválido.' }
    }
    items.push({
      insurerId: raw.insurerId,
      convenioCodigo: codigo,
      convenioNome: codigo === null ? null : (nome as string | null)?.trim() || null,
    })
  }
  return { ok: true, value: items }
}
