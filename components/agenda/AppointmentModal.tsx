'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useSession } from '@/lib/session/session-context'
import { formatBrazilianPhone } from '@/lib/phone'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { AppointmentRecordingEntry } from '@/components/transcriptions/AppointmentRecordingEntry'
import { AppointmentBillingFields, type AppointmentBillingValues } from '@/components/billing/AppointmentBillingFields'
import type { InsurerOption } from '@/components/billing/PatientInsurances'
import type { AppointmentModality, AppointmentType, AppointmentStatus, BillingType } from '@/types/database'
import { UNDEFINED_TYPE_LABEL } from '@/lib/appointment-type'
import { modalityLabel } from '@/lib/appointment-modality'
import { PRODOCTOR_READONLY_ERROR } from '@/lib/prodoctor/readonly'
import { friendlyErrorMessage } from '@/lib/friendly-errors'
import { SexField } from './SexField'
import { ProdoctorSlotPicker } from './ProdoctorSlotPicker'
import { AgendaApiError, saoPauloDay } from './api-error'

const UNDEFINED_TYPE_VALUE = 'nao_definido'

export interface CatalogProcedureOption {
  id: string
  name: string
  default_price: number
}

export interface AppointmentFormValues {
  id?: string
  /** Unidade da consulta (define o calendário Google e o catálogo de preços). */
  workspace_id?: string
  patient_id?: string | null
  patient_name: string
  patient_phone: string
  scheduled_at: string // datetime-local value
  duration_min: number
  type: AppointmentType | null
  status: AppointmentStatus
  notes: string
  price: string
  procedure_id: string | null
  /** Convênio atendido, ou null = particular. */
  health_plan: string | null
  /**
   * Faturamento TISS (módulo "billing"): null = o usuário não mexeu no
   * atendimento (consulta antiga com health_plan em texto livre continua
   * intacta); 'convenio' vem com `billing` preenchido.
   */
  billing_type?: BillingType | null
  billing?: AppointmentBillingValues | null
  /** Consulta espelhada do ProDoctor: paciente e horário só mudam lá; a presença muda aqui. */
  prodoctor_readonly?: boolean
  /** Só exibição: quem define é a Clara, ao marcar. */
  modality?: AppointmentModality | null
  /** Nova consulta numa unidade com ProDoctor: é marcada lá (scheduled_at vira o ISO do horário livre). */
  prodoctor?: boolean
  /** AAAA-MM-DD. Obrigatório para marcar no ProDoctor. */
  birth_date?: string
  /** Obrigatório para marcar no ProDoctor (o cadastro de lá exige). */
  sex?: string
}

export interface ModalWorkspaceOption {
  id: string
  name: string
  // O que a unidade aceita (tela de Convênios). Ausente = sem restrição.
  accepts_private?: boolean
  insurer_ids?: string[]
  health_plans?: string[]
  uses_prodoctor?: boolean
}

interface AppointmentModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  initialValues?: Partial<AppointmentFormValues>
  workspaces?: ModalWorkspaceOption[]
  onSave: (values: AppointmentFormValues) => Promise<void>
  onDelete?: (opts?: { localOnly?: boolean }) => Promise<void>
  showTranscriptions?: boolean
  procedures?: CatalogProcedureOption[]
  healthPlans?: string[]
  /** Operadoras ativas (módulo "billing"). Com pelo menos uma, substituem healthPlans. */
  billingInsurers?: InsurerOption[]
}

const EMPTY: AppointmentFormValues = {
  patient_name: '',
  patient_phone: '',
  scheduled_at: '',
  duration_min: 30,
  type: 'consulta',
  status: 'agendado',
  notes: '',
  price: '',
  procedure_id: null,
  health_plan: null,
}

const NO_PROCEDURE = '__none__'

