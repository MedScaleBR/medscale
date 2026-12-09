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
import type { AppointmentType, AppointmentStatus, BillingType } from '@/types/database'
import { UNDEFINED_TYPE_LABEL } from '@/lib/appointment-type'
import { PRODOCTOR_READONLY_ERROR } from '@/lib/prodoctor/readonly'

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
  /** Consulta espelhada do ProDoctor: paciente, horário e status só mudam lá. */
  prodoctor_readonly?: boolean
}

export interface ModalWorkspaceOption {
  id: string
  name: string
  // O que a unidade aceita (tela de Convênios). Ausente = sem restrição.
  accepts_private?: boolean
  insurer_ids?: string[]
  health_plans?: string[]
}

interface AppointmentModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  initialValues?: Partial<AppointmentFormValues>
  workspaces?: ModalWorkspaceOption[]
  onSave: (values: AppointmentFormValues) => Promise<void>
  onDelete?: () => Promise<void>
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
  onDelete?: () => Promise<void>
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

  // Só o que a unidade escolhida aceita: particular e os convênios ligados a ela.
  const unit = workspaces.find((w) => w.id === values.workspace_id) ?? (workspaces.length === 1 ? workspaces[0] : undefined)
  const unitAcceptsPrivate = unit?.accepts_private ?? true
  const unitInsurers = unit?.insurer_ids
    ? billingInsurers.filter((i) => unit.insurer_ids!.includes(i.id))
    : billingInsurers
  const unitHealthPlans = unit?.health_plans ?? healthPlans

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

      <div className="space-y-3">
          {showUnitPicker && (
            <div>
              <Label>Unidade</Label>
              <Select
                value={values.workspace_id ?? ''}
                onValueChange={(id) =>
                  id && setValues((v) => ({ ...v, workspace_id: id, procedure_id: null, price: '' }))
                }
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
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Duração (min)</Label>
              <Input
                type="number"
                value={values.duration_min}
                disabled={readonly}
                onChange={(e) => setValues((v) => ({ ...v, duration_min: Number(e.target.value) }))}
              />
            </div>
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
          <div>
            <Label>Status</Label>
            <Select
              value={values.status}
              disabled={readonly}
              onValueChange={(s) => setValues((v) => ({ ...v, status: s as AppointmentStatus }))}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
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
            </Select>
          </div>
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

        <DialogFooter className="gap-2 sm:justify-between">
          {onDelete && values.id && !readonly ? (
            <Button variant="ghost" className="text-red-600 hover:text-red-700" onClick={onDelete}>
              Cancelar consulta
            </Button>
          ) : (
            <span />
          )}
          <Button
            onClick={handleSave}
            disabled={saving || paymentBlocked}
            className="bg-[var(--cyan)] text-[var(--navy-dark)] hover:bg-[var(--cyan-dark)]"
          >
            {saving ? 'Salvando...' : 'Salvar'}
          </Button>
      </DialogFooter>
    </>
  )
}
