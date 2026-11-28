'use client'

import { useEffect, useRef, useState } from 'react'
import { Mic, Paperclip, Send, Square, X } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { SALES_MEDIA_BUCKET, windowRemainingMs, validateOutboundMedia } from '@/lib/sales/rules'
import type { Lead } from './types'
import { TemplatePicker } from './TemplatePicker'
import { useAudioRecorder } from './use-audio-recorder'

function formatRemaining(ms: number): string {
  const h = Math.floor(ms / 3_600_000)
  const m = Math.floor((ms % 3_600_000) / 60_000)
  return h > 0 ? `${h}h${String(m).padStart(2, '0')}` : `${m} min`
}

export function Composer({ lead, onTokenExpired }: { lead: Lead; onTokenExpired: () => void }) {
  const [text, setText] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const inputRef = useRef<HTMLInputElement>(null)
  const audio = useAudioRecorder()

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(t)
  }, [])

  const remaining = windowRemainingMs(lead.last_inbound_at, new Date(now))

  const post = async (body: Record<string, unknown>) => {
    const res = await fetch('/api/admin/sales/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ leadId: lead.id, ...body }),
    })
    const json = await res.json().catch(() => ({}))
    if (json.tokenExpired) onTokenExpired()
    // Falha da Meta já aparece no balão (status falhou); aqui só erros antes do envio.
    if (!res.ok && !json.messageId) throw new Error(json.error ?? 'Não foi possível enviar.')
  }

  const uploadAndSend = async (f: File, caption: string | null) => {
    const check = validateOutboundMedia(f.type, f.size)
    if (!check.ok) throw new Error(check.error)
    const res = await fetch('/api/admin/sales/uploads', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ leadId: lead.id, filename: f.name, mime: f.type, size: f.size }),
    })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(json.error ?? 'Falha ao preparar o arquivo.')
    const { error: upErr } = await createClient().storage.from(SALES_MEDIA_BUCKET).uploadToSignedUrl(json.path, json.token, f, { contentType: f.type })
    if (upErr) throw new Error('Falha ao enviar o arquivo.')
    await post({ type: 'media', mediaPath: json.path, mime: f.type, filename: f.name, caption })
  }

  const send = async () => {
    setError(null)
    setSending(true)
    try {
      if (file) {
        await uploadAndSend(file, text.trim() || null)
        setFile(null)
      } else if (text.trim()) {
        await post({ type: 'text', body: text })
      }
      setText('')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível enviar.')
    } finally {
      setSending(false)
    }
  }

  const startRecording = async () => {
    setError(null)
    try {
      await audio.start()
    } catch {
      setError('Não foi possível acessar o microfone.')
    }
  }

  const stopAndSend = async () => {
    const f = await audio.stop()
    if (!f) return
    setSending(true)
    setError(null)
    try {
      await uploadAndSend(f, null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível enviar o áudio.')
    } finally {
      setSending(false)
    }
  }

  if (remaining === 0) {
    return (
      <div className="border-t border-gray-200 p-3">
        <p className="mb-2 text-xs text-gray-500">
          A janela de 24h está fechada. Para falar com este lead, envie um template aprovado.
        </p>
        <TemplatePicker lead={lead} onTokenExpired={onTokenExpired} />
      </div>
    )
  }

  return (
    <div className="space-y-2 border-t border-gray-200 p-3">
      <p className="text-[11px] text-gray-400">Janela aberta por mais {formatRemaining(remaining)}</p>
      {file && (
        <div className="flex items-center justify-between rounded-lg bg-gray-50 px-3 py-1.5 text-sm">
          <span className="truncate">{file.name}</span>
          <button onClick={() => setFile(null)} aria-label="Remover anexo"><X className="h-4 w-4" aria-hidden /></button>
        </div>
      )}
      {error && <p role="alert" className="text-xs text-red-600">{error}</p>}
      <div className="flex items-end gap-2">
        <input
          ref={inputRef}
          type="file"
          className="hidden"
          aria-label="Arquivo para anexar"
          onChange={(e) => {
            setFile(e.target.files?.[0] ?? null)
            e.target.value = ''
          }}
        />
        <button onClick={() => inputRef.current?.click()} className="rounded-lg p-2 text-gray-500 hover:bg-gray-100" aria-label="Anexar arquivo">
          <Paperclip className="h-5 w-5" aria-hidden />
        </button>
        {audio.recording ? (
          <div className="flex flex-1 items-center justify-between rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
            Gravando…
            <span className="flex gap-2">
              <button onClick={audio.cancel} aria-label="Cancelar gravação"><X className="h-4 w-4" aria-hidden /></button>
              <button onClick={stopAndSend} aria-label="Parar e enviar"><Square className="h-4 w-4" aria-hidden /></button>
            </span>
          </div>
        ) : (
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                if (!sending) send()
              }
            }}
            rows={1}
            aria-label="Mensagem"
            placeholder={file ? 'Legenda (opcional)' : 'Escreva uma mensagem'}
            className="max-h-40 min-h-[40px] flex-1 resize-y rounded-lg border border-gray-200 px-3 py-2 text-sm outline-none focus:border-[var(--cyan)]"
          />
        )}
        {!text.trim() && !file && !audio.recording && audio.supported ? (
          <button onClick={startRecording} disabled={sending} className="rounded-lg p-2 text-gray-500 hover:bg-gray-100" aria-label="Gravar áudio">
            <Mic className="h-5 w-5" aria-hidden />
          </button>
        ) : (
          <button
            onClick={send}
            disabled={sending || audio.recording || (!text.trim() && !file)}
            className="rounded-lg bg-[var(--cyan)] p-2 text-[var(--navy-dark)] disabled:opacity-50"
            aria-label="Enviar"
          >
            <Send className="h-5 w-5" aria-hidden />
          </button>
        )}
      </div>
      <details className="text-xs text-gray-500">
        <summary className="cursor-pointer">Enviar template</summary>
        <div className="mt-2"><TemplatePicker lead={lead} onTokenExpired={onTokenExpired} /></div>
      </details>
    </div>
  )
}
