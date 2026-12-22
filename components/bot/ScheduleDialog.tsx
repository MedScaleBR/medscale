'use client'

import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { SexField } from '@/components/agenda/SexField'
import { friendlyErrorMessage } from '@/lib/friendly-errors'
import { hasRealName } from '@/lib/bot/inbox'

interface ScheduleDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  patientName: string
  patientPhone: string
  patientId: string | null
  /** Unidade da conversa: busca de horários e consulta na mesma unidade. null = unidade ativa. */
  workspaceId?: string | null
  onScheduled: (scheduledAt: string) => void
}

interface Slot {
  start: string
  label: string
  available: boolean
}

interface InsurerOption {
  id: string
  name: string
  workspace_ids: string[] | null
}

const PARTICULAR = '__particular__'
const SLOTS_ERROR = 'Não deu para carregar os horários deste dia.'
const SAVE_ERROR = 'Não deu para agendar. Confira a agenda e tente de novo.'
const PRODOCTOR_SAVE_ERROR = 'Não foi possível marcar no ProDoctor. Confira a agenda de lá antes de tentar de novo.'

// Os cinco próximos dias úteis dão a mesma janela do desenho sem transformar
// isso numa agenda completa — para escolher outra data existe /agenda.
function nextDays(count: number) {
  const days: { value: string; label: string }[] = []
  const cursor = new Date()
  while (days.length < count) {
    cursor.setDate(cursor.getDate() + 1)
    const weekday = cursor.getDay()
    if (weekday === 0 || weekday === 6) continue
    days.push({
      value: `${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, '0')}-${String(cursor.getDate()).padStart(2, '0')}`,
      label: cursor.toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit' }),
    })
  }
  return days
}

function todayIso() {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}

