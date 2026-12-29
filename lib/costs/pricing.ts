// Tabela de preços dos provedores e conversão para reais. Este arquivo é a
// ÚNICA fonte de verdade do cálculo — quando um provedor mexe no preço, muda
// aqui e nada mais precisa ser tocado.
//
// Eventos já gravados guardam o custo em reais congelado (cost_events.cost_brl),
// então mudar um preço aqui nunca reescreve o passado: vale só dos próximos
// eventos em diante, que é o comportamento certo para custo já incorrido.

/** Cotação USD -> BRL. Sobrescrevível por env sem deploy quando o câmbio anda. */
export const USD_BRL = Number(process.env.COST_USD_BRL ?? '5.40')

interface ModelPrice {
  /** USD por 1M tokens de entrada. */
  inputPerMTok: number
  /** USD por 1M tokens de saída. */
  outputPerMTok: number
  /** USD por 1M tokens lidos do cache. Ausente = 10% da entrada (padrão da Anthropic). */
  cacheReadPerMTok?: number
}

/** Entrada que passou pelo cache de prompt, separada por tipo de cobrança. */
export interface ClaudeCacheTokens {
  readTokens?: number
  write5mTokens?: number
  write1hTokens?: number
}

// Gravar no cache custa mais que a entrada normal; o de 1 h custa o dobro.
const CACHE_WRITE_5M_MULTIPLIER = 1.25
const CACHE_WRITE_1H_MULTIPLIER = 2

// Preços da API da Anthropic, em USD por 1M tokens. `claude-opus-5` é o modelo
// do interpretador financeiro (lib/finance/interpret.ts); `claude-sonnet-5-5`
// é o da Clara (lib/llm/agent-reply.ts), das respostas do financeiro e do SOAP;
// `claude-sonnet-4-5` (aposentado em 2026-11-30) fica só para custos históricos.
const CLAUDE_PRICES: Record<string, ModelPrice> = {
  'claude-sonnet-4-5': { inputPerMTok: 3, outputPerMTok: 15 },
  'claude-sonnet-5-5': { inputPerMTok: 2, outputPerMTok: 10, cacheReadPerMTok: 0.1 },
  'claude-opus-5': { inputPerMTok: 5, outputPerMTok: 25 },
}

// Modelo fora da tabela não pode zerar o custo — um preço errado é visível no
// painel e vira bug reportado; um zero silencioso esconde gasto real. Usa o
// mais caro conhecido para errar para cima, e quem chama loga o desconhecido.
const FALLBACK_PRICE: ModelPrice = { inputPerMTok: 5, outputPerMTok: 25 }

/** true quando o modelo não está na tabela e o custo saiu do fallback. */
export function isKnownClaudeModel(model: string): boolean {
  return model in CLAUDE_PRICES
}

/**
 * Custo em USD de uma chamada ao Claude, a partir do usage da resposta.
 * `inputTokens` é só a entrada sem cache; o que passou pelo cache vem em `cache`.
 */
export function claudeCostUsd(
  model: string,
  inputTokens: number,
  outputTokens: number,
  cache: ClaudeCacheTokens = {}
): number {
  const price = CLAUDE_PRICES[model] ?? FALLBACK_PRICE
  const readPrice = price.cacheReadPerMTok ?? price.inputPerMTok * 0.1
  return (
    (inputTokens / 1_000_000) * price.inputPerMTok +
    (outputTokens / 1_000_000) * price.outputPerMTok +
    ((cache.readTokens ?? 0) / 1_000_000) * readPrice +
    ((cache.write5mTokens ?? 0) / 1_000_000) * price.inputPerMTok * CACHE_WRITE_5M_MULTIPLIER +
    ((cache.write1hTokens ?? 0) / 1_000_000) * price.inputPerMTok * CACHE_WRITE_1H_MULTIPLIER
  )
}

// Transcrição (OpenAI), em USD por minuto de áudio: gpt-transcribe na gravação
// de consulta, whisper-1 no áudio do paciente no WhatsApp. Modelo desconhecido cai no preço do whisper-1.
const TRANSCRIPTION_USD_PER_MINUTE: Record<string, number> = {
  'whisper-1': 0.006,
  'gpt-transcribe': 0.0045,
}

/** Custo em USD de uma transcrição, pela duração do áudio. */
export function whisperCostUsd(durationSeconds: number, model = 'whisper-1'): number {
  if (!isFinite(durationSeconds) || durationSeconds <= 0) return 0
  const perMinute = TRANSCRIPTION_USD_PER_MINUTE[model] ?? TRANSCRIPTION_USD_PER_MINUTE['whisper-1']
  return (durationSeconds / 60) * perMinute
}

// Janela de 24h do WhatsApp aberta pelo paciente (conversa de serviço da Meta).
// Já é cobrada em reais, então não passa por câmbio. A Meta varia a tarifa por
// categoria e volume; este é o meio da faixa praticada hoje (R$0,30–0,80).
const WHATSAPP_CONVERSATION_BRL = Number(process.env.COST_WHATSAPP_CONVERSATION_BRL ?? '0.55')

/** Custo em BRL de uma janela de 24h que a MedScale paga à Meta. */
export function whatsappConversationCostBrl(): number {
  return WHATSAPP_CONVERSATION_BRL
}

/** Converte USD em BRL na cotação corrente, arredondado ao centavo de milésimo. */
export function toBrl(usd: number): number {
  return Math.round(usd * USD_BRL * 10_000) / 10_000
}
