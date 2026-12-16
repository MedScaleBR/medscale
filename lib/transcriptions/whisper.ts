import OpenAI from 'openai'

// Modelo da gravação de consulta. O gpt-4o-mini-transcribe, usado antes, parava
// em 2048 tokens de saída e entrava em loop em consulta longa; o gpt-transcribe
// foi até o fim nos 30 min do teto de gravação, na metade do tempo do whisper-1.
export const CONSULTATION_MODEL = 'gpt-transcribe'

// A OpenAI identifica o formato pela extensão: gravação do iPhone (mp4) mandada
// como .webm volta 400. Mesmas extensões de app/api/transcriptions/upload-url.
function fileNameFor(contentType: string): string {
  if (contentType.includes('ogg')) return 'recording.ogg'
  if (contentType.includes('mp4')) return 'recording.mp4'
  if (contentType.includes('wav')) return 'recording.wav'
  return 'recording.webm'
}

// Transcreve o áudio da consulta a partir de uma signed URL do Supabase
// Storage (curta duração — ver app/api/transcriptions/process/route.ts).
// Client instanciado dentro da função (não no module scope): o SDK da OpenAI
// valida a apiKey na construção e lança erro se estiver vazia — no module
// scope isso quebra a coleta de dados de rota do `next build` quando
// OPENAI_API_KEY ainda não foi configurada localmente.
// `splitOnPauses` manda a OpenAI cortar o áudio nas pausas e transcrever cada
// trecho sozinho: um loop num trecho não contamina o resto.
// `keywords`: vocabulário médico (lib/transcriptions/keywords).
export async function transcribeAudio(
  audioUrl: string,
  options: { splitOnPauses?: boolean; keywords?: string[] } = {}
): Promise<string> {
  const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY })
  const response = await fetch(audioUrl)
  if (!response.ok) throw new Error(`Failed to fetch audio: ${response.status}`)

  const arrayBuffer = await response.arrayBuffer()
  const contentType = response.headers.get('content-type') ?? 'audio/webm'

  const create = (keywords: string[]) =>
    openai.audio.transcriptions.create({
      file: new File([arrayBuffer], fileNameFor(contentType), { type: contentType }),
      model: CONSULTATION_MODEL,
      languages: [process.env.WHISPER_LANGUAGE ?? 'pt'],
      ...(options.splitOnPauses ? { chunking_strategy: 'auto' as const } : {}),
      ...(keywords.length ? { keywords } : {}),
    })

  const keywords = options.keywords ?? []
  try {
    return (await create(keywords)).text
  } catch (err) {
    // A OpenAI recusa o pedido inteiro por um termo que ela não aceita. O
    // vocabulário só ajuda: sem ele a consulta ainda sai transcrita.
    if (!keywords.length || (err as { status?: number }).status !== 400) throw err
    console.error('[whisper] OpenAI recusou o vocabulário, transcrevendo sem ele:', String(err))
    return (await create([])).text
  }
}

/**
 * Transcreve um áudio já baixado (ex.: áudio do paciente no WhatsApp) e
 * devolve também a duração que o Whisper mediu — usada para cobrar e para
 * conferir o limite quando o arquivo não informa a duração.
 */
export async function transcribeAudioBytes(
  bytes: ArrayBuffer,
  mime: string,
  filename: string
): Promise<{ text: string; durationSeconds: number }> {
  const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY })
  const file = new File([new Blob([bytes], { type: mime })], filename, { type: mime })
  const result = (await openai.audio.transcriptions.create({
    file,
    model: 'whisper-1',
    language: process.env.WHISPER_LANGUAGE ?? 'pt',
    response_format: 'verbose_json',
  })) as unknown as { text?: string; duration?: number }
  return { text: (result.text ?? '').trim(), durationSeconds: Number(result.duration) || 0 }
}
