'use client'

import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import type { ReturnPatientOption } from '@/app/api/returns/patients/route'
import { formatBrazilianPhone } from '@/lib/phone'
import { addMonths, dueDateProblem, RETURN_PRESETS, type ReturnSendView, type ReturnView } from '@/lib/returns/config'

interface Props {
  today: string
  onSaved: (reminder: ReturnView, replaced: string[]) => void
}

export function ReturnForm({ today, onSaved }: Props) {
  const [query, setQuery] = useState('')
  const [options, setOptions] = useState<ReturnPatientOption[] | null>(null)
  const [source, setSource] = useState<'prodoctor' | 'medscale' | null>(null)
  const [listTitle, setListTitle] = useState('Pacientes de hoje')
  const [listError, setListError] = useState<string | null>(null)
  const [picked, setPicked] = useState(false)
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [codigo, setCodigo] = useState<number | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [dueDate, setDueDate] = useState('')
  const [consent, setConsent] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Só a última busca ou escolha vale: respostas atrasadas são descartadas.
  const request = useRef(0)

  const load = async (q: string) => {
    const id = ++request.current
    try {
      const res = await fetch(`/api/returns/patients${q ? `?q=${encodeURIComponent(q)}` : ''}`)
      const body = await res.json()
      if (id !== request.current) return
      if (!res.ok) throw new Error(body.error)
      setOptions(body.patients)
      setSource(body.source)
      setListTitle(q ? 'Resultado da busca' : 'Pacientes de hoje')
      setListError(null)
    } catch (err) {
      if (id !== request.current) return
      setOptions([])
      setListError((err instanceof Error && err.message) || 'Não foi possível carregar os pacientes.')
    }
  }

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load('')
  }, [])

  const search = () => {
    setOptions(null)
    void load(query.trim())
  }

  const pick = async (p: ReturnPatientOption) => {
    const id = ++request.current
    setPicked(true)
    setName(p.name)
    setPhone(p.phone ?? '')
    setCodigo(p.prodoctor_codigo)
    setNote(null)
    if (p.prodoctor_codigo === null) return
    setNote('Buscando o telefone no ProDoctor...')
    try {
      const res = await fetch(`/api/returns/patients?codigo=${p.prodoctor_codigo}`)
      const body = await res.json()
      if (id !== request.current) return
      if (!res.ok) throw new Error()
      // Não apaga o que já foi digitado.
      setPhone((current) => current || body.phone || '')
      setNote(
        body.blocked ? 'No ProDoctor este paciente está inativo ou não aceita mensagens: a Clara não vai avisar.'
        : body.phone ? null
        : 'Sem telefone no ProDoctor. Digite abaixo.'
      )
    } catch {
      if (id === request.current) setNote('Não foi possível buscar o telefone. Digite abaixo.')
    }
  }

  const manual = () => {
    request.current++
    setPicked(true)
    setName(query.trim())
    setPhone('')
    setCodigo(null)
    setNote(source === 'medscale' ? null : 'Sem o cadastro do ProDoctor, a Clara não consegue conferir a agenda e não vai avisar.')
  }

  const save = async () => {
    const problem =
      !name.trim() ? 'Informe o nome do paciente.' : !phone ? 'Informe o telefone.' : dueDateProblem(today, dueDate)
    if (problem) return setError(problem)
    setSaving(true)
    setError(null)
    try {
      const res = await fetch('/api/returns', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ patient_name: name, patient_phone: phone, prodoctor_codigo: codigo, due_date: dueDate, consent }),
      })
      const body = await res.json()
      if (!res.ok) throw new Error(body.error)
      const { return_reminder_sends, ...reminder } = body.reminder as Omit<ReturnView, 'sends'> & { return_reminder_sends: ReturnSendView[] | null }
      onSaved({ ...reminder, sends: return_reminder_sends ?? [] }, body.replaced)
    } catch (err) {
      setError((err instanceof Error && err.message) || 'Não foi possível salvar o retorno.')
    } finally {
      setSaving(false)
    }
  }

  if (!picked) {
    return (
      <div className="space-y-3">
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); search() }}>
          <Input aria-label="Buscar paciente por nome" placeholder="Buscar por nome" value={query} onChange={(e) => setQuery(e.target.value)} />
          <Button type="submit" variant="outline">Buscar</Button>
        </form>
        <p className="text-xs text-gray-400">{listTitle}</p>
        {listError && <p role="alert" className="text-sm text-red-600">{listError}</p>}
        {options === null ? (
          <p className="py-4 text-center text-sm text-gray-400">Carregando...</p>
        ) : options.length === 0 && !listError ? (
          <p className="py-4 text-center text-sm text-gray-400">Nenhum paciente encontrado.</p>
        ) : (
          <ul className="max-h-64 divide-y divide-[var(--navy-06)] overflow-y-auto">
            {options.map((p, i) => (
              <li key={`${p.prodoctor_codigo ?? p.phone}-${i}`}>
                <button type="button" onClick={() => pick(p)} className="flex w-full justify-between gap-3 px-2 py-2 text-left text-sm hover:bg-[var(--navy-06)]">
                  <span className="text-gray-900">{p.name}</span>
                  <span className="shrink-0 text-gray-400">{p.detail}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <Button type="button" variant="ghost" size="sm" onClick={manual}>Digitar nome e telefone</Button>
      </div>
    )
  }

  return (
    <div className="space-y-4">
      <div>
        <Label htmlFor="return_name">Nome do paciente</Label>
        <Input id="return_name" value={name} readOnly={codigo !== null} onChange={(e) => setName(e.target.value)} />
      </div>
      <div>
        <Label htmlFor="return_phone">Telefone com DDD</Label>
        <Input id="return_phone" type="tel" placeholder="(11) 99999-9999" value={formatBrazilianPhone(phone)} onChange={(e) => setPhone(e.target.value)} />
        {note && <p className="mt-1 text-xs text-gray-500">{note}</p>}
      </div>
      <div className="space-y-2">
        <Label htmlFor="return_date">Voltar em</Label>
        <div className="flex flex-wrap gap-2">
          {RETURN_PRESETS.map((months) => {
            const date = addMonths(today, months)
            return (
              <Button
                key={months} type="button" size="sm" variant={dueDate === date ? 'default' : 'outline'}
                aria-pressed={dueDate === date} onClick={() => setDueDate(date)}
              >
                {months === 1 ? '1 mês' : `${months} meses`}
              </Button>
            )
          })}
        </div>
        <Input id="return_date" type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
      </div>
      <label className="flex items-start gap-2 text-sm text-gray-700">
        <input type="checkbox" className="mt-0.5 h-4 w-4" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
        Paciente aceita ser lembrado pelo WhatsApp
      </label>
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      <div className="flex justify-between">
        <Button type="button" variant="ghost" onClick={() => { request.current++; setPicked(false); setError(null) }}>Trocar paciente</Button>
        <Button onClick={save} disabled={saving} className="bg-[var(--cyan)] text-[var(--navy-dark)] hover:bg-[var(--cyan-dark)]">
          {saving ? 'Salvando...' : 'Salvar'}
        </Button>
      </div>
    </div>
  )
}
