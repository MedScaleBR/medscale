import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createSupabaseMock, filterValue, type SupabaseMockConfig, type SupabaseMock } from '../helpers/supabase-mock'
import type { MockFn } from '../helpers/types'
import { BASE_KEYWORDS } from '@/lib/transcriptions/keywords'

const g = vi.hoisted(() => ({
  supabase: null as unknown as SupabaseMock,
  transcribeAudio: null as unknown as MockFn,
  openaiCreate: null as unknown as MockFn,
  notifyTranscriptionFailed: null as unknown as MockFn,
}))

vi.mock('@/lib/supabase/server', () => ({
  createAdminClient: () => g.supabase.client,
  createClient: async () => g.supabase.client,
}))
vi.mock('@/lib/transcriptions/whisper', async () => {
  const actual = await vi.importActual<typeof import('@/lib/transcriptions/whisper')>('@/lib/transcriptions/whisper')
  return {
    CONSULTATION_MODEL: actual.CONSULTATION_MODEL,
    transcribeAudio: (...args: unknown[]) => g.transcribeAudio(...args),
  }
})
vi.mock('@/lib/transcriptions/notify-error', () => ({
  notifyTranscriptionFailed: (...args: unknown[]) => g.notifyTranscriptionFailed(...args),
}))
vi.mock('openai', () => ({
  default: class {
    audio = { transcriptions: { create: (...args: unknown[]) => g.openaiCreate(...args) } }
  },
}))

import { POST as processRoute } from '@/app/api/transcriptions/process/route'

const CRON_SECRET = 'cron-secret-test'
const TRANSCRIPT = 'Paciente relata dor de cabeça há três dias.'
const LOOPED = Array(4)
  .fill('O senhor toma o remédio de manhã em jejum, espera meia hora e só depois toma o café com pão e fruta.')
  .join(' ')

function setup(config: SupabaseMockConfig = {}) {
  g.supabase = createSupabaseMock({ transcriptions: { select: { data: null }, update: { data: null } }, ...config })
  return g.supabase
}

function pendingRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 't1',
    status: 'pending',
    audio_path: 'w1/a1/123.webm',
    retry_count: 0,
    transcript_text: null,
    ...overrides,
  }
}

function request(body: unknown, secret: string | null = CRON_SECRET) {
  const headers = new Headers({ 'content-type': 'application/json' })
  if (secret !== null) headers.set('authorization', `Bearer ${secret}`)
  return new Request('https://app.test/api/transcriptions/process', {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  }) as never
}