export function ScheduleDialog({
  open,
  onOpenChange,
  patientName,
  patientPhone,
  patientId,
  workspaceId = null,
  onScheduled,
}: ScheduleDialogProps) {
  const [days] = useState(() => nextDays(5))
  const [date, setDate] = useState(days[0].value)
  const [time, setTime] = useState<string | null>(null)
  // slots === null significa "ainda carregando": um estado só, em vez de um
  // setLoading síncrono dentro do efeito (que dispara render em cascata).
  const [slots, setSlots] = useState<Slot[] | null>(null)
  // De onde vieram os horários: 'prodoctor' pede nome completo, nascimento e atendimento.
  const [source, setSource] = useState<'medscale' | 'prodoctor' | null>(null)
  const [reload, setReload] = useState(0)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [fullName, setFullName] = useState(() => (hasRealName(patientName) ? patientName : ''))
  const [birthDate, setBirthDate] = useState('')
  const [sex, setSex] = useState('')
  const [payment, setPayment] = useState(PARTICULAR)
  const [insurers, setInsurers] = useState<InsurerOption[] | null>(null)

  const prodoctor = source === 'prodoctor'

  const reset = () => {
    setSlots(null)
    setTime(null)
    setError(null)
  }

  useEffect(() => {
    if (!open) return
    let cancelled = false
    const params = new URLSearchParams({ date })
    if (workspaceId) params.set('workspace_id', workspaceId)
    fetch(`/api/agenda/slots?${params}`)
      .then(async (r) => {
        const data = await r.json().catch(() => ({}))
        if (cancelled) return
        if (data.source === 'prodoctor' || data.source === 'medscale') setSource(data.source)
        if (!r.ok) {
          setSlots([])
          setError(friendlyErrorMessage(data.error, SLOTS_ERROR))
          return
        }
        const free = ((data.slots ?? []) as Slot[]).filter((s) => s.available)
        setSlots(free)
        setTime(free[0]?.start ?? null)
      })
      .catch(() => {
        if (cancelled) return
        setSlots([])
        setError(SLOTS_ERROR)
      })
    return () => {
      cancelled = true
    }
  }, [open, date, workspaceId, reload])

  // Atendimento no ProDoctor: particular ou um convênio aceito pela unidade.
  useEffect(() => {
    if (!open || !prodoctor || insurers !== null) return
    let cancelled = false
    fetch('/api/billing/insurers')
      .then((r) => (r.ok ? r.json() : []))
      .then((rows: InsurerOption[]) => {
        if (cancelled) return
        setInsurers(
          (Array.isArray(rows) ? rows : []).filter(
            (i) => !workspaceId || !i.workspace_ids || i.workspace_ids.includes(workspaceId),
          ),
        )
      })
      .catch(() => {
        if (!cancelled) setInsurers([])
      })
    return () => {
      cancelled = true
    }
  }, [open, prodoctor, insurers, workspaceId])

  const prodoctorReady = !prodoctor || (fullName.trim().split(/\s+/).length >= 2 && !!birthDate && !!sex)

  const handleConfirm = async () => {
    if (!time || !prodoctorReady) return
    setSaving(true)
    setError(null)
    try {
      const res = await fetch('/api/appointments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(workspaceId ? { workspace_id: workspaceId } : {}),
          patient_name: prodoctor ? fullName.trim() : patientName,
          patient_phone: patientPhone,
          patient_id: patientId,
          scheduled_at: time,
          ...(prodoctor
            ? {
                birth_date: birthDate,
                sex,
                health_plan: payment === PARTICULAR ? null : payment,
              }
            : {}),
        }),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        setError(friendlyErrorMessage(data.error, prodoctor ? PRODOCTOR_SAVE_ERROR : SAVE_ERROR))
        // Horário ocupado no ProDoctor: recarrega os livres, mantém o resto.
        if (prodoctor && res.status === 409) {
          setSlots(null)
          setTime(null)
          setReload((n) => n + 1)
        }
        return
      }
      onScheduled(time)
      onOpenChange(false)
    } catch {
      setError(prodoctor ? PRODOCTOR_SAVE_ERROR : SAVE_ERROR)
    } finally {
      setSaving(false)
    }
  }

  const paymentItems = [
    { value: PARTICULAR, label: 'Particular' },
    ...(insurers ?? []).map((i) => ({ value: i.name, label: i.name })),
  ]

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        // Fechar limpa os horários: reabrir mostra "carregando", não a lista do
        // dia anterior enquanto o fetch novo não volta.
        if (!o) reset()
        onOpenChange(o)
      }}
    >
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Agendar consulta</DialogTitle>
          <DialogDescription>{prodoctor ? 'A consulta será marcada direto no ProDoctor.' : patientName}</DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-3">
          {prodoctor && (
            <>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="agendar-nome">Nome completo</Label>
                <Input id="agendar-nome" value={fullName} onChange={(e) => setFullName(e.target.value)} />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="agendar-nascimento">Data de nascimento</Label>
                <Input
                  id="agendar-nascimento"
                  type="date"
                  max={todayIso()}
                  value={birthDate}
                  onChange={(e) => setBirthDate(e.target.value)}
                />
              </div>
              <SexField id="agendar-sexo" value={sex} onChange={setSex} />
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="agendar-atendimento">Atendimento</Label>
                <Select items={paymentItems} value={payment} onValueChange={(v) => v && setPayment(v as string)}>
                  <SelectTrigger id="agendar-atendimento" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {paymentItems.map((p) => (
                      <SelectItem key={p.value} value={p.value}>
                        {p.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </>
          )}

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="agendar-data">Data</Label>
            <Select
              items={days}
              value={date}
              onValueChange={(v) => {
                if (!v) return
                reset()
                setDate(v as string)
              }}
            >
              <SelectTrigger id="agendar-data" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {days.map((d) => (
                  <SelectItem key={d.value} value={d.value}>
                    {d.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="agendar-horario">Horário</Label>
            {slots === null ? (
              <p className="text-sm text-gray-400">Carregando horários...</p>
            ) : slots.length === 0 ? (
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-sm text-gray-400">
                  {error ? 'Horários indisponíveis.' : 'Nenhum horário livre neste dia.'}
                </p>
                {error && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      reset()
                      setReload((n) => n + 1)
                    }}
                  >
                    Tentar de novo
                  </Button>
                )}
              </div>
            ) : (
              <Select
                items={slots.map((s) => ({ value: s.start, label: s.label }))}
                value={time ?? ''}
                onValueChange={(v) => v && setTime(v as string)}
              >
                <SelectTrigger id="agendar-horario" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {slots.map((s) => (
                    <SelectItem key={s.start} value={s.start}>
                      {s.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>

          {error && <p className="text-sm text-[var(--danger-text)]">{error}</p>}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancelar
          </Button>
          <Button onClick={handleConfirm} disabled={!time || saving || !prodoctorReady}>
            {saving ? 'Agendando...' : prodoctor ? 'Marcar no ProDoctor' : 'Confirmar horário'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
