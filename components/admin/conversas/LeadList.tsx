'use client'

import { useMemo, useState } from 'react'
import { Plus, Search } from 'lucide-react'
import { InitialsAvatar } from '@/components/bot/InitialsAvatar'
import { leadDisplayName, matchesLeadSearch, STAGE_LABELS } from '@/lib/sales/rules'
import type { SalesStage } from '@/types/database'
import type { Lead } from './types'

const STAGES = Object.keys(STAGE_LABELS) as SalesStage[]

function shortTime(iso: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  const dia = (x: Date) => x.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })
  return dia(d) === dia(new Date())
    ? d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' })
    : d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', timeZone: 'America/Sao_Paulo' })
}

export function LeadList({
  leads,
  selectedId,
  onSelect,
  onNew,
}: {
  leads: Lead[]
  selectedId: string | null
  onSelect: (id: string) => void
  onNew: () => void
}) {
  const [query, setQuery] = useState('')
  const [stage, setStage] = useState<SalesStage | 'todas'>('todas')
  const visible = useMemo(
    () => leads.filter((l) => (stage === 'todas' || l.stage === stage) && matchesLeadSearch(l, query)),
    [leads, query, stage]
  )

  return (
    <>
      <div className="space-y-2 border-b border-gray-200 p-3">
        <div className="flex gap-2">
          <label className="flex flex-1 items-center gap-2 rounded-lg border border-gray-200 px-2">
            <Search className="h-4 w-4 text-gray-400" aria-hidden />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Buscar nome ou telefone"
              aria-label="Buscar nome ou telefone"
              className="h-9 min-w-0 flex-1 bg-transparent text-sm outline-none"
            />
          </label>
          <button onClick={onNew} className="flex items-center gap-1 rounded-lg bg-[var(--cyan)] px-3 text-sm font-medium text-[var(--navy-dark)]">
            <Plus className="h-4 w-4" aria-hidden /> Nova
          </button>
        </div>
        <select
          value={stage}
          onChange={(e) => setStage(e.target.value as SalesStage | 'todas')}
          className="h-9 w-full rounded-lg border border-gray-200 px-2 text-sm"
          aria-label="Filtrar por etapa"
        >
          <option value="todas">Todas as etapas</option>
          {STAGES.map((s) => (
            <option key={s} value={s}>{STAGE_LABELS[s]}</option>
          ))}
        </select>
      </div>
      <ul className="min-h-0 flex-1 overflow-y-auto">
        {visible.map((lead) => {
          const name = leadDisplayName(lead)
          return (
            <li key={lead.id}>
              <button
                onClick={() => onSelect(lead.id)}
                aria-current={selectedId === lead.id ? 'true' : undefined}
                className={`flex w-full items-start gap-3 px-3 py-3 text-left hover:bg-gray-50 ${selectedId === lead.id ? 'bg-[var(--navy-06)]' : ''}`}
              >
                <InitialsAvatar label={name} seed={lead.id} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center justify-between gap-2">
                    <span className={`truncate text-sm ${lead.unread_count > 0 ? 'font-semibold text-gray-900' : 'text-gray-800'}`}>{name}</span>
                    <span className="shrink-0 text-xs text-gray-400">{shortTime(lead.last_message_at)}</span>
                  </span>
                  <span className="mt-0.5 flex items-center justify-between gap-2">
                    <span className="truncate text-xs text-gray-500">{lead.last_message_preview ?? ''}</span>
                    {lead.unread_count > 0 && (
                      <span className="shrink-0 rounded-full bg-[#EF4444] px-1.5 text-[11px] text-white" aria-label={`${lead.unread_count} não lidas`}>
                        {lead.unread_count}
                      </span>
                    )}
                  </span>
                  <span className="mt-1 inline-block rounded-full bg-gray-100 px-2 py-0.5 text-[11px] text-gray-600">{STAGE_LABELS[lead.stage]}</span>
                </span>
              </button>
            </li>
          )
        })}
        {visible.length === 0 && <li className="p-6 text-center text-sm text-gray-400">Nenhuma conversa</li>}
      </ul>
    </>
  )
}