describe('POST /api/transcriptions/process — etapa Whisper', () => {
  beforeEach(() => {
    g.transcribeAudio = vi.fn(async () => TRANSCRIPT)
    g.notifyTranscriptionFailed = vi.fn(async () => {})
  })

  it('deve retornar 401 quando o header de autorização está ausente', async () => {
    setup()
    const res = await processRoute(request({ transcription_id: 't1' }, null))

    expect(res.status).toBe(401)
    expect(g.transcribeAudio).not.toHaveBeenCalled()
  })

  it('deve retornar 401 quando o segredo de cron está errado', async () => {
    setup()
    const res = await processRoute(request({ transcription_id: 't1' }, 'segredo-errado'))
    expect(res.status).toBe(401)
  })

  it('deve retornar 404 quando o transcription_id não existe', async () => {
    setup({ transcriptions: { select: { data: null }, update: { data: null } } })
    const res = await processRoute(request({ transcription_id: 'inexistente' }))

    expect(res.status).toBe(404)
  })

  it('deve retornar 200 sem reprocessar quando a transcrição já está assinada', async () => {
    const supabase = setup({
      transcriptions: { select: { data: pendingRow({ status: 'signed' }) }, update: { data: null } },
    })
    const res = await processRoute(request({ transcription_id: 't1' }))

    expect(res.status).toBe(200)
    expect(g.transcribeAudio).not.toHaveBeenCalled()
    expect(supabase.callsTo('transcriptions', 'update')).toHaveLength(0)
  })

  it('deve salvar o texto, marcar transcribed e disparar a geração quando o Whisper responde', async () => {
    const supabase = setup({ transcriptions: { select: { data: pendingRow() }, update: { data: null } } })
    const res = await processRoute(request({ transcription_id: 't1' }))

    expect(res.status).toBe(200)
    const updates = supabase.callsTo('transcriptions', 'update')
    expect(updates[0].payload).toEqual({ status: 'transcribing' })
    expect(updates.at(-1)?.payload).toEqual({
      transcript_text: TRANSCRIPT,
      status: 'transcribed',
      retry_count: 0,
      error_message: null,
    })
    expect(supabase.rpc).toHaveBeenCalledWith(
      'trigger_transcription_generate',
      expect.objectContaining({ p_transcription_id: 't1' })
    )
  })

  it('loop na transcrição: transcreve de novo em trechos e fica com a versão boa', async () => {
    g.transcribeAudio = vi.fn().mockResolvedValueOnce(LOOPED).mockResolvedValueOnce(TRANSCRIPT)
    const supabase = setup({
      transcriptions: { select: { data: pendingRow({ duration_seconds: 870 }) }, update: { data: null } },
    })
    await processRoute(request({ transcription_id: 't1' }))

    expect(g.transcribeAudio).toHaveBeenNthCalledWith(1, expect.any(String), { keywords: BASE_KEYWORDS })
    expect(g.transcribeAudio).toHaveBeenNthCalledWith(2, expect.any(String), {
      keywords: BASE_KEYWORDS,
      splitOnPauses: true,
    })
    expect(supabase.callsTo('transcriptions', 'update').at(-1)?.payload).toMatchObject({
      transcript_text: TRANSCRIPT,
      status: 'transcribed',
    })
    // A OpenAI cobra as duas transcrições.
    expect(supabase.callsTo('cost_events', 'insert')).toHaveLength(2)
  })

  it('loop nas duas tentativas: segue com a primeira versão (o alerta sai no prontuário)', async () => {
    g.transcribeAudio = vi.fn(async () => LOOPED)
    const supabase = setup({ transcriptions: { select: { data: pendingRow() }, update: { data: null } } })
    await processRoute(request({ transcription_id: 't1' }))

    expect(g.transcribeAudio).toHaveBeenCalledTimes(2)
    expect(supabase.callsTo('transcriptions', 'update').at(-1)?.payload).toMatchObject({
      transcript_text: LOOPED,
      status: 'transcribed',
    })
  })

  it('loop e a segunda tentativa falha: não perde a primeira', async () => {
    g.transcribeAudio = vi.fn().mockResolvedValueOnce(LOOPED).mockRejectedValueOnce(new Error('OpenAI 500'))
    const supabase = setup({ transcriptions: { select: { data: pendingRow() }, update: { data: null } } })
    const res = await processRoute(request({ transcription_id: 't1' }))

    expect(res.status).toBe(200)
    expect(supabase.callsTo('transcriptions', 'update').at(-1)?.payload).toMatchObject({
      transcript_text: LOOPED,
      status: 'transcribed',
    })
  })

  it('manda o vocabulário: histórico do paciente primeiro, depois termos e especialidade de quem gravou', async () => {
    const row = pendingRow({ account_id: 'acc1', patient_id: 'p1', recorded_by: 'u1' })
    const signed = {
      medical_record_final: { soap: { S: { medicamentos_em_uso: ['Rivaroxabana 15 mg'] }, O: {}, A: {}, P: {} } },
    }
    const supabase = setup({
      transcriptions: {
        // A mesma tabela responde a linha da gravação e o histórico do paciente.
        select: (call) => (call.filters.some((f) => f[0] === 'neq') ? { data: [signed] } : { data: row }),
        update: { data: null },
      },
      profiles: { select: { data: { specialty: 'Cardiologista', transcription_keywords: ['Tirzepatida'] } } },
    })
    await processRoute(request({ transcription_id: 't1' }))

    const keywords = (g.transcribeAudio.mock.calls[0][1] as { keywords: string[] }).keywords
    expect(keywords.slice(0, 2)).toEqual(['Rivaroxabana', 'Tirzepatida'])
    expect(keywords).toContain('fibrilação atrial')

    const history = supabase.callsTo('transcriptions', 'select').find((c) => c.filters.some((f) => f[0] === 'neq'))!
    expect(history.filters).toEqual(
      expect.arrayContaining([
        ['eq', 'account_id', 'acc1'],
        ['eq', 'patient_id', 'p1'],
        ['eq', 'status', 'signed'],
        ['neq', 'id', 't1'],
      ])
    )
    expect(filterValue(supabase.callsTo('profiles', 'select')[0], 'eq', 'id')).toBe('u1')
  })

  it('paciente sem cadastro (só nome) não busca histórico', async () => {
    const supabase = setup({
      transcriptions: { select: { data: pendingRow({ patient_id: null, recorded_by: 'u1' }) }, update: { data: null } },
    })
    await processRoute(request({ transcription_id: 't1' }))
    expect(supabase.callsTo('transcriptions', 'select')).toHaveLength(1)
    expect(g.transcribeAudio).toHaveBeenCalledWith(expect.any(String), { keywords: BASE_KEYWORDS })
  })

  it('se buscar o vocabulário falhar, transcreve com a lista geral', async () => {
    const supabase = setup({
      transcriptions: { select: { data: pendingRow({ recorded_by: 'u1' }) }, update: { data: null } },
      profiles: {
        select: () => {
          throw new Error('timeout')
        },
      },
    })
    const res = await processRoute(request({ transcription_id: 't1' }))

    expect(res.status).toBe(200)
    expect(g.transcribeAudio).toHaveBeenCalledWith(expect.any(String), { keywords: BASE_KEYWORDS })
    expect(supabase.callsTo('transcriptions', 'update').at(-1)?.payload).toMatchObject({ status: 'transcribed' })
  })

  it('transcrição normal não é refeita', async () => {
    setup({ transcriptions: { select: { data: pendingRow() }, update: { data: null } } })
    await processRoute(request({ transcription_id: 't1' }))
    expect(g.transcribeAudio).toHaveBeenCalledTimes(1)
  })

  it('microfone mudo (frase do Amara repetida) não conta como loop', async () => {
    g.transcribeAudio = vi.fn(async () => `${TRANSCRIPT} ${'Legendas pela comunidade Amara.org '.repeat(20)}`)
    setup({ transcriptions: { select: { data: pendingRow() }, update: { data: null } } })
    await processRoute(request({ transcription_id: 't1' }))
    expect(g.transcribeAudio).toHaveBeenCalledTimes(1)
  })

  it('gravação muda: o modelo devolve vazio e vira NO_SPEECH', async () => {
    g.transcribeAudio = vi.fn(async () => '')
    const supabase = setup({ transcriptions: { select: { data: pendingRow() }, update: { data: null } } })
    await processRoute(request({ transcription_id: 't1' }))
    expect(supabase.callsTo('transcriptions', 'update').at(-1)?.payload).toMatchObject({
      status: 'error',
      error_message: expect.stringMatching(/^NO_SPEECH/),
    })
  })

  it('deve registrar o custo com o modelo que transcreveu', async () => {
    const supabase = setup({
      transcriptions: { select: { data: pendingRow({ duration_seconds: 300 }) }, update: { data: null } },
    })
    await processRoute(request({ transcription_id: 't1' }))

    const cost = supabase.callsTo('cost_events', 'insert')[0]?.payload as Record<string, unknown>
    expect(cost).toMatchObject({ model: 'gpt-transcribe', quantity: 300 })
  })

  it('deve transcrever a partir da signed URL do Storage', async () => {
    const supabase = setup({ transcriptions: { select: { data: pendingRow() }, update: { data: null } } })
    await processRoute(request({ transcription_id: 't1' }))

    expect(supabase.storage.createSignedUrl).toHaveBeenCalledWith('w1/a1/123.webm', 3600)
    expect(g.transcribeAudio).toHaveBeenCalledWith('https://storage.test/audio.webm', { keywords: BASE_KEYWORDS })
  })

  it('deve voltar para pending com retry_count 1 e re-disparar quando o Whisper falha na primeira tentativa', async () => {
    g.transcribeAudio = vi.fn(async () => {
      throw new Error('Whisper timeout')
    })
    const supabase = setup({ transcriptions: { select: { data: pendingRow({ retry_count: 0 }) }, update: { data: null } } })
    const res = await processRoute(request({ transcription_id: 't1' }))

    expect(res.status).toBe(500)
    const final = supabase.callsTo('transcriptions', 'update').at(-1)
    expect(final?.payload).toMatchObject({ status: 'pending', retry_count: 1 })
    expect(String((final?.payload as { error_message: string }).error_message)).toContain('Whisper timeout')
    expect(supabase.rpc).toHaveBeenCalledWith(
      'trigger_transcription_process',
      expect.objectContaining({ p_transcription_id: 't1' })
    )
    expect(g.notifyTranscriptionFailed).not.toHaveBeenCalled()
  })

  it('deve marcar error, não re-disparar e notificar o médico quando o Whisper falha na terceira tentativa', async () => {
    g.transcribeAudio = vi.fn(async () => {
      throw new Error('Whisper indisponível')
    })
    const supabase = setup({
      transcriptions: { select: { data: pendingRow({ retry_count: 2, workspace_id: 'w1', patient_id: 'p1', recorded_by: 'u1' }) }, update: { data: null } },
    })
    const res = await processRoute(request({ transcription_id: 't1' }))

    expect(res.status).toBe(500)
    const final = supabase.callsTo('transcriptions', 'update').at(-1)
    expect(final?.payload).toMatchObject({ status: 'error' })
    expect(String((final?.payload as { error_message: string }).error_message)).toContain('Whisper indisponível')
    expect(supabase.rpc).not.toHaveBeenCalled()
    expect(g.notifyTranscriptionFailed).toHaveBeenCalledWith({
      id: 't1',
      workspace_id: 'w1',
      patient_id: 'p1',
      recorded_by: 'u1',
    })
  })

  it('deve tirar a alucinação de silêncio do Whisper e marcar o trecho mudo', async () => {
    g.transcribeAudio = vi.fn(async () => `${TRANSCRIPT} Legendas pela comunidade Amara.org Legendas pela comunidade Amara.org`)
    const supabase = setup({ transcriptions: { select: { data: pendingRow() }, update: { data: null } } })
    await processRoute(request({ transcription_id: 't1' }))

    expect(supabase.callsTo('transcriptions', 'update').at(-1)?.payload).toMatchObject({
      transcript_text: `${TRANSCRIPT} [trecho sem áudio]`,
      status: 'transcribed',
    })
    expect(supabase.rpc).toHaveBeenCalledWith('trigger_transcription_generate', expect.anything())
  })

  it('deve marcar error sem retry e avisar o médico quando a gravação inteira veio muda', async () => {
    g.transcribeAudio = vi.fn(async () => 'Legendas pela comunidade Amara.org')
    const supabase = setup({
      transcriptions: { select: { data: pendingRow({ duration_seconds: 600, workspace_id: 'w1', recorded_by: 'u1' }) }, update: { data: null } },
    })
    const res = await processRoute(request({ transcription_id: 't1' }))

    expect(res.status).toBe(200)
    expect(supabase.callsTo('transcriptions', 'update').at(-1)?.payload).toMatchObject({
      status: 'error',
      error_message: expect.stringMatching(/^NO_SPEECH/),
    })
    expect(supabase.rpc).not.toHaveBeenCalled()
    expect(g.notifyTranscriptionFailed).toHaveBeenCalledWith(expect.objectContaining({ id: 't1' }))
    // A OpenAI cobrou o áudio mesmo assim.
    expect(supabase.callsTo('cost_events', 'insert')).toHaveLength(1)
  })

  it('deve cair no retry quando a signed URL do Storage não pode ser gerada', async () => {
    const supabase = setup({ transcriptions: { select: { data: pendingRow() }, update: { data: null } } })
    supabase.storage.createSignedUrl.mockResolvedValueOnce({ data: null, error: { message: 'objeto não encontrado' } })

    const res = await processRoute(request({ transcription_id: 't1' }))

    expect(res.status).toBe(500)
    expect(g.transcribeAudio).not.toHaveBeenCalled()
    const final = supabase.callsTo('transcriptions', 'update').at(-1)
    expect(final?.payload).toMatchObject({ status: 'pending', retry_count: 1 })
    expect(String((final?.payload as { error_message: string }).error_message)).toContain('Could not generate signed URL')
  })
})

