'use client'

import { useEffect, useMemo, useState } from 'react'
import { leadDisplayName } from '@/lib/sales/rules'
import { renderTemplate, type PanelTemplate } from '@/lib/sales/templates'
import type { Lead } from './types'

// Usado na conversa (lead existe) e na nova conversa (lead = null; o envio é
// feito pelo chamador via onSubmit).
export function TemplatePicker({
  lead,
  onTokenExpired,
  onSubmit,
}: {
  lead: Lead | null
  onTokenExpired: () => void
  onSubmit?: (t: { templateName: string; language: string; variables: string[] }) => Promise<void>
}) {
  const [templates, setTemplates] = useState<PanelTemplate[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [key, setKey] = useState('')
  const [vars, setVars] = useState<string[]>([])
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    fetch('/api/admin/sales/templates')
      .then(async (r) => {
        const json = await r.json().catch(() => ({}))
        if (json.tokenExpired) onTokenExpired()
        if (!r.ok) throw new Error(json.error ?? 'Falha ao carregar templates.')
        setTemplates(json.templates)
      })
      .catch((e: Error) => setLoadError(e.message))
    // Só na montagem: o callback do pai pode mudar de identidade a cada render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const selected = useMemo(() => templates?.find((t) => `${t.name}:${t.language}` === key) ?? null, [templates, key])

  const choose = (k: string) => {
    setKey(k)
    const t = templates?.find((x) => `${x.name}:${x.language}` === k)
    const first = lead ? leadDisplayName(lead) : ''
    setVars(Array.from({ length: t?.variableCount ?? 0 }, (_, i) => (i === 0 ? first : '')))
  }

  const submit = async () => {
    if (!selected) return
    setSending(true)
    setError(null)
    try {
      const payload = { templateName: selected.name, language: selected.language, variables: vars }
      if (onSubmit) {
        await onSubmit(payload)
      } else if (lead) {
        const res = await fetch('/api/admin/sales/messages', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ leadId: lead.id, type: 'template', ...payload }),
        })
        const json = await res.json().catch(() => ({}))
        if (json.tokenExpired) onTokenExpired()
        if (!res.ok && !json.messageId) throw new Error(json.error ?? 'Não foi possível enviar.')
      }
      setKey('')
      setVars([])
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Não foi possível enviar.')
    } finally {
      setSending(false)
    }
  }

  if (loadError) return <p className="text-xs text-red-600">{loadError}</p>
  if (!templates) return <p className="text-xs text-gray-400">Carregando templates…</p>

  return (
    <div className="space-y-2">
      <select value={key} onChange={(e) => choose(e.target.value)} className="h-9 w-full rounded-lg border border-gray-200 px-2 text-sm" aria-label="Template">
        <option value="">Escolha um template</option>
        {templates.map((t) => (
          <option key={`${t.name}:${t.language}`} value={`${t.name}:${t.language}`} disabled={!t.supported}>
            {t.name} ({t.language}){t.supported ? '' : ` — ainda não suportado: ${t.reason}`}
          </option>
        ))}
      </select>
      {selected && (
        <>
          {vars.map((v, i) => (
            <input
              key={i}
              value={v}
              onChange={(e) => setVars((prev) => prev.map((x, j) => (j === i ? e.target.value : x)))}
              placeholder={`{{${i + 1}}}`}
              aria-label={`Variável ${i + 1}`}
              className="h-9 w-full rounded-lg border border-gray-200 px-2 text-sm"
            />
          ))}
          <p className="whitespace-pre-wrap rounded-lg bg-gray-50 p-2 text-sm text-gray-700">{renderTemplate(selected.body, vars)}</p>
          {error && <p className="text-xs text-red-600">{error}</p>}
          <button
            onClick={submit}
            disabled={sending || vars.some((v) => !v.trim())}
            className="rounded-lg bg-[var(--cyan)] px-3 py-1.5 text-sm font-medium text-[var(--navy-dark)] disabled:opacity-50"
          >
            {sending ? 'Enviando…' : 'Enviar template'}
          </button>
        </>
      )}
    </div>
  )
}
