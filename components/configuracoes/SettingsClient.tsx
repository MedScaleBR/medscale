'use client'

import { useState } from 'react'
import Link from 'next/link'
import { ArrowRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Separator } from '@/components/ui/separator'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { BRAZIL_UFS } from '@/lib/billing/constants'
import { GoogleConnectButton } from './GoogleConnectButton'
import { MetaIntegrationsCard } from './MetaIntegrationsCard'
import { ProdoctorCard } from './ProdoctorCard'
import { TranscriptionVocabularyCard } from './TranscriptionVocabularyCard'
import { WorkspaceCalendarMap, type WorkspaceCalendarRow } from './WorkspaceCalendarMap'
import type { AdAccountMapRow } from './AdAccountMap'
import { friendlyErrorMessage } from '@/lib/friendly-errors'

interface SettingsClientProps {
  initialProfile: {
    full_name: string
    specialty: string | null
    crm: string | null
    rqe: string | null
    crm_uf: string | null
    cbo_code: string | null
    phone: string | null
    transcription_keywords: string[]
  }
  workspace: {
    whatsappNumber: string | null
  }
  whatsappConnected: boolean
  /** número conectado pelo app do WhatsApp Business (Coexistence) */
  whatsappCoexistence: boolean
  metaAppId: string
  metaConfigId: string
  /** false quando faltam NEXT_PUBLIC_META_APP_ID / config do Embedded Signup */
  metaConfigured: boolean
  google: { connected: boolean; email: string | null }
  workspaceCalendars: WorkspaceCalendarRow[]
  metaAds: {
    connected: boolean
    /** false quando o token expirou/foi revogado (Meta respondeu 190). */
    isValid: boolean
    workspaces: AdAccountMapRow[]
  }
  isOwner: boolean
  /** owner ou admin — pode configurar a Clara e a conexão do Google Calendar. */
  canManageIntegrations: boolean
  showRevenueCycle: boolean
  /** Módulo "billing" ativo — mostra UF/CBO no perfil e o atalho de Convênios. */
  showBilling: boolean
  /** Módulo de transcrições liberado para o usuário — mostra o vocabulário. */
  showTranscriptions: boolean
}

