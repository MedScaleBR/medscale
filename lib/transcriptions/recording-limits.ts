// Teto de duração da gravação de consulta feita no navegador
// (components/transcriptions/RecordingButton.tsx). 90 min cobre consultas
// longas e ainda evita gravações esquecidas rodando indefinidamente.
export const MAX_RECORDING_SECONDS = 90 * 60

// A gravação é fatiada em arquivos de até 20 min, cada um enviado ao Storage
// assim que fecha e transcrito separadamente. Um arquivo único de 90 min não
// passaria: a OpenAI recusa áudio acima de 25 MB (~40-50 min de `webm/opus`),
// o gpt-4o-mini-transcribe recusa acima de 1500s, e o whisper-1 sozinho não
// termina 90 min dentro dos 300s de função da Vercel. Com partes de 20 min,
// todas vão pelo modelo rápido, em paralelo (ver lib/transcriptions/whisper.ts).
export const MAX_SEGMENT_SECONDS = 20 * 60

// Teto de partes aceitas por transcrição na API. Folga de uma parte sobre o
// necessário para o teto de duração (a troca de parte roda num tick de 1s).
export const MAX_AUDIO_PARTS = Math.ceil(MAX_RECORDING_SECONDS / MAX_SEGMENT_SECONDS) + 1

// Quanto antes do teto o aviso de encerramento automático aparece.
export const WARNING_BEFORE_SECONDS = 2 * 60

export type RecordingLimitState = {
  shouldStop: boolean
  showWarning: boolean
  secondsUntilStop: number
}

// Lógica pura consumida pelo tick de 1s do RecordingButton.
export function getRecordingLimitState(elapsedSeconds: number): RecordingLimitState {
  const secondsUntilStop = Math.max(0, MAX_RECORDING_SECONDS - elapsedSeconds)
  return {
    shouldStop: elapsedSeconds >= MAX_RECORDING_SECONDS,
    showWarning: secondsUntilStop <= WARNING_BEFORE_SECONDS && secondsUntilStop > 0,
    secondsUntilStop,
  }
}

// Hora de fechar a parte atual e abrir outra. No teto não: ali a gravação
// inteira para e a parte atual fecha junto.
export function shouldStartNewSegment(elapsedSeconds: number, segmentStartedAtSeconds: number): boolean {
  return (
    elapsedSeconds - segmentStartedAtSeconds >= MAX_SEGMENT_SECONDS &&
    elapsedSeconds < MAX_RECORDING_SECONDS
  )
}
