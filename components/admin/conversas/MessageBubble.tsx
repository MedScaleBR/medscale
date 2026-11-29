'use client'

import { useState } from 'react'
import { FileText } from 'lucide-react'
import type { Message } from './types'

const STATUS_ICON: Record<string, string> = { enviando: '…', enviada: '✓', entregue: '✓✓', lida: '✓✓' }

function Media({ message }: { message: Message }) {
  const src = `/api/admin/sales/media/${message.id}`
  if (!message.media_path) {
    return message.error ? <p className="text-xs italic opacity-70">Mídia indisponível</p> : <p className="text-xs italic opacity-70">Carregando mídia…</p>
  }
  // eslint-disable-next-line @next/next/no-img-element
  if (message.type === 'image') return <img src={src} alt="Imagem enviada na conversa" className="max-h-72 rounded-lg" loading="lazy" />
  if (message.type === 'audio') return <audio controls preload="none" src={src} className="max-w-full" />
  if (message.type === 'video') return <video controls preload="none" src={src} className="max-h-72 rounded-lg" />
  return (
    <a href={src} target="_blank" rel="noreferrer" className="flex items-center gap-2 rounded-lg bg-black/5 px-3 py-2 text-sm underline">
      <FileText className="h-4 w-4" aria-hidden /> {message.media_filename ?? 'Documento'}
    </a>
  )
}

export function MessageBubble({ message, onTokenExpired }: { message: Message; onTokenExpired: () => void }) {
  const out = message.direction === 'out'
  const [retrying, setRetrying] = useState(false)
  const [retryError, setRetryError] = useState<string | null>(null)
  const hasMedia = ['image', 'audio', 'video', 'document'].includes(message.type)

  const retry = async () => {
    setRetrying(true)
    setRetryError(null)
    try {
      const res = await fetch(`/api/admin/sales/messages/${message.id}/retry`, { method: 'POST' })
      const json = await res.json().catch(() => ({}))
      if (json.tokenExpired) onTokenExpired()
      // 409 (já reenviando / não está falha) e outros erros do servidor.
      if (!res.ok && json.error) setRetryError(json.error)
    } catch {
      setRetryError('Não foi possível reenviar.')
    } finally {
      setRetrying(false)
    }
  }

  return (
    <div className={`flex ${out ? 'justify-end' : 'justify-start'}`}>
      <div className={`max-w-[80%] rounded-2xl px-3 py-2 text-sm shadow-sm ${out ? 'bg-[#DCF8C6]' : 'bg-white'}`}>
        {message.type === 'template' && <p className="mb-1 text-[11px] uppercase tracking-wide text-gray-500">Template · {message.template_name}</p>}
        {hasMedia && <Media message={message} />}
        {message.body && <p className="whitespace-pre-wrap break-words">{message.body}</p>}
        <p className="mt-1 flex items-center justify-end gap-1 text-[11px] text-gray-500">
          {new Date(message.created_at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' })}
          {out && message.status !== 'falhou' && (
            <span className={message.status === 'lida' ? 'text-sky-500' : ''} role="img" aria-label={message.status}>{STATUS_ICON[message.status]}</span>
          )}
        </p>
        {out && message.status === 'falhou' && (
          <div className="mt-1 text-xs text-red-600">
            Não enviada{message.error ? `: ${message.error}` : ''}.{' '}
            <button onClick={retry} disabled={retrying} className="underline">{retrying ? 'Enviando…' : 'Tentar de novo'}</button>
            {retryError && <p role="alert" className="mt-0.5">{retryError}</p>}
          </div>
        )}
      </div>
    </div>
  )
}
