// Uma transcrição pode ter o áudio em várias partes (gravação fatiada a cada
// MAX_SEGMENT_SECONDS — ver lib/transcriptions/recording-limits.ts).
// `audio_parts` guarda todas, em ordem; `audio_path` continua sendo a primeira,
// e é a única fonte nas linhas antigas, anteriores às partes.

// Valor gravado em audio_path depois que app/api/cron/cleanup-recordings apaga o áudio.
export const DELETED_AUDIO_PATH = '[deleted]'

export function transcriptionAudioPaths(row: {
  audio_path: string | null
  audio_parts?: string[] | null
}): string[] {
  if (!row.audio_path || row.audio_path === DELETED_AUDIO_PATH) return []
  return row.audio_parts?.length ? row.audio_parts : [row.audio_path]
}
