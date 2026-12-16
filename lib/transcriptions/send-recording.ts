// Envio da gravação de consulta (RecordingButton.tsx). A gravação só existe na
// memória do navegador até chegar ao Storage, então uma falha aqui não pode
// descartá-la: quem chama guarda o PendingRecording e chama de novo para
// reenviar. O que já deu certo fica anotado nele e não é refeito.

export type PendingRecording = {
  blob: Blob
  durationSeconds: number
  /** Preenchido quando o áudio já chegou ao Storage. */
  uploadedPath?: string
}

export type RecordingMeta = {
  appointmentId?: string
  patientId?: string
  patientName?: string
  unitName?: string
}

/** Sobe o blob para a signed upload URL; lança se falhar. */
export type UploadAudio = (path: string, token: string, blob: Blob) => Promise<void>

async function postJson<T>(url: string, body: unknown, fallbackError: string): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error ?? fallbackError)
  return data as T
}

/** Devolve o id da transcrição criada. */
export async function sendRecording(
  recording: PendingRecording,
  meta: RecordingMeta,
  uploadAudio: UploadAudio
): Promise<string> {
  if (!recording.uploadedPath) {
    // 1. Pede uma signed upload URL pro nosso backend (valida sessão +
    // módulo, mas não recebe o arquivo — só metadados).
    const { path, token } = await postJson<{ path: string; token: string }>(
      '/api/transcriptions/upload-url',
      { appointment_id: meta.appointmentId ?? null, content_type: recording.blob.type },
      'Falha ao preparar o upload'
    )

    // 2. Sobe o áudio direto pro Supabase Storage — o Blob nunca passa
    // pelo corpo de uma rota do Next.js, então gravações longas não
    // esbarram no limite de corpo de funções serverless da Vercel.
    await uploadAudio(path, token, recording.blob)
    recording.uploadedPath = path
  }

  // 3. Cria o registro da transcrição referenciando o áudio já enviado, e
  // dispara o pipeline.
  const { id } = await postJson<{ id: string }>(
    '/api/transcriptions',
    {
      audio_path: recording.uploadedPath,
      appointment_id: meta.appointmentId ?? null,
      patient_id: meta.patientId ?? null,
      patient_name: meta.patientName,
      unit_name: meta.unitName,
      consent_confirmed: true,
      duration_seconds: recording.durationSeconds,
    },
    'Falha ao registrar a transcrição'
  )
  return id
}
