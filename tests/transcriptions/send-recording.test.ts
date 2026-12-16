import { describe, it, expect, beforeEach, vi } from 'vitest'
import { sendRecording, type PendingRecording } from '@/lib/transcriptions/send-recording'

const META = { appointmentId: 'a1', patientId: 'p1' }

function pending(): PendingRecording {
  return { blob: new Blob(['audio'], { type: 'audio/webm' }), durationSeconds: 870 }
}

// Respostas por rota, consumidas em ordem; a última se repete.
function stubRoutes(routes: Record<string, Array<() => Response | Promise<Response>>>) {
  const calls: Array<{ url: string; body: Record<string, unknown> }> = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)) })
      const queue = routes[url]
      return (queue.length > 1 ? queue.shift()! : queue[0])()
    })
  )
  return calls
}

const urlOk = () => Response.json({ path: 'w1/a1/1.webm', token: 'tok' })
const created = () => Response.json({ id: 't1' }, { status: 201 })

describe('sendRecording', () => {
  beforeEach(() => vi.unstubAllGlobals())

  it('sobe o áudio e devolve o id da transcrição criada', async () => {
    const calls = stubRoutes({ '/api/transcriptions/upload-url': [urlOk], '/api/transcriptions': [created] })
    const recording = pending()
    const upload = vi.fn(async () => {})

    await expect(sendRecording(recording, META, upload)).resolves.toBe('t1')

    expect(upload).toHaveBeenCalledWith('w1/a1/1.webm', 'tok', recording.blob)
    expect(calls[0].body).toEqual({ appointment_id: 'a1', content_type: 'audio/webm' })
    expect(calls[1].body).toMatchObject({
      audio_path: 'w1/a1/1.webm',
      appointment_id: 'a1',
      patient_id: 'p1',
      consent_confirmed: true,
      duration_seconds: 870,
    })
  })

  it('upload que caiu: reenviar a mesma gravação funciona', async () => {
    stubRoutes({ '/api/transcriptions/upload-url': [urlOk], '/api/transcriptions': [created] })
    const recording = pending()
    const upload = vi.fn<(path: string, token: string, blob: Blob) => Promise<void>>()
    upload.mockRejectedValueOnce(new Error('rede caiu')).mockResolvedValue(undefined)

    await expect(sendRecording(recording, META, upload)).rejects.toThrow('rede caiu')
    await expect(sendRecording(recording, META, upload)).resolves.toBe('t1')
    expect(upload).toHaveBeenCalledTimes(2)
  })

  it('falha depois do upload: o reenvio não sobe o áudio de novo', async () => {
    const calls = stubRoutes({
      '/api/transcriptions/upload-url': [urlOk],
      '/api/transcriptions': [() => Response.json({ error: 'Falha ao criar registro' }, { status: 500 }), created],
    })
    const recording = pending()
    const upload = vi.fn(async () => {})

    await expect(sendRecording(recording, META, upload)).rejects.toThrow('Falha ao criar registro')
    await expect(sendRecording(recording, META, upload)).resolves.toBe('t1')

    expect(upload).toHaveBeenCalledTimes(1)
    expect(calls.filter((c) => c.url === '/api/transcriptions/upload-url')).toHaveLength(1)
  })
})
