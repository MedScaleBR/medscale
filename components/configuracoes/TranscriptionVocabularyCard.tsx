'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Separator } from '@/components/ui/separator'
import { Textarea } from '@/components/ui/textarea'
import { friendlyErrorMessage } from '@/lib/friendly-errors'
import { MAX_DOCTOR_KEYWORDS, matchSpecialties } from '@/lib/transcriptions/keywords'

function linesOf(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
}

// Termos próprios do médico para a transcrição da consulta. O resto do
// vocabulário é automático (lib/transcriptions/keywords): a tela só explica.
export function TranscriptionVocabularyCard({
  initialKeywords,
  specialty,
}: {
  initialKeywords: string[]
  /** Especialidade digitada no Perfil, para mostrar qual lista já entra. */
  specialty: string
}) {
  const [text, setText] = useState(initialKeywords.join('\n'))
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const count = linesOf(text).length
  const tooMany = count > MAX_DOCTOR_KEYWORDS
  const specialties = matchSpecialties(specialty).map((s) => s.label)

  const save = async () => {
    setSaving(true)
    setSaved(false)
    setError(null)
    try {
      const res = await fetch('/api/profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ transcription_keywords: linesOf(text) }),
      })
      if (res.ok) {
        const data = await res.json()
        setText((data.transcription_keywords ?? linesOf(text)).join('\n'))
        setSaved(true)
      } else {
        setError((await res.json()).error ?? 'Erro ao salvar.')
      }
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="rounded-xl border border-[var(--navy-06)] bg-white p-6 shadow-[var(--shadow-sm)]">
      <h2 className="text-sm font-medium text-gray-900">Vocabulário da transcrição</h2>
      <p className="mt-0.5 text-xs text-gray-400">
        Ajuda a transcrição das suas consultas a acertar nomes de remédios, exames e termos que você usa.
      </p>
      <Separator className="my-4" />

      <div className="space-y-1 rounded-lg bg-[var(--navy-06)]/40 px-3 py-2.5 text-xs text-gray-600">
        <p className="font-medium text-gray-700">Já usamos automaticamente, sem você cadastrar:</p>
        <ul className="list-disc space-y-0.5 pl-4">
          <li>remédios, diagnósticos e exames dos prontuários já assinados do paciente;</li>
          {specialties.length > 0 ? (
            <li>termos de {specialties.join(', ')}, pela especialidade do seu perfil;</li>
          ) : (
            specialty.trim() && <li>sua especialidade ainda não tem lista própria;</li>
          )}
          <li>uma lista geral de remédios, exames e termos clínicos.</li>
        </ul>
      </div>

      <div className="mt-4">
        <Label htmlFor="transcription_keywords">Seus termos</Label>
        <Textarea
          id="transcription_keywords"
          className="mt-1.5 min-h-28"
          placeholder={'Um termo por linha. Ex.:\ntirzepatida\nminoxidil manipulado'}
          value={text}
          aria-invalid={tooMany || undefined}
          onChange={(e) => {
            setText(e.target.value)
            setSaved(false)
          }}
        />
        <p className={`mt-1 text-xs ${tooMany ? 'text-red-600' : 'text-gray-400'}`}>
          {count} de {MAX_DOCTOR_KEYWORDS} termos. Inclua o que a transcrição costuma errar. A lista ajuda a reconhecer
          o que foi falado, mas não faz aparecer o que não foi dito.
        </p>
      </div>

      <div className="mt-4 flex items-center gap-3">
        <Button
          onClick={save}
          disabled={saving || tooMany}
          className="bg-[var(--cyan)] text-[var(--navy-dark)] hover:bg-[var(--cyan-dark)]"
        >
          {saving ? 'Salvando...' : 'Salvar vocabulário'}
        </Button>
        {saved && <span className="text-xs text-green-600">Salvo com sucesso.</span>}
        {error && (
          <span className="text-xs text-red-600">
            {friendlyErrorMessage(error, 'Não foi possível salvar esta alteração. Tente novamente.')}
          </span>
        )}
      </div>
    </div>
  )
}
