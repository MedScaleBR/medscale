'use client'

import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { friendlyErrorMessage } from '@/lib/friendly-errors'

export interface ProdoctorSlot {
  start: string // ISO com o offset de São Paulo
  label: string // 'HH:mm' de São Paulo
}

type LoadState =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; slots: ProdoctorSlot[] }

const FALLBACK = 'Não foi possível consultar a agenda do ProDoctor agora. Tente de novo ou marque direto por lá.'

/**
 * Horários livres do ProDoctor para um dia de uma unidade. Uma busca por troca
 * de unidade, de dia ou de reloadKey (sem atualização automática: o contrato tem
 * limite de requisições). Resposta atrasada de uma busca anterior é descartada.
 */
export function ProdoctorSlotPicker({
  workspaceId,
  date,
  value,
  onChange,
  reloadKey,
  preferredStart,
  id = 'prodoctor-horario',
}: {
  workspaceId: string | null
  date: string
  value: string | null
  onChange: (start: string | null) => void
  reloadKey: number
  /** Instante (ms) a escolher sozinho se estiver livre, ex.: o horário clicado no calendário. */
  preferredStart?: number | null
  id?: string
}) {
  const [state, setState] = useState<LoadState>({ kind: 'loading' })
  const [retry, setRetry] = useState(0)

  useEffect(() => {
    if (!date) return
    let cancelled = false
    const controller = new AbortController()
    const params = new URLSearchParams({ date })
    if (workspaceId) params.set('workspace_id', workspaceId)
    // Estado "carregando" a cada nova busca: descarta a lista do dia anterior.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setState({ kind: 'loading' })
    fetch(`/api/agenda/slots?${params}`, { signal: controller.signal })
      .then(async (res) => {
        const json = await res.json().catch(() => ({}))
        if (cancelled) return
        if (!res.ok) {
          setState({ kind: 'error', message: friendlyErrorMessage(json.error, FALLBACK) })
          return
        }
        const slots: ProdoctorSlot[] = (json.slots ?? [])
          .filter((s: { available?: boolean }) => s.available !== false)
          .map((s: { start: string; label: string }) => ({ start: s.start, label: s.label }))
        setState({ kind: 'ready', slots })
        const preferred =
          preferredStart != null ? slots.find((s) => new Date(s.start).getTime() === preferredStart) : undefined
        onChange(preferred?.start ?? null)
      })
      .catch(() => {
        if (!cancelled) setState({ kind: 'error', message: FALLBACK })
      })
    return () => {
      cancelled = true
      controller.abort()
    }
    // onChange/preferredStart de fora não disparam nova busca.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceId, date, reloadKey, retry])

  return (
    <div>
      <Label htmlFor={id}>Horário</Label>
      {state.kind === 'loading' ? (
        <p className="text-sm text-gray-400">Carregando horários do ProDoctor...</p>
      ) : state.kind === 'error' ? (
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-sm text-[var(--danger-text)]">{state.message}</p>
          <Button type="button" variant="outline" size="sm" onClick={() => setRetry((n) => n + 1)}>
            Tentar de novo
          </Button>
        </div>
      ) : state.slots.length === 0 ? (
        <p className="text-sm text-gray-400">Nenhum horário livre no ProDoctor neste dia.</p>
      ) : (
        <Select
          items={state.slots.map((s) => ({ value: s.start, label: s.label }))}
          value={value ?? ''}
          onValueChange={(v) => onChange(v ? (v as string) : null)}
        >
          <SelectTrigger id={id} className="w-full">
            <SelectValue placeholder="Escolha o horário" />
          </SelectTrigger>
          <SelectContent>
            {state.slots.map((s) => (
              <SelectItem key={s.start} value={s.start}>
                {s.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
    </div>
  )
}