// Presença que a equipe registra numa consulta do ProDoctor (fica só na MedScale).
const PRODOCTOR_PRESENCE = ['confirmado', 'realizado', 'no_show'] as const
const STATUS_LABELS: Record<string, string> = {
  agendado: 'Agendado',
  confirmado: 'Confirmado',
  realizado: 'Realizado',
  cancelado: 'Cancelado',
  no_show: 'No-show',
}
const PRODOCTOR_BOOK_FALLBACK = 'Não foi possível marcar no ProDoctor. Confira a agenda de lá antes de tentar de novo.'
const PRODOCTOR_CANCEL_FALLBACK = 'Não foi possível cancelar no ProDoctor agora. Tente de novo ou cancele direto por lá.'
const PRODOCTOR_MISMATCH_FALLBACK = 'No ProDoctor, esse horário está vazio ou com outro paciente. Cancelar só aqui na MedScale?'

/** Dia (São Paulo) para buscar horários: o clicado no calendário, nunca antes de hoje. */
function initialProdoctorDay(scheduledAt: string | undefined): string {
  const today = saoPauloDay(new Date())
  if (!scheduledAt) return today
  const clicked = new Date(scheduledAt)
  if (Number.isNaN(clicked.getTime())) return today
  const day = saoPauloDay(clicked)
  return day < today ? today : day
}
const PARTICULAR = '__particular__'
const LEGACY_PLAN = '__legacy_plan__'

