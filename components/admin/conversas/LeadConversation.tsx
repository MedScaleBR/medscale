'use client'

import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, PanelRight, X } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { leadDisplayName, mergeById } from '@/lib/sales/rules'
import type { Lead, Message } from './types'
import { MessageBubble } from './MessageBubble'
import { Composer } from './Composer'
import { LeadPanel } from './LeadPanel'

export function LeadConversation({
  lead,
  onBack,
  onLeadChange,
  onTokenExpired,
}: {
  lead: Lead
  onBack: () => void
  onLeadChange: (lead: Lead) => void
  onTokenExpired: () => void
}) {
  const [messages, setMessages] = useState<Message[]>([])
  const [loading, setLoading] = useState(true)
  const [panelOpen, setPanelOpen] = useState(false)
  const bottomRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const supabase = createClient()
    let alive = true
    // Carga inicial e recarga ao voltar para a tela / reassinar o canal (o
    // realtime perde eventos com o app suspenso). Junta por id com o que já
    // está na tela.
    const load = () => {
      supabase
        .from('sales_messages')
        .select('*')
        .eq('lead_id', lead.id)
        .order('created_at', { ascending: true })
        .limit(500)
        .then(({ data, error }) => {
          if (!alive) return
          if (!error && data) setMessages((prev) => mergeById(prev, data))
          setLoading(false)
        })
    }
    load()
    const onVisibility = () => {
      if (document.visibilityState === 'visible') load()
    }
    document.addEventListener('visibilitychange', onVisibility)

    let subscribedOnce = false
    const channel = supabase
      .channel(`sales-messages-${lead.id}-${crypto.randomUUID()}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'sales_messages', filter: `lead_id=eq.${lead.id}` }, (payload) => {
        const msg = payload.new as Message
        // DELETE não traz `new`: ignora para não acrescentar mensagem vazia.
        if (!msg?.id) return
        setMessages((prev) => {
          const i = prev.findIndex((m) => m.id === msg.id)
          if (i === -1) return [...prev, msg]
          const next = [...prev]
          next[i] = msg
          return next
        })
      })
      .subscribe((status) => {
        // A primeira assinatura coincide com a carga inicial; as seguintes são
        // reconexões e recarregam o que pode ter se perdido.
        if (status === 'SUBSCRIBED' && subscribedOnce) load()
        if (status === 'SUBSCRIBED') subscribedOnce = true
      })
    return () => {
      alive = false
      document.removeEventListener('visibilitychange', onVisibility)
      supabase.removeChannel(channel)
    }
  }, [lead.id])

  // Abrir (ou receber mensagem com a conversa aberta) zera as não lidas.
  useEffect(() => {
    if (lead.unread_count === 0) return
    createClient().from('sales_leads').update({ unread_count: 0 }).eq('id', lead.id).then(() => {})
  }, [lead.id, lead.unread_count])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'end' })
  }, [messages.length])

  const name = leadDisplayName(lead)

  return (
    <div className="flex min-h-0 flex-1">
      <div className={`${panelOpen ? 'hidden lg:flex' : 'flex'} min-w-0 flex-1 flex-col`}>
        <div className="flex items-center gap-2 border-b border-gray-200 px-3 py-2">
          <button onClick={onBack} className="rounded p-1 md:hidden" aria-label="Voltar para a lista">
            <ArrowLeft className="h-5 w-5" aria-hidden />
          </button>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium text-gray-900">{name}</p>
            <p className="text-xs text-gray-500">+{lead.phone}</p>
          </div>
          <button
            onClick={() => setPanelOpen((v) => !v)}
            className="rounded p-1 lg:hidden"
            aria-label="Dados do lead"
            aria-expanded={panelOpen}
          >
            <PanelRight className="h-5 w-5" aria-hidden />
          </button>
        </div>
        <div className="min-h-0 flex-1 space-y-2 overflow-y-auto bg-[var(--navy-06)] p-4">
          {loading && <p className="text-center text-sm text-gray-400">Carregando…</p>}
          {messages.map((m) => (
            <MessageBubble key={m.id} message={m} onTokenExpired={onTokenExpired} />
          ))}
          <div ref={bottomRef} />
        </div>
        <Composer lead={lead} onTokenExpired={onTokenExpired} />
      </div>
      <aside className={`${panelOpen ? 'flex' : 'hidden'} w-full flex-col border-l border-gray-200 lg:flex lg:max-w-[320px]`}>
        <div className="flex items-center justify-between border-b border-gray-200 px-3 py-2 lg:hidden">
          <span className="text-sm font-medium text-gray-900">Dados do lead</span>
          <button onClick={() => setPanelOpen(false)} className="rounded p-1" aria-label="Fechar dados do lead">
            <X className="h-5 w-5" aria-hidden />
          </button>
        </div>
        <LeadPanel lead={lead} onChange={onLeadChange} />
      </aside>
    </div>
  )
}
