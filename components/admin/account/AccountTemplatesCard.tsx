'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { RefreshCw } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatDateTimeBR } from '@/lib/admin/format'
import { ADMIN_STATUS_LABEL, PROBLEM_STATUSES } from '@/lib/whatsapp/templates/status-labels'
import type { WhatsAppTemplateStatus } from '@/types/database'

export interface AdminTemplateRow {
  name: string
  language: string
  /** null = necessário, mas ainda sem linha em whatsapp_templates. */
  status: WhatsAppTemplateStatus | null
  required: boolean
  category: string | null
  rejectedReason: string | null
  lastError: string | null
  lastSyncedAt: string | null
}

// Templates do WhatsApp da account no /admin: status na WABA e botão que roda
// ensureTemplates (cria o que falta, atualiza o resto). Divergência e rejeição
// se resolvem à mão: o sistema nunca edita nem apaga template na Meta.
export function AccountTemplatesCard({
  accountId,
  wabaId,
  sharedWaba,
  rows,
}: {
  accountId: string
  wabaId: string | null
  /** WABA usada por mais de uma account (número 'medscale'). */
  sharedWaba: boolean
  rows: AdminTemplateRow[]
}) {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [error, setError] = useState<string | null>(null)

  const sync = () => {
    setError(null)
    startTransition(async () => {
      const res = await fetch('/api/admin/templates/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountId }),
      })
      if (!res.ok) {
        const json = await res.json().catch(() => null)
        setError(json?.error ?? 'Não foi possível sincronizar.')
        return
      }
      router.refresh()
    })
  }

  return (
    <div className="overflow-hidden rounded-xl border border-[var(--navy-06)] bg-white shadow-[var(--shadow-sm)]">
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 pt-5 pb-4">
        <div>
          <h2 className="text-sm font-medium text-gray-900">Templates do WhatsApp</h2>
          <p className="text-xs text-gray-400">
            {wabaId ? `WABA ${wabaId}${sharedWaba ? ' (compartilhada com outras accounts)' : ''}` : 'WhatsApp não conectado'}
          </p>
        </div>
        {wabaId && (
          <button
            type="button"
            onClick={sync}
            disabled={pending}
            className="inline-flex h-8 items-center gap-1.5 rounded-[10px] border border-[var(--navy-10)] bg-white px-3 text-xs text-gray-700 outline-none hover:border-[var(--cyan)] focus-visible:ring-2 focus-visible:ring-[var(--cyan)] active:translate-y-px disabled:opacity-60"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', pending && 'animate-spin')} />
            {pending ? 'Sincronizando...' : 'Sincronizar templates'}
          </button>
        )}
      </div>

      {error && <p className="px-5 pb-3 text-sm text-red-600">{error}</p>}

      {!wabaId ? null : rows.length === 0 ? (
        <p className="px-5 pb-5 text-sm text-gray-400">Nenhum template necessário com os módulos atuais.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] text-sm">
            <thead>
              <tr className="border-y border-[var(--navy-06)] text-left text-xs text-gray-400">
                <th scope="col" className="px-5 py-2 font-normal">Template</th>
                <th scope="col" className="px-5 py-2 font-normal">Status</th>
                <th scope="col" className="px-5 py-2 font-normal">Categoria</th>
                <th scope="col" className="px-5 py-2 font-normal">Motivo / erro</th>
                <th scope="col" className="px-5 py-2 text-right font-normal">Última sincronização</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const problem = r.status === null || PROBLEM_STATUSES.includes(r.status)
                return (
                  <tr key={`${r.name}:${r.language}`} className="border-b border-[var(--navy-06)] last:border-0">
                    <td className="px-5 py-2.5">
                      <span className="font-mono text-xs text-gray-900">{r.name}</span>
                      <span className="ml-1 text-xs text-gray-400">{r.language}</span>
                      {!r.required && <p className="text-xs text-gray-400">não é mais necessário</p>}
                    </td>
                    <td className="px-5 py-2.5">
                      <span
                        className={cn(
                          'rounded-full px-2.5 py-0.5 text-xs whitespace-nowrap',
                          r.status === 'approved'
                            ? 'bg-green-50 text-green-700'
                            : problem
                              ? 'bg-red-50 text-red-600'
                              : 'bg-amber-50 text-amber-800'
                        )}
                      >
                        {r.status ? ADMIN_STATUS_LABEL[r.status] : 'Sem registro'}
                      </span>
                    </td>
                    <td
                      className={cn(
                        'px-5 py-2.5 text-xs',
                        r.category?.toUpperCase() === 'MARKETING' ? 'text-red-600' : 'text-gray-600'
                      )}
                    >
                      {r.category ?? '—'}
                    </td>
                    <td className="max-w-[260px] px-5 py-2.5 text-xs text-gray-600">{r.rejectedReason ?? r.lastError ?? '—'}</td>
                    <td className="px-5 py-2.5 text-right text-xs whitespace-nowrap text-gray-600 tabular-nums">
                      {r.lastSyncedAt ? formatDateTimeBR(r.lastSyncedAt) : '—'}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
