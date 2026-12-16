// Teto de duração da gravação de consulta feita no navegador
// (components/transcriptions/RecordingButton.tsx). O MediaRecorder grava
// client-side e o áudio vai pra OpenAI, que rejeita arquivos acima de 25 MB.
// 30 min evita gravações esquecidas rodando indefinidamente.
export const MAX_RECORDING_SECONDS = 30 * 60

// Sem isto o navegador escolhe: já vimos 127 kbps, que em 30 min passa dos
// 25 MB. 48 kbps sobra para voz, dá no máximo ~11 MB e sobe bem mais rápido.
export const RECORDING_BITS_PER_SECOND = 48_000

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
