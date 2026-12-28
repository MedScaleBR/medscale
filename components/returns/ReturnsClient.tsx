'use client'

import { useState } from 'react'
import { Plus } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { formatBrazilianPhone } from '@/lib/phone'
import { describeReturn, type ReturnTone, type ReturnView } from '@/lib/returns/config'
import { ReturnForm } from '@/components/returns/ReturnForm'

const TONE_STYLE: Record<ReturnTone, string> = {
  neutral: 'bg-[var(--navy-06)] text-[var(--navy)]',
  info: 'bg-[var(--cyan-10)] text-[var(--cyan-dark)]',
  ok: 'bg-green-100 text-green-700',
  attention: 'bg-amber-100 text-amber-800',
}

const formatDate = (date: string) => date.split('-').reverse().join('/')

export function ReturnsClient({ initialReminders, today }: { initialReminders: ReturnView[]; today: string }) {
  const [reminders, setReminders] = useState(initialReminders)
  const [open, setOpen] = useState(false)
  const [closing, setClosing] = useState<string | null>(null)

  const handleSaved = (reminder: ReturnView, replaced: string[]) => {
    setReminders((prev) =>
      [...prev.filter((r) => !replaced.includes(r.id)), reminder].sort((a, b) => a.due_date.localeCompare(b.due_date))
    )
    setOpen(false)
    toast.success(replaced.length > 0 ? 'Retorno atualizado.' : 'Retorno registrado.')
  }

  const close = async (id: string) => {
    setClosing(id)
    try {
      const res = await fetch(`/api/returns/${id}`, { method: 'DELETE' })
      // 404 = alguém já encerrou: some da lista do mesmo jeito.
      if (!res.ok && res.status !== 404) throw new Error()
      setReminders((prev) => prev.filter((r) => r.id !== id))
    } catch {
      toast.error('Não foi possível encerrar o retorno.')
    } finally {
      setClosing(null)
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <Button onClick={() => setOpen(true)} className="gap-2 bg-[var(--cyan)] text-[var(--navy-dark)] hover:bg-[var(--cyan-dark)]">
          <Plus className="h-4 w-4" />
          Registrar retorno
        </Button>
      </div>

      <div className="overflow-hidden rounded-xl border border-[var(--navy-06)] bg-white shadow-[var(--shadow-sm)]">
        {reminders.length === 0 ? (
          <p className="py-12 text-center text-sm text-gray-400">Nenhum retorno registrado.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm">
              <thead>
                <tr className="border-b border-[var(--navy-06)] bg-[var(--navy-06)]/40 text-left text-xs text-gray-400">
                  <th className="px-5 py-3 font-normal">Paciente</th>
                  <th className="px-5 py-3 font-normal">Telefone</th>
                  <th className="px-5 py-3 font-normal">Retorno</th>
                  <th className="px-5 py-3 font-normal">Situação</th>
                  <th className="px-5 py-3 font-normal"><span className="sr-only">Ações</span></th>
                </tr>
              </thead>
              <tbody>
                {reminders.map((r) => {
                  const status = describeReturn(r, today)
                  return (
                    <tr key={r.id} className="border-b border-[var(--navy-06)] last:border-0">
                      <td className="px-5 py-3 font-medium text-gray-900">{r.patient_name}</td>
                      <td className="px-5 py-3 text-gray-600">{formatBrazilianPhone(r.patient_phone)}</td>
                      <td className="px-5 py-3 text-gray-600">{formatDate(r.due_date)}</td>
                      <td className="px-5 py-3">
                        <span className={`inline-block rounded-md px-2 py-1 text-xs ${TONE_STYLE[status.tone]}`}>{status.label}</span>
                      </td>
                      <td className="px-5 py-3 text-right">
                        {r.status === 'pending' && (
                          <Button
                            variant="ghost" size="sm" disabled={closing === r.id}
                            aria-label={`Encerrar retorno de ${r.patient_name}`} onClick={() => close(r.id)}
                          >
                            Encerrar
                          </Button>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Registrar retorno</DialogTitle>
          </DialogHeader>
          {open && <ReturnForm today={today} onSaved={handleSaved} />}
        </DialogContent>
      </Dialog>
    </div>
  )
}
