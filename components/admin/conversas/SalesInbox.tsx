'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import type { ConnectionInfo, Lead } from './types'
import { LeadList } from './LeadList'
import { LeadConversation } from './LeadConversation'
import { PushSetup } from './PushSetup'
import { isCompleteLeadRow } from '@/lib/sales/rules'
import { NewConversationDialog } from './NewConversationDialog'

function sortLeads(leads: Lead[]): Lead[] {
  return [...leads].sort((a, b) => {
    if ((a.unread_count > 0) !== (b.unread_count > 0)) return a.unread_count > 0 ? -1 : 1
    return (b.last_message_at ?? '').localeCompare(a.last_message_at ?? '')
  })
}

export function SalesInbox({
  connection,
  initialLeads,
  initialLeadId,
}: {
  connection: ConnectionInfo
  initialLeads: Lead[]
  initialLeadId: string | null
}) {
  const [leads, setLeads] = useState<Lead[]>(initialLeads)
  const [selectedId, setSelectedId] = useState<string | null>(initialLeadId)
  const [tokenExpired, setTokenExpired] = useState(false)
  const [newOpen, setNewOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [confirmDisconnect, setConfirmDisconnect] = useState(false)
  const [templatesSeeded, setTemplatesSeeded] = useState(connection.templatesSeeded)
  const [actionError, setActionError] = useState<string | null>(null)

  const upsertLead = useCallback((lead: Lead) => {
    setLeads((prev) => [lead, ...prev.filter((l) => l.id !== lead.id)])
  }, [])

  const handleTokenExpired = useCallback(() => setTokenExpired(true), [])

  // O iOS suspende o app em segundo plano e o realtime perde eventos nesse
  // intervalo. Ao voltar para a tela ou ao reassinar o canal, recarrega a lista
  // com a mesma consulta da página.
  useEffect(() => {
    const supabase = createClient()
    let alive = true
    const reload = () => {
      supabase
        .from('sales_leads')
        .select('*')
        .order('last_message_at', { ascending: false, nullsFirst: false })
        .limit(500)
        .then(({ data, error }) => {
          if (alive && !error && data) setLeads(data)
        })
    }
    const onVisibility = () => {
      if (document.visibilityState === 'visible') reload()
    }
    document.addEventListener('visibilitychange', onVisibility)

    const channel = supabase
      .channel(`sales-leads-${crypto.randomUUID()}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'sales_leads' }, (payload) => {
        if (payload.eventType === 'DELETE') {
          setLeads((prev) => prev.filter((l) => l.id !== (payload.old as Lead).id))
        } else if (isCompleteLeadRow<Lead>(payload.new as Partial<Lead>)) {
          upsertLead(payload.new as Lead)
        } else {
          // Evento sem a linha: busca a lista de novo em vez de pôr um lead vazio.
          reload()
        }
      })
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') reload()
      })
    return () => {
      alive = false
      document.removeEventListener('visibilitychange', onVisibility)
      supabase.removeChannel(channel)
    }
  }, [upsertLead])

  // A URL acompanha a conversa aberta (o push abre /admin/conversas?lead=...).
  useEffect(() => {
    const url = selectedId ? `/admin/conversas?lead=${selectedId}` : '/admin/conversas'
    window.history.replaceState(null, '', url)
  }, [selectedId])

  const sorted = useMemo(() => sortLeads(leads), [leads])
  const selected = leads.find((l) => l.id === selectedId) ?? null

  const disconnect = async () => {
    setBusy(true)
    setActionError(null)
    try {
      const res = await fetch('/api/admin/sales/whatsapp/connect', { method: 'DELETE' })
      if (!res.ok) throw new Error('Não foi possível desconectar.')
      window.location.reload()
    } catch (e) {
      setActionError(e instanceof Error ? e.message : 'Não foi possível desconectar.')
      setBusy(false)
    }
  }

  const reseed = async () => {
    setBusy(true)
    const res = await fetch('/api/admin/sales/whatsapp/templates', { method: 'POST' })
    const json = await res.json().catch(() => ({}))
    if (json.tokenExpired) setTokenExpired(true)
    setTemplatesSeeded(Boolean(json.ok))
    setBusy(false)
  }

  return (
    <>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-medium text-gray-900">Conversas</h1>
          <p className="text-sm text-gray-500">
            {connection.verifiedName ?? 'Número comercial'} {connection.displayPhoneNumber ? `· ${connection.displayPhoneNumber}` : ''}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <PushSetup />
          {!templatesSeeded && (
            <button onClick={reseed} disabled={busy} className="rounded-lg border border-amber-300 px-3 py-1.5 text-sm text-amber-700">
              Recriar templates
            </button>
          )}
          {confirmDisconnect ? (
            <span className="flex items-center gap-2 text-sm">
              Desconectar o número? O histórico fica.
              <button onClick={disconnect} disabled={busy} className="rounded-lg bg-red-600 px-3 py-1.5 text-white">Sim</button>
              <button onClick={() => setConfirmDisconnect(false)} className="rounded-lg border px-3 py-1.5">Não</button>
            </span>
          ) : (
            <button onClick={() => setConfirmDisconnect(true)} className="rounded-lg border border-red-200 px-3 py-1.5 text-sm text-red-600">
              Desconectar
            </button>
          )}
        </div>
      </header>

      {actionError && (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700">
          {actionError}
        </div>
      )}
      {tokenExpired && (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700">
          A Meta recusou o acesso ao número. Desconecte e conecte de novo.
        </div>
      )}

      <div className="flex min-h-0 flex-1 overflow-hidden rounded-2xl border border-gray-200 bg-white">
        <div className={`${selected ? 'hidden md:flex' : 'flex'} w-full flex-col border-r border-gray-200 md:w-[340px]`}>
          <LeadList leads={sorted} selectedId={selectedId} onSelect={setSelectedId} onNew={() => setNewOpen(true)} />
        </div>
        <div className={`${selected ? 'flex' : 'hidden md:flex'} min-w-0 flex-1 flex-col`}>
          {selected ? (
            <LeadConversation
              key={selected.id}
              lead={selected}
              onBack={() => setSelectedId(null)}
              onLeadChange={upsertLead}
              onTokenExpired={handleTokenExpired}
            />
          ) : (
            <div className="m-auto text-sm text-gray-400">Escolha uma conversa</div>
          )}
        </div>
      </div>

      {newOpen && (
        <NewConversationDialog
          onClose={() => setNewOpen(false)}
          onCreated={(leadId) => {
            setNewOpen(false)
            setSelectedId(leadId)
          }}
          onTokenExpired={handleTokenExpired}
        />
      )}
    </>
  )
}
