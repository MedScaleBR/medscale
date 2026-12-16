// Sinais de que a transcrição não reflete a consulta inteira. Nenhum deles
// impede o prontuário: viram nova tentativa (process/route.ts) ou alerta para
// o médico revisar (generate-soap.ts).

// Em 17/11/2026 uma consulta de 14 min voltou com o mesmo bloco de frases
// repetido do meio até quase o fim: o modelo entrou em loop e o que foi dito
// ali se perdeu. Ninguém fala 20 palavras idênticas três vezes numa consulta
// (nas transcrições reais medidas, o normal é nenhuma repetição desse tamanho).
const LOOP_WINDOW_WORDS = 20
const LOOP_MIN_REPEATS = 3

// Fala normal de consulta fica acima de 80 palavras por minuto, e consulta com
// exame físico demorado, perto de 60-70. Abaixo disso, o mais provável é
// microfone mudo em parte da gravação — o gpt-transcribe não escreve nada
// quando há silêncio, então a falta de texto é o único sinal.
const LOW_DENSITY_WORDS_PER_MINUTE = 40
const LOW_DENSITY_MIN_SECONDS = 3 * 60

function words(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
}

export function hasTranscriptLoop(text: string): boolean {
  const all = words(text)
  const seen = new Map<string, number>()
  for (let i = 0; i + LOOP_WINDOW_WORDS <= all.length; i++) {
    const key = all.slice(i, i + LOOP_WINDOW_WORDS).join(' ')
    const count = (seen.get(key) ?? 0) + 1
    if (count >= LOOP_MIN_REPEATS) return true
    seen.set(key, count)
  }
  return false
}

export function hasLowSpeechDensity(text: string, durationSeconds: number | null | undefined): boolean {
  if (!durationSeconds || durationSeconds < LOW_DENSITY_MIN_SECONDS) return false
  return words(text).length / (durationSeconds / 60) < LOW_DENSITY_WORDS_PER_MINUTE
}
