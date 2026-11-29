'use client'

import { useState } from 'react'
import { X } from 'lucide-react'
import { normalizeLeadPhone } from '@/lib/sales/rules'
import { TemplatePicker } from './TemplatePicker'

export function NewConversationDialog({
  onClose,
  onCreated,
  onTokenExpired,
}: {
  onClose: () => void
  onCreated: (leadId: string) => void
  onTokenExpired: () => void
}) {
  const [phone, setPhone] = useState('')
  const [createdLeadId, setCreatedLeadId] = useState<string | null>(null)
  const valid = normalizeLeadPhone(phone) !== null

  const submit = async (t: { templateName: string; language: string; variables: string[] }) => {
    const res = await fetch('/api/admin/sales/conversations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone, ...t }),
    })
    const json = await res.json().catch(() => ({}))
    if (json.tokenExpired) onTokenExpired()
    if (res.ok && json.leadId) return onCreated(json.leadId)
    // A conversa pode ter sido criada mesmo com a falha do envio: oferece abrir.
    if (json.leadId) setCreatedLeadId(json.leadId)
    throw new Error(json.error ?? 'Não foi possível iniciar a conversa.')
  }

  return (
    <div role="dialog" aria-modal="true" aria-label="Nova conversa" className="fixed inset-0 z-50 flex items-end justify-center bg-black/30 p-4 sm:items-center">
      <div className="w-full max-w-md space-y-3 rounded-2xl bg-white p-5">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-medium">Nova conversa</h2>
          <button onClick={onClose} aria-label="Fechar"><X className="h-5 w-5" aria-hidden /></button>
        </div>
        <label className="block text-sm">
          <span className="text-xs text-gray-500">Telefone (com DDD; use + para outro país)</span>
          <input value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" placeholder="(71) 99999-0000" className="mt-1 h-9 w-full rounded-lg border border-gray-200 px-2" />
        </label>
        {phone && !valid && <p className="text-xs text-red-600">Telefone inválido.</p>}
        {createdLeadId && (
          <button onClick={() => onCreated(createdLeadId)} className="rounded-lg border border-gray-200 px-3 py-1.5 text-sm">
            Abrir conversa mesmo assim
          </button>
        )}
        {valid && <TemplatePicker lead={null} onTokenExpired={onTokenExpired} onSubmit={submit} />}
      </div>
    </div>
  )
}