export function AppointmentModal({
  open,
  onOpenChange,
  initialValues,
  workspaces,
  onSave,
  onDelete,
  showTranscriptions,
  procedures,
  healthPlans,
  billingInsurers,
}: AppointmentModalProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        {open && (
          <AppointmentForm
            key={initialValues?.id ?? 'new'}
            initialValues={initialValues}
            workspaces={workspaces ?? []}
            onSave={onSave}
            onDelete={onDelete}
            onOpenChange={onOpenChange}
            showTranscriptions={showTranscriptions}
            procedures={procedures ?? []}
            healthPlans={healthPlans ?? []}
            billingInsurers={billingInsurers ?? []}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

interface AppointmentFormProps {
  initialValues?: Partial<AppointmentFormValues>
  workspaces: ModalWorkspaceOption[]
  onSave: (values: AppointmentFormValues) => Promise<void>
  onDelete?: (opts?: { localOnly?: boolean }) => Promise<void>
  onOpenChange: (open: boolean) => void
  showTranscriptions?: boolean
  procedures: CatalogProcedureOption[]
  healthPlans: string[]
  billingInsurers: InsurerOption[]
}

function AppointmentForm({ initialValues, workspaces, onSave, onDelete, onOpenChange, showTranscriptions, procedures, healthPlans, billingInsurers }: AppointmentFormProps) {
  const [values, setValues] = useState<AppointmentFormValues>({ ...EMPTY, ...initialValues })
  const [saving, setSaving] = useState(false)
  const { role } = useSession()
  const canRequestAuthorization = role === 'owner' || role === 'admin'
  const isConvenio = values.health_plan != null
  const showUnitPicker = workspaces.length > 1
  const billingMode = billingInsurers.length > 0
  const readonly = Boolean(values.prodoctor_readonly)
  const readonlyCancelled = readonly && initialValues?.status === 'cancelado'
  const [formError, setFormError] = useState<string | null>(null)

  // Nova consulta em unidade com ProDoctor: data + horário livre de lá.
  const [pdDate, setPdDate] = useState(() => initialProdoctorDay(initialValues?.scheduled_at))
  const [pdStart, setPdStart] = useState<string | null>(null)
  const [pdReload, setPdReload] = useState(0)
  // Horário clicado no calendário: escolhido sozinho só na primeira busca, se estiver livre.
  const [pdPreferred, setPdPreferred] = useState<number | null>(() =>
    initialValues?.scheduled_at ? new Date(initialValues.scheduled_at).getTime() : null,
  )
  const [cancelStep, setCancelStep] = useState<null | 'confirm' | 'mismatch'>(null)
  const [cancelling, setCancelling] = useState(false)

  // Só o que a unidade escolhida aceita: particular e os convênios ligados a ela.
  const unit = workspaces.find((w) => w.id === values.workspace_id) ?? (workspaces.length === 1 ? workspaces[0] : undefined)
  const unitAcceptsPrivate = unit?.accepts_private ?? true
  const unitInsurers = unit?.insurer_ids
    ? billingInsurers.filter((i) => unit.insurer_ids!.includes(i.id))
    : billingInsurers
  const unitHealthPlans = unit?.health_plans ?? healthPlans
  const prodoctorNew = !values.id && Boolean(unit?.uses_prodoctor)

  // Modo faturamento: o "Atendimento" lista as operadoras cadastradas.
  const billingChoice = values.billing?.insurer_id ?? (values.health_plan ? LEGACY_PLAN : PARTICULAR)
  const billingLabels: Record<string, string> = {
    [PARTICULAR]: 'Particular',
    ...(values.health_plan && !values.billing ? { [LEGACY_PLAN]: values.health_plan } : {}),
    ...Object.fromEntries(billingInsurers.map((i) => [i.id, i.name])),
  }
  // Escolha atual que a unidade não aceita (ex.: trocou de unidade depois de escolher).
  const paymentProblem = !unit
    ? null
    : billingMode
      ? billingChoice === PARTICULAR
        ? unitAcceptsPrivate ? null : `A unidade ${unit.name} não atende particular. Escolha um convênio.`
        : billingChoice !== LEGACY_PLAN && !unitInsurers.some((i) => i.id === billingChoice)
          ? `A unidade ${unit.name} não aceita este convênio.`
          : null
      : values.health_plan == null
        ? unitAcceptsPrivate ? null : `A unidade ${unit.name} não atende particular. Escolha um convênio.`
        : healthPlans.includes(values.health_plan) && !unitHealthPlans.includes(values.health_plan)
          ? `A unidade ${unit.name} não aceita este convênio.`
          : null
  const onBillingChoice = (choice: string | null) => {
    if (!choice || choice === LEGACY_PLAN) return
    if (choice === PARTICULAR) {
      setValues((v) => ({ ...v, billing_type: 'particular', billing: null, health_plan: null }))
      return
    }
    const insurer = billingInsurers.find((i) => i.id === choice)
    setValues((v) => ({
      ...v,
      billing_type: 'convenio',
      billing: {
        insurer_id: choice,
        patient_insurance_id: null,
        insurer_procedure_id: null,
        authorization_number: v.billing?.authorization_number ?? '',
        authorization_date: v.billing?.authorization_date ?? '',
      },
      // Convênio fica fora do ciclo de receita, como o health_plan de sempre.
      health_plan: insurer?.name ?? null,
      price: '',
      procedure_id: null,
    }))
  }

  const onHealthPlanChange = (choice: string | null) => {
    if (!choice || choice === PARTICULAR) {
      setValues((v) => ({ ...v, health_plan: null }))
      return
    }
    // Consulta por convênio não entra no ciclo de receita — zera valor e
    // procedimento.
    setValues((v) => ({ ...v, health_plan: choice, price: '', procedure_id: null }))
  }

  const onProcedureChange = (id: string | null) => {
    if (!id || id === NO_PROCEDURE) {
      setValues((v) => ({ ...v, procedure_id: null }))
      return
    }
    const proc = procedures.find((p) => p.id === id)
    setValues((v) => ({
      ...v,
      procedure_id: id,
      // Preenche o valor com o preço de tabela; o usuário ainda pode ajustar.
      price: proc ? String(proc.default_price) : v.price,
    }))
  }

  // Consulta já existente só é barrada se a forma de atendimento mudou (a API faz o mesmo).
  const paymentChanged =
    !values.id ||
    (values.billing?.insurer_id ?? null) !== (initialValues?.billing?.insurer_id ?? null) ||
    (values.health_plan ?? null) !== (initialValues?.health_plan ?? null)
  const paymentBlocked = paymentProblem !== null && paymentChanged

  const handleSave = async () => {
    if (prodoctorNew) return handleProdoctorBook()
    if (!values.patient_name || !values.patient_phone || !values.scheduled_at) return
    if (paymentBlocked) return
    setSaving(true)
    try {
      await onSave(values)
      onOpenChange(false)
    } catch {
      // erro já é mostrado pelo AgendaClient — modal fica aberto pro usuário tentar de novo
    } finally {
      setSaving(false)
    }
  }

  const handleProdoctorBook = async () => {
    if (!values.patient_name || !values.patient_phone || !values.birth_date || !values.sex || !pdStart) return
    if (paymentBlocked || saving) return
    setSaving(true)
    setFormError(null)
    try {
      await onSave({ ...values, prodoctor: true, scheduled_at: pdStart, duration_min: 30, status: 'agendado' })
      onOpenChange(false)
    } catch (err) {
      setFormError(friendlyErrorMessage(err, PRODOCTOR_BOOK_FALLBACK))
      // Horário ocupado lá: recarrega os livres e mantém o resto do formulário.
      if (err instanceof AgendaApiError && err.status === 409) {
        setPdStart(null)
        setPdPreferred(null)
        setPdReload((n) => n + 1)
      }
    } finally {
      setSaving(false)
    }
  }

  const handleProdoctorCancel = async (localOnly: boolean) => {
    if (!onDelete || cancelling) return
    setCancelling(true)
    setFormError(null)
    try {
      await onDelete(localOnly ? { localOnly: true } : undefined)
    } catch (err) {
      if (err instanceof AgendaApiError && err.code === 'prodoctor_mismatch') {
        setCancelStep('mismatch')
      } else {
        setCancelStep(null)
        setFormError(friendlyErrorMessage(err, PRODOCTOR_CANCEL_FALLBACK))
      }
    } finally {
      setCancelling(false)
    }
  }

  const todaySaoPaulo = saoPauloDay(new Date())

  return (
    <>
      <DialogHeader>
        <DialogTitle>{values.id ? 'Editar consulta' : 'Nova consulta'}</DialogTitle>
      </DialogHeader>

      {showTranscriptions && values.id && values.patient_name && values.patient_phone && (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-[var(--navy-06)] bg-[var(--navy-06)]/20 p-3">
          <span className="text-xs text-gray-500">Transcrição da consulta</span>
          <AppointmentRecordingEntry
            appointmentId={values.id}
            patientId={values.patient_id ?? null}
            patientName={values.patient_name}
            patientPhone={values.patient_phone}
          />
        </div>
      )}

      {readonly && <p className="text-sm text-gray-500">{PRODOCTOR_READONLY_ERROR}</p>}
      {values.id && modalityLabel(values.modality) && (
        <p className="text-sm text-gray-700">Modalidade: {modalityLabel(values.modality)}</p>
      )}
      {prodoctorNew && (
        <p className="rounded-lg bg-[var(--cyan-10)] p-3 text-sm text-[var(--navy-dark)]">
          Esta unidade usa o ProDoctor. A consulta será marcada direto lá.
        </p>
      )}

      <div className="space-y-3">
          {showUnitPicker && (
            <div>
              <Label>Unidade</Label>
              <Select
                value={values.workspace_id ?? ''}
                onValueChange={(id) => {
                  if (!id) return
                  setValues((v) => ({ ...v, workspace_id: id, procedure_id: null, price: '' }))
                  setPdStart(null)
                  setPdPreferred(null)
                  setFormError(null)
                }}
                disabled={Boolean(values.id)}
              >
                <SelectTrigger>
                  <SelectValue placeholder="Selecione a unidade">
                    {(id) => workspaces.find((w) => w.id === id)?.name ?? 'Selecione a unidade'}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {workspaces.map((w) => (
                    <SelectItem key={w.id} value={w.id}>
                      {w.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {values.id && (
                <p className="mt-1 text-xs text-gray-400">
                  A unidade de uma consulta já criada não pode ser alterada aqui.
                </p>
              )}
            </div>
          )}
          <div>
            <Label htmlFor="patient_name">Nome do paciente</Label>
            <Input
              id="patient_name"
              value={values.patient_name}
              disabled={readonly}
              onChange={(e) => setValues((v) => ({ ...v, patient_name: e.target.value }))}
            />
          </div>
          <div>
            <Label htmlFor="patient_phone">Telefone com DDD</Label>
            <Input
              id="patient_phone"
              type="tel"
              placeholder="(11) 99999-9999"
              value={formatBrazilianPhone(values.patient_phone)}
              disabled={readonly}
              onChange={(e) => setValues((v) => ({ ...v, patient_phone: e.target.value }))}
            />
          </div>
          {prodoctorNew ? (
            <>
              <div>
                <Label htmlFor="birth_date">Data de nascimento</Label>
                <Input
                  id="birth_date"
                  type="date"
                  required
                  max={todaySaoPaulo}
                  value={values.birth_date ?? ''}
                  onChange={(e) => setValues((v) => ({ ...v, birth_date: e.target.value }))}
                />
              </div>
              <SexField id="patient_sex" value={values.sex ?? ''} onChange={(sex) => setValues((v) => ({ ...v, sex }))} />
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label htmlFor="prodoctor_date">Data</Label>
                  <Input
                    id="prodoctor_date"
                    type="date"
                    min={todaySaoPaulo}
                    value={pdDate}
                    onChange={(e) => {
                      if (!e.target.value) return
                      setPdDate(e.target.value)
                      setPdStart(null)
                      setPdPreferred(null)
                      setFormError(null)
                    }}
                  />
                </div>
                <ProdoctorSlotPicker
                  workspaceId={unit?.id ?? values.workspace_id ?? null}
                  date={pdDate}
                  value={pdStart}
                  onChange={setPdStart}
                  reloadKey={pdReload}
                  preferredStart={pdPreferred}
                />
              </div>
              <p className="text-xs text-gray-400">Duração: 30 minutos.</p>
            </>
          ) : (
            <div>
              <Label htmlFor="scheduled_at">Data e hora</Label>
              <Input
                id="scheduled_at"
                type="datetime-local"
                value={values.scheduled_at}
                disabled={readonly}
                onChange={(e) => setValues((v) => ({ ...v, scheduled_at: e.target.value }))}
              />
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            {!prodoctorNew && (
              <div>
                <Label>Duração (min)</Label>
                <Input
                  type="number"
                  value={values.duration_min}
                  disabled={readonly}
                  onChange={(e) => setValues((v) => ({ ...v, duration_min: Number(e.target.value) }))}
                />
              </div>
            )}
            <div>
              <Label>Tipo</Label>
              <Select
                value={values.type ?? UNDEFINED_TYPE_VALUE}
                onValueChange={(t) => setValues((v) => ({ ...v, type: t === UNDEFINED_TYPE_VALUE ? null : (t as AppointmentType) }))}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="consulta">Consulta</SelectItem>
                  <SelectItem value="retorno">Retorno</SelectItem>
                  <SelectItem value="avaliacao">Avaliação</SelectItem>
                  <SelectItem value="procedimento">Procedimento</SelectItem>
                  <SelectItem value="outro">Outro</SelectItem>
                  {/* Só aparece quando a Clara não conseguiu identificar o tipo. */}
                  {values.type === null && <SelectItem value={UNDEFINED_TYPE_VALUE}>{UNDEFINED_TYPE_LABEL}</SelectItem>}
                </SelectContent>
              </Select>
            </div>
          </div>
          {billingMode && (
            <div className="space-y-2">
              <div>
                <Label>Atendimento</Label>
                <Select items={billingLabels} value={billingChoice} onValueChange={onBillingChoice}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(unitAcceptsPrivate || billingChoice === PARTICULAR) && (
                      <SelectItem value={PARTICULAR}>Particular</SelectItem>
                    )}
                    {billingChoice === LEGACY_PLAN && (
                      <SelectItem value={LEGACY_PLAN}>{values.health_plan}</SelectItem>
                    )}
                    {billingInsurers
                      .filter((i) => i.id === billingChoice || unitInsurers.some((u) => u.id === i.id))
                      .map((i) => (
                      <SelectItem key={i.id} value={i.id}>
                        {i.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {isConvenio && (
                  <p className="mt-1 text-xs text-gray-400">
                    Consulta por convênio — não entra no ciclo de receita. Ao ser realizada, gera a guia TISS.
                  </p>
                )}
              </div>
              {values.billing && (
                <AppointmentBillingFields
                  patientId={values.patient_id ?? null}
                  insurers={billingInsurers}
                  value={values.billing}
                  // Mexer em carteirinha/TUSS/autorização também precisa ir no PATCH.
                  onChange={(billing) => setValues((v) => ({ ...v, billing, billing_type: 'convenio' }))}
                />
              )}
              {canRequestAuthorization && values.id && values.patient_id && values.billing?.insurer_id && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <span className="text-xs text-gray-400">Solicitar autorização:</span>
                  <Link
                    href={`/faturamento?tab=autorizacoes&nova=sp_sadt_request&appointment_id=${values.id}`}
                    className="text-xs text-[var(--cyan-dark)] underline"
                  >
                    SP/SADT
                  </Link>
                  <Link
                    href={`/faturamento?tab=autorizacoes&nova=hospitalization_request&appointment_id=${values.id}`}
                    className="text-xs text-[var(--cyan-dark)] underline"
                  >
                    Internação
                  </Link>
                  <span className="basis-full text-xs text-gray-400">Usa os dados já salvos do agendamento.</span>
                </div>
              )}
            </div>
          )}
          {!billingMode && healthPlans.length > 0 && (
            <div>
              <Label>Atendimento</Label>
              <Select value={values.health_plan ?? PARTICULAR} onValueChange={onHealthPlanChange}>
                <SelectTrigger>
                  <SelectValue placeholder="Particular">
                    {(v) => (!v || v === PARTICULAR ? 'Particular' : String(v))}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {(unitAcceptsPrivate || values.health_plan == null) && (
                    <SelectItem value={PARTICULAR}>Particular</SelectItem>
                  )}
                  {healthPlans
                    .filter((plan) => plan === values.health_plan || unitHealthPlans.includes(plan))
                    .map((plan) => (
                    <SelectItem key={plan} value={plan}>
                      {plan}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {isConvenio && (
                <p className="mt-1 text-xs text-gray-400">
                  Consulta por convênio — não entra no ciclo de receita.
                </p>
              )}
            </div>
          )}
          {!isConvenio && procedures.length > 0 && (
            <div>
              <Label>Procedimento</Label>
              <Select value={values.procedure_id ?? NO_PROCEDURE} onValueChange={onProcedureChange}>
                <SelectTrigger>
                  {/* base-ui renderiza o value cru (id / "__none__") sem uma
                      função aqui pra resolver o rótulo do item selecionado. */}
                  <SelectValue placeholder="Sem procedimento">
                    {(id) =>
                      !id || id === NO_PROCEDURE
                        ? 'Sem procedimento'
                        : (procedures.find((p) => p.id === id)?.name ?? 'Sem procedimento')
                    }
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NO_PROCEDURE}>Sem procedimento</SelectItem>
                  {procedures.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.name} — R${p.default_price.toFixed(0)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          {!isConvenio && (
            <div>
              <Label htmlFor="price">Valor (R$)</Label>
              <Input
                id="price"
                type="number"
                min={0}
                placeholder="Opcional — usado no ciclo de receita"
                value={values.price}
                onChange={(e) => setValues((v) => ({ ...v, price: e.target.value }))}
              />
            </div>
          )}
          {!prodoctorNew && (
            <div>
              <Label>Status</Label>
              <Select
                value={values.status}
                disabled={readonlyCancelled}
                onValueChange={(st) => setValues((v) => ({ ...v, status: st as AppointmentStatus }))}
              >
                <SelectTrigger>
                  <SelectValue>{(st) => STATUS_LABELS[String(st)] ?? (st === 'pendente_confirmacao_externa' ? 'Aguardando clínica' : String(st))}</SelectValue>
                </SelectTrigger>
                {readonly ? (
                  // Consulta do ProDoctor: só a presença; cancelar é pelo botão (desmarca lá).
                  <SelectContent>
                    {!(PRODOCTOR_PRESENCE as readonly string[]).includes(initialValues?.status ?? '') && initialValues?.status && (
                      <SelectItem value={initialValues.status}>{STATUS_LABELS[initialValues.status] ?? initialValues.status}</SelectItem>
                    )}
                    {PRODOCTOR_PRESENCE.map((st) => (
                      <SelectItem key={st} value={st}>
                        {STATUS_LABELS[st]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                ) : (
                  <SelectContent>
                    {initialValues?.status === 'pendente_confirmacao_externa' && (
                      <SelectItem value="pendente_confirmacao_externa">Aguardando clínica</SelectItem>
                    )}
                    <SelectItem value="agendado">Agendado</SelectItem>
                    <SelectItem value="confirmado">Confirmado</SelectItem>
                    <SelectItem value="realizado">Realizado</SelectItem>
                    <SelectItem value="cancelado">Cancelado</SelectItem>
                    <SelectItem value="no_show">No-show</SelectItem>
                  </SelectContent>
                )}
              </Select>
            </div>
          )}
          <div>
            <Label htmlFor="notes">Observações</Label>
            <Textarea
              id="notes"
              value={values.notes}
              onChange={(e) => setValues((v) => ({ ...v, notes: e.target.value }))}
            />
          </div>
        </div>

        {paymentBlocked && <p className="mt-3 text-xs text-red-600">{paymentProblem}</p>}
        {formError && <p className="mt-3 text-sm text-red-600">{formError}</p>}

        {readonly && cancelStep && (
          <div className="mt-3 space-y-2 rounded-lg border border-red-200 bg-red-50 p-3">
            <p className="text-sm text-red-700">
              {cancelStep === 'confirm'
                ? 'Isso também desmarca no ProDoctor.'
                : PRODOCTOR_MISMATCH_FALLBACK}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={cancelling}
                onClick={() => setCancelStep(null)}
              >
                Voltar
              </Button>
              <Button
                type="button"
                size="sm"
                className="bg-red-600 text-white hover:bg-red-700"
                disabled={cancelling}
                onClick={() => handleProdoctorCancel(cancelStep === 'mismatch')}
              >
                {cancelling
                  ? 'Cancelando...'
                  : cancelStep === 'confirm'
                    ? 'Cancelar consulta'
                    : 'Cancelar só aqui'}
              </Button>
            </div>
          </div>
        )}

        <DialogFooter className="gap-2 sm:justify-between">
          {onDelete && values.id && !readonly ? (
            <Button
              variant="ghost"
              className="text-red-600 hover:text-red-700"
              onClick={() => onDelete().catch(() => {
                // erro já é mostrado pelo AgendaClient — modal fica aberto
              })}
            >
              Cancelar consulta
            </Button>
          ) : onDelete && values.id && readonly && !readonlyCancelled ? (
            <Button
              variant="ghost"
              className="text-red-600 hover:text-red-700"
              disabled={cancelling || cancelStep !== null}
              onClick={() => {
                setFormError(null)
                setCancelStep('confirm')
              }}
            >
              Cancelar consulta
            </Button>
          ) : (
            <span />
          )}
          <Button
            onClick={handleSave}
            disabled={
              saving ||
              paymentBlocked ||
              readonlyCancelled ||
              (prodoctorNew && (!pdStart || !values.birth_date || !values.sex || !values.patient_name || !values.patient_phone))
            }
            className="bg-[var(--cyan)] text-[var(--navy-dark)] hover:bg-[var(--cyan-dark)]"
          >
            {prodoctorNew
              ? saving ? 'Marcando no ProDoctor...' : 'Marcar no ProDoctor'
              : saving ? 'Salvando...' : 'Salvar'}
          </Button>
      </DialogFooter>
    </>
  )
}
