'use client'

import { useEffect, useRef, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { STAGE_LABELS } from '@/lib/sales/rules'
import type { SalesStage } from '@/types/database'
import type { Lead } from './types'

const STAGES = Object.keys(STAGE_LABELS) as SalesStage[]

export function LeadPanel({ lead, onChange }: { lead: Lead; onChange: (lead: Lead) => void }) {
  const [name, setName] = useState(lead.display_name ?? '')
  const [notes, setNotes] = useState(lead.notes ?? '')
  const [saved, setSaved] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  // Últimos valores, para gravar ao sair mesmo com o debounce pendente.
  const latest = useRef({ notes: lead.notes ?? '', saved: lead.notes ?? '', leadId: lead.id })
  useEffect(() => {
    latest.current.notes = notes
    latest.current.leadId = lead.id
  }, [notes, lead.id])

  const save = async (patch: Partial<Pick<Lead, 'display_name' | 'notes' | 'stage'>>) => {
    setSaved('saving')
    const { data, error } = await createClient().from('sales_leads').update(patch).eq('id', lead.id).select('*').single()
    if (error || !data) return setSaved('error')
    latest.current.saved = data.notes ?? ''
    onChange(data)
    setSaved('saved')
  }

  // Salvamento automático das anotações (1 s depois de parar de digitar).
  useEffect(() => {
    if (notes === (lead.notes ?? '')) return
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => save({ notes: notes || null }), 1000)
    return () => {
      if (timer.current) clearTimeout(timer.current)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notes])

  // Ao sair da conversa (o painel é remontado por lead), grava o que ficou pendente.
  useEffect(() => {
    const ref = latest
    return () => {
      const { notes: n, saved, leadId } = ref.current
      if (n === saved) return
      createClient().from('sales_leads').update({ notes: n || null }).eq('id', leadId).then(() => {})
    }
  }, [])

  const flushNotes = () => {
    if (timer.current) clearTimeout(timer.current)
    if (notes !== latest.current.saved) save({ notes: notes || null })
  }

  return (
    <div className="space-y-4 overflow-y-auto p-4 text-sm">
      <label className="block">
        <span className="text-xs text-gray-500">Nome</span>
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => {
            if (name !== (lead.display_name ?? '')) save({ display_name: name.trim() || null })
          }}
          placeholder={lead.profile_name ?? 'Nome do lead'}
          className="mt-1 h-9 w-full rounded-lg border border-gray-200 px-2"
        />
      </label>
      <div>
        <span className="text-xs text-gray-500">Telefone</span>
        <p className="mt-1">+{lead.phone}</p>
      </div>
      <label className="block">
        <span className="text-xs text-gray-500">Etapa</span>
        <select
          value={lead.stage}
          onChange={(e) => save({ stage: e.target.value as SalesStage })}
          className="mt-1 h-9 w-full rounded-lg border border-gray-200 px-2"
        >
          {STAGES.map((s) => (
            <option key={s} value={s}>{STAGE_LABELS[s]}</option>
          ))}
        </select>
      </label>
      <label className="block">
        <span className="text-xs text-gray-500">Anotações internas</span>
        <textarea
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          onBlur={flushNotes}
          rows={8}
          className="mt-1 w-full rounded-lg border border-gray-200 p-2"
        />
        <span className="mt-1 block text-[11px] text-gray-400" aria-live="polite">
          O lead não vê isto.{' '}
          {saved === 'saving' ? 'Salvando…' : saved === 'saved' ? 'Salvo.' : saved === 'error' ? 'Não foi possível salvar.' : ''}
        </span>
      </label>
    </div>
  )
}
