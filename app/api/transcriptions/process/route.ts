import { NextRequest, NextResponse } from 'next/server'
import { requireCronAuth } from '@/lib/cron-auth'
import { createAdminClient } from '@/lib/supabase/server'
import { CONSULTATION_MODEL, transcribeAudio } from '@/lib/transcriptions/whisper'
import { trackTranscriptionCompleted, trackTranscriptionError } from '@/lib/analytics/posthog-server'
import { notifyTranscriptionFailed } from '@/lib/transcriptions/notify-error'
import { recordWhisperCost } from '@/lib/costs/record'
import { cleanTranscript, NO_SPEECH_ERROR } from '@/lib/transcriptions/silence'
import { hasTranscriptLoop } from '@/lib/transcriptions/transcript-quality'
import { buildTranscriptionKeywords, loadTranscriptionKeywords } from '@/lib/transcriptions/keywords'

// Consulta de 30 min leva ~40s, e o dobro se entrar em loop e for refeita. Se a
// Vercel corta a função no meio, o catch não roda e a linha fica presa em 'transcribing' —
// quem destrava é app/api/cron/stuck-transcriptions.
export const maxDuration = 300

// Disparado via pg_net por trigger_transcription_process (upload ou retry) —
// mesma autenticação Bearer CRON_SECRET das rotas em app/api/cron/*.
export async function POST(req: NextRequest) {
  const denied = requireCronAuth(req)
  if (denied) return denied

  const { transcription_id } = await req.json()
  const supabase = createAdminClient()

  const { data: transcription } = await supabase
    .from('transcriptions')
    .select('*')
    .eq('id', transcription_id)
    .single()

  if (!transcription) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (transcription.status === 'signed') return NextResponse.json({ ok: true })

  await supabase.from('transcriptions').update({ status: 'transcribing' }).eq('id', transcription_id)

  try {
    const { data: signedData } = await supabase.storage
      .from('recordings')
      .createSignedUrl(transcription.audio_path, 3600)

    if (!signedData?.signedUrl) throw new Error('Could not generate signed URL')

    // Vocabulário médico (lib/transcriptions/keywords). Se a busca falhar, vai
    // só a lista geral: não vale atrasar nem perder a consulta por isso.
    let keywords: string[]
    try {
      keywords = await loadTranscriptionKeywords(supabase, transcription)
    } catch (err) {
      console.error('[transcriptions/process] vocabulário indisponível, usando a lista geral:', transcription_id, String(err))
      keywords = buildTranscriptionKeywords({})
    }

    // A OpenAI cobra por duração, então o custo só é conhecido depois de
    // transcrever. Uma tentativa que falhou não gera linha: a OpenAI não
    // cobra pelo áudio que não voltou transcrito.
    const transcribe = async (options: { splitOnPauses?: boolean } = {}) => {
      const raw = await transcribeAudio(signedData.signedUrl, { keywords, ...options })
      await recordWhisperCost({
        ctx: { accountId: transcription.account_id, workspaceId: transcription.workspace_id },
        durationSeconds: transcription.duration_seconds ?? 0,
        transcriptionId: transcription_id,
        source: 'consulta',
        model: CONSULTATION_MODEL,
      })
      // Tira frases inventadas em cima de silêncio e marca o trecho — ver
      // lib/transcriptions/silence.
      return cleanTranscript(raw)
    }

    let cleaned = await transcribe()

    // Modelo em loop (repete o mesmo bloco e perde o que foi dito): tenta mais
    // uma vez, cortando o áudio nas pausas. Se não melhorar, segue com a
    // primeira versão e o prontuário sai com alerta (lib/transcriptions/generate-soap).
    if (hasTranscriptLoop(cleaned.text)) {
      try {
        const second = await transcribe({ splitOnPauses: true })
        if (second.hasSpeech && !hasTranscriptLoop(second.text)) cleaned = second
      } catch (err) {
        console.error('[transcriptions/process] nova tentativa após loop falhou:', transcription_id, String(err))
      }
    }

    // Gravação inteira muda: não há o que virar prontuário, e tentar de novo
    // só transcreveria o mesmo silêncio. Vai direto para erro, sem retry.
    if (!cleaned.hasSpeech) {
      await supabase
        .from('transcriptions')
        .update({ transcript_text: cleaned.text, status: 'error', error_message: NO_SPEECH_ERROR })
        .eq('id', transcription_id)
      await notifyTranscriptionFailed({
        id: transcription.id,
        workspace_id: transcription.workspace_id,
        patient_id: transcription.patient_id,
        patient_name: transcription.patient_name,
        recorded_by: transcription.recorded_by,
      })
      return NextResponse.json({ ok: false, error: NO_SPEECH_ERROR })
    }

    await supabase
      .from('transcriptions')
      .update({ transcript_text: cleaned.text, status: 'transcribed', retry_count: 0, error_message: null })
      .eq('id', transcription_id)

    await trackTranscriptionCompleted(transcription.recorded_by, {
      workspace_id: transcription.workspace_id,
      account_id: transcription.account_id,
      duration_seconds: transcription.duration_seconds ?? 0,
    })

    const { error: triggerError } = await supabase.rpc('trigger_transcription_generate', {
      p_transcription_id: transcription_id,
      p_app_url: process.env.NEXT_PUBLIC_APP_URL ?? '',
    })
    if (triggerError) console.error('[transcriptions/process] trigger_transcription_generate failed:', triggerError.message)

    return NextResponse.json({ ok: true })
  } catch (err) {
    const retryCount = (transcription.retry_count ?? 0) + 1

    if (retryCount < 3) {
      await supabase
        .from('transcriptions')
        .update({ status: 'pending', retry_count: retryCount, error_message: String(err) })
        .eq('id', transcription_id)

      const { error: triggerError } = await supabase.rpc('trigger_transcription_process', {
        p_transcription_id: transcription_id,
        p_app_url: process.env.NEXT_PUBLIC_APP_URL ?? '',
      })
      if (triggerError) console.error('[transcriptions/process] retry trigger failed:', triggerError.message)
    } else {
      await supabase
        .from('transcriptions')
        .update({ status: 'error', error_message: String(err) })
        .eq('id', transcription_id)

      await trackTranscriptionError(transcription.recorded_by, {
        workspace_id: transcription.workspace_id,
        account_id: transcription.account_id,
        error_message: String(err),
        retry_count: retryCount,
      })

      await notifyTranscriptionFailed({
        id: transcription.id,
        workspace_id: transcription.workspace_id,
        patient_id: transcription.patient_id,
        patient_name: transcription.patient_name,
        recorded_by: transcription.recorded_by,
      })
    }

    return NextResponse.json({ error: String(err) }, { status: 500 })
  }
}