describe('transcribeAudio — integração com a OpenAI', () => {
  async function realTranscribe() {
    const actual = await vi.importActual<typeof import('@/lib/transcriptions/whisper')>('@/lib/transcriptions/whisper')
    return actual.transcribeAudio
  }

  function audioResponse(contentType: string) {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': contentType } }))
    )
  }

  const sent = () => g.openaiCreate.mock.calls[0][0] as Record<string, unknown> & { file: File }

  beforeEach(() => {
    setup()
    g.openaiCreate = vi.fn(async () => ({ text: TRANSCRIPT }))
    audioResponse('audio/webm;codecs=opus')
  })

  it('deve devolver o texto transcrito pelo gpt-transcribe em português', async () => {
    const real = await realTranscribe()
    await expect(real('https://storage.test/audio.webm')).resolves.toBe(TRANSCRIPT)
    expect(sent()).toMatchObject({ model: 'gpt-transcribe', languages: ['pt'] })
    // O gpt-transcribe recusa `language` junto com `languages`.
    expect(sent()).not.toHaveProperty('language')
    expect(sent()).not.toHaveProperty('chunking_strategy')
    expect(sent()).not.toHaveProperty('keywords')
    expect(sent().file.name).toBe('recording.webm')
  })

  it('manda o vocabulário médico quando houver', async () => {
    const real = await realTranscribe()
    await real('https://storage.test/audio.webm', { keywords: ['losartana', 'dispneia'] })
    expect(sent()).toMatchObject({ keywords: ['losartana', 'dispneia'] })
  })

  it('OpenAI recusa o pedido (400) com vocabulário: tenta de novo sem ele', async () => {
    g.openaiCreate = vi
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error('Invalid keywords'), { status: 400 }))
      .mockResolvedValueOnce({ text: TRANSCRIPT })
    const real = await realTranscribe()
    await expect(real('https://storage.test/audio.webm', { keywords: ['losartana'] })).resolves.toBe(TRANSCRIPT)
    expect(g.openaiCreate).toHaveBeenCalledTimes(2)
    expect(g.openaiCreate.mock.calls[1][0]).not.toHaveProperty('keywords')
  })

  it('outro erro da OpenAI não é repetido sem o vocabulário', async () => {
    g.openaiCreate = vi.fn().mockRejectedValue(Object.assign(new Error('Server error'), { status: 500 }))
    const real = await realTranscribe()
    await expect(real('https://storage.test/audio.webm', { keywords: ['losartana'] })).rejects.toThrow(/Server error/)
    expect(g.openaiCreate).toHaveBeenCalledTimes(1)
  })

  it('gravação do iPhone (mp4) vai com a extensão certa — com .webm a OpenAI devolve 400', async () => {
    audioResponse('audio/mp4')
    const real = await realTranscribe()
    await real('https://storage.test/audio.mp4')
    expect(sent().file.name).toBe('recording.mp4')
  })

  it('splitOnPauses corta o áudio nas pausas', async () => {
    const real = await realTranscribe()
    await real('https://storage.test/audio.webm', { splitOnPauses: true })
    expect(sent()).toMatchObject({ chunking_strategy: 'auto' })
  })

  it('deve lançar quando o download do áudio falha', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 404 })))
    const real = await realTranscribe()
    await expect(real('https://storage.test/sumiu.webm')).rejects.toThrow(/Failed to fetch audio: 404/)
    expect(g.openaiCreate).not.toHaveBeenCalled()
  })
})