export function SettingsClient({
  initialProfile,
  workspace,
  whatsappConnected,
  whatsappCoexistence,
  metaAppId,
  metaConfigId,
  metaConfigured,
  google,
  workspaceCalendars,
  metaAds,
  isOwner,
  canManageIntegrations,
  showRevenueCycle,
  showBilling,
  showTranscriptions,
}: SettingsClientProps) {
  const [form, setForm] = useState({
    full_name: initialProfile.full_name ?? '',
    specialty: initialProfile.specialty ?? '',
    crm: initialProfile.crm ?? '',
    rqe: initialProfile.rqe ?? '',
    phone: initialProfile.phone ?? '',
    crm_uf: initialProfile.crm_uf ?? '',
    cbo_code: initialProfile.cbo_code ?? '',
  })
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)

  const save = async () => {
    setSaving(true)
    setSaved(false)
    setError(null)
    try {
      const { crm_uf, cbo_code, ...base } = form
      const res = await fetch('/api/profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(showBilling ? { ...base, crm_uf, cbo_code } : base),
      })
      if (res.ok) setSaved(true)
      else setError((await res.json()).error ?? 'Erro ao salvar.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-6">
      <div className="rounded-xl border border-[var(--navy-06)] bg-white p-6 shadow-[var(--shadow-sm)]">
        <h2 className="text-sm font-medium text-gray-900">Perfil</h2>
        <p className="mt-0.5 text-xs text-gray-400">Seus dados pessoais — não são compartilhados com outras contas.</p>
        <Separator className="my-4" />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <Label htmlFor="full_name">Nome completo</Label>
            <Input
              id="full_name"
              value={form.full_name}
              onChange={(e) => setForm((f) => ({ ...f, full_name: e.target.value }))}
            />
          </div>
          <div>
            <Label htmlFor="specialty">Especialidade</Label>
            <Input
              id="specialty"
              value={form.specialty}
              onChange={(e) => setForm((f) => ({ ...f, specialty: e.target.value }))}
            />
          </div>
          <div>
            <Label htmlFor="crm">CRM</Label>
            <Input id="crm" value={form.crm} onChange={(e) => setForm((f) => ({ ...f, crm: e.target.value }))} />
          </div>
          <div>
            <Label htmlFor="rqe">RQE (opcional)</Label>
            <Input
              id="rqe"
              maxLength={60}
              placeholder="Ex.: 12345 / 67890"
              value={form.rqe}
              onChange={(e) => setForm((f) => ({ ...f, rqe: e.target.value }))}
            />
          </div>
          <div>
            <Label htmlFor="phone">Telefone de contato</Label>
            <Input id="phone" value={form.phone} onChange={(e) => setForm((f) => ({ ...f, phone: e.target.value }))} />
          </div>
          {showBilling && (
            <>
              <div>
                <Label htmlFor="crm_uf">UF do CRM</Label>
                <Select value={form.crm_uf} onValueChange={(v) => setForm((f) => ({ ...f, crm_uf: v ?? '' }))}>
                  <SelectTrigger id="crm_uf">
                    <SelectValue placeholder="Selecione" />
                  </SelectTrigger>
                  <SelectContent>
                    {BRAZIL_UFS.map((uf) => (
                      <SelectItem key={uf} value={uf}>
                        {uf}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label htmlFor="cbo_code">CBO (faturamento TISS)</Label>
                <Input
                  id="cbo_code"
                  inputMode="numeric"
                  maxLength={6}
                  placeholder="Ex.: 225125 — clínico geral"
                  value={form.cbo_code}
                  onChange={(e) => setForm((f) => ({ ...f, cbo_code: e.target.value.replace(/\D/g, '') }))}
                />
              </div>
            </>
          )}
        </div>
        <div className="mt-4 flex items-center gap-3">
          <Button
            onClick={save}
            disabled={saving}
            className="bg-[var(--cyan)] text-[var(--navy-dark)] hover:bg-[var(--cyan-dark)]"
          >
            {saving ? 'Salvando...' : 'Salvar perfil'}
          </Button>
          {saved && <span className="text-xs text-green-600">Salvo com sucesso.</span>}
          {error && <span className="text-xs text-red-600">{friendlyErrorMessage(error, "Não foi possível salvar esta alteração. Tente novamente.")}</span>}
        </div>
      </div>

      {showTranscriptions && (
        <TranscriptionVocabularyCard
          initialKeywords={initialProfile.transcription_keywords}
          specialty={form.specialty}
        />
      )}

      {canManageIntegrations && (
      <>
      <MetaIntegrationsCard
        whatsapp={{
          connected: whatsappConnected,
          coexistence: whatsappCoexistence,
          number: workspace.whatsappNumber,
          configured: metaConfigured,
          appId: metaAppId,
          configId: metaConfigId,
        }}
        ads={metaAds}
      />

      <ProdoctorCard />

      <Link
        href="/configuracoes/bot"
        className="flex items-center justify-between rounded-xl border border-[var(--navy-06)] bg-white p-6 shadow-[var(--shadow-sm)] transition-colors hover:border-[var(--cyan)]"
      >
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-medium text-gray-900">Configurações da Clara (Chatbot)</h2>
            <span className="text-xs font-normal text-gray-400">Personalidade e FAQ</span>
          </div>
          <p className="mt-0.5 text-xs text-gray-400">
            Mensagens, tom de voz, políticas, FAQ e transferência para humano.
          </p>
        </div>
        <ArrowRight className="h-4 w-4 shrink-0 text-gray-400" />
      </Link>

      <Link
        href="/configuracoes/servicos"
        className="flex items-center justify-between rounded-xl border border-[var(--navy-06)] bg-white p-6 shadow-[var(--shadow-sm)] transition-colors hover:border-[var(--cyan)]"
      >
        <div>
          <h2 className="text-sm font-medium text-gray-900">Serviços</h2>
          <p className="mt-0.5 text-xs text-gray-400">
            Procedimentos e preços por unidade, formas de pagamento e preparo de exames.
          </p>
        </div>
        <ArrowRight className="h-4 w-4 shrink-0 text-gray-400" />
      </Link>

      <div className="rounded-xl border border-[var(--navy-06)] bg-white p-6 shadow-[var(--shadow-sm)]">
        <h2 className="text-sm font-medium text-gray-900">Google Agenda</h2>
        <p className="mt-0.5 text-xs text-gray-400">
          Uma conexão para toda a conta — fonte de verdade da disponibilidade real. Cada unidade
          usa um calendário dentro dessa conta.
        </p>
        <Separator className="my-4" />
        <GoogleConnectButton isConnected={google.connected} googleEmail={google.email} />

        {google.connected && workspaceCalendars.length > 0 && (
          <>
            <Separator className="my-4" />
            <WorkspaceCalendarMap workspaces={workspaceCalendars} />
          </>
        )}
      </div>
      </>
      )}

      <Link
        href="/locais"
        className="flex items-center justify-between rounded-xl border border-[var(--navy-06)] bg-white p-6 shadow-[var(--shadow-sm)] transition-colors hover:border-[var(--cyan)]"
      >
        <div>
          <h2 className="text-sm font-medium text-gray-900">Meus locais e expediente</h2>
          <p className="mt-0.5 text-xs text-gray-400">Dados das unidades, horários de atendimento presencial e dias bloqueados.</p>
        </div>
        <ArrowRight className="h-4 w-4 shrink-0 text-gray-400" />
      </Link>

      {isOwner && showRevenueCycle && (
        <Link
          href="/configuracoes/receita"
          className="flex items-center justify-between rounded-xl border border-[var(--navy-06)] bg-white p-6 shadow-[var(--shadow-sm)] transition-colors hover:border-[var(--cyan)]"
        >
          <div>
            <h2 className="text-sm font-medium text-gray-900">Receita</h2>
            <p className="mt-0.5 text-xs text-gray-400">
              Preferências do fechamento diário.
            </p>
          </div>
          <ArrowRight className="h-4 w-4 shrink-0 text-gray-400" />
        </Link>
      )}

      {canManageIntegrations && (
        <Link
          href="/configuracoes/convenios"
          className="flex items-center justify-between rounded-xl border border-[var(--navy-06)] bg-white p-6 shadow-[var(--shadow-sm)] transition-colors hover:border-[var(--cyan)]"
        >
          <div>
            <h2 className="text-sm font-medium text-gray-900">Convênios</h2>
            <p className="mt-0.5 text-xs text-gray-400">
              {showBilling
                ? 'Operadoras, tabela TUSS, horário dos lotes e dados do prestador para o faturamento TISS.'
                : 'Convênios aceitos e atendimento particular — a Clara informa ao paciente.'}
            </p>
          </div>
          <ArrowRight className="h-4 w-4 shrink-0 text-gray-400" />
        </Link>
      )}

      {isOwner && (
        <Link
          href="/configuracoes/equipe"
          className="flex items-center justify-between rounded-xl border border-[var(--navy-06)] bg-white p-6 shadow-[var(--shadow-sm)] transition-colors hover:border-[var(--cyan)]"
        >
          <div>
            <h2 className="text-sm font-medium text-gray-900">Equipe</h2>
            <p className="mt-0.5 text-xs text-gray-400">
              Convide pessoas e controle quais módulos cada uma pode ver.
            </p>
          </div>
          <ArrowRight className="h-4 w-4 shrink-0 text-gray-400" />
        </Link>
      )}
    </div>
  )
}
