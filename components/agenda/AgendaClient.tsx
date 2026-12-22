'use client'

import { useState } from 'react'
import { CalendarView } from './CalendarView'
import { useAnalyticsBase } from '@/lib/session/session-context'
import { trackAppointmentCreatedManual, trackAppointmentStatusChanged } from '@/lib/analytics/posthog'
import type { AppointmentFormValues, CatalogProcedureOption } from './AppointmentModal'
import type { InsurerOption } from '@/components/billing/PatientInsurances'
import type { Database } from '@/types/database'
import type { BusyBlock } from '@/lib/google/reconcile'
import { friendlyErrorMessage } from '@/lib/friendly-errors'
import { AgendaApiError } from './api-error'
import type { ProdoctorAgendaEventView, ProdoctorSyncInfo } from '@/lib/prodoctor/agenda-view'

type Appointment = Database['public']['Tables']['appointments']['Row']

export interface WorkspaceOption {
  id: string
  name: string
  // O que a unidade aceita (tela de Convênios). Ausente = sem restrição.
  accepts_private?: boolean
  insurer_ids?: string[]
  health_plans?: string[]
  /** Unidade com ProDoctor ligado: nova consulta é marcada lá. */
  uses_prodoctor?: boolean
}

function workspaceHeader(workspaceId: string | null | undefined): Record<string, string> {
  return workspaceId ? { 'x-workspace-id': workspaceId } : {}
}

function toIso(datetimeLocal: string) {
  return new Date(datetimeLocal).toISOString()
}

// Campos de faturamento TISS — só vão no corpo quando o usuário escolheu o
// atendimento no modo faturamento (billing_type != null). Sem isso a rota
// segue o caminho antigo do health_plan em texto livre.
function billingBody(values: AppointmentFormValues) {
  if (!values.billing_type) return {}
  if (values.billing_type === 'particular' || !values.billing) return { billing_type: 'particular' }
  return {
    billing_type: 'convenio',
    insurer_id: values.billing.insurer_id,
    patient_insurance_id: values.billing.patient_insurance_id,
    insurer_procedure_id: values.billing.insurer_procedure_id,
    authorization_number: values.billing.authorization_number || null,
    authorization_date: values.billing.authorization_date || null,
  }
}

export function AgendaClient({
  initialAppointments,
  initialBusyBlocks,
  workspaces,
  activeWorkspaceId,
  showTranscriptions,
  proceduresByWorkspace,
  healthPlans,
  billingInsurers,
  prodoctorEvents,
  prodoctorSync,
}: {
  initialAppointments: Appointment[]
  initialBusyBlocks: BusyBlock[]
  workspaces: WorkspaceOption[]
  activeWorkspaceId: string
  showTranscriptions?: boolean
  proceduresByWorkspace?: Record<string, CatalogProcedureOption[]>
  healthPlans?: string[]
  billingInsurers?: InsurerOption[]
  prodoctorEvents?: ProdoctorAgendaEventView[]
  prodoctorSync?: ProdoctorSyncInfo[]
}) {
  const [appointments, setAppointments] = useState(initialAppointments)
  const [busyBlocks] = useState(initialBusyBlocks)
  const [error, setError] = useState<string | null>(null)
  const analyticsBase = useAnalyticsBase()

  const handleCreate = async (values: AppointmentFormValues) => {
    setError(null)
    const res = await fetch('/api/appointments', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        workspace_id: values.workspace_id ?? activeWorkspaceId,
        patient_name: values.patient_name,
        patient_phone: values.patient_phone,
        scheduled_at: toIso(values.scheduled_at),
        duration_min: values.duration_min,
        type: values.type,
        status: values.status,
        notes: values.notes || null,
        price: values.price ? Number(values.price) : null,
        procedure_id: values.procedure_id || null,
        health_plan: values.health_plan || null,
        // Só usado em unidade com ProDoctor (exigido lá).
        birth_date: values.birth_date || null,
        sex: values.sex || null,
        ...billingBody(values),
      }),
    })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) {
      const message = json.error ?? 'Não foi possível criar a consulta.'
      // Unidade com ProDoctor: o modal mostra o erro e continua aberto.
      if (!values.prodoctor) setError(message)
      throw new AgendaApiError(message, res.status, json.code ?? null)
    }
    setAppointments((prev) => [...prev, json])
    trackAppointmentCreatedManual(analyticsBase)
  }

  const handleUpdate = async (id: string, values: AppointmentFormValues) => {
    setError(null)
    const prevStatus = appointments.find((a) => a.id === id)?.status
    // Consulta do ProDoctor: paciente e horário não vão no corpo (a API recusaria);
    // o status vai, para registrar a presença.
    const locked = values.prodoctor_readonly
      ? { status: values.status }
      : {
          patient_name: values.patient_name,
          patient_phone: values.patient_phone,
          scheduled_at: toIso(values.scheduled_at),
          duration_min: values.duration_min,
          status: values.status,
        }
    const res = await fetch(`/api/appointments/${id}`, {
      method: 'PATCH',
      // A agenda mostra todas as unidades; a rota procura a consulta na unidade do header.
      headers: { 'Content-Type': 'application/json', ...workspaceHeader(values.workspace_id) },
      body: JSON.stringify({
        ...locked,
        type: values.type,
        notes: values.notes || null,
        price: values.price ? Number(values.price) : null,
        procedure_id: values.procedure_id || null,
        health_plan: values.health_plan || null,
        ...billingBody(values),
      }),
    })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) {
      setError(json.error ?? 'Não foi possível atualizar a consulta.')
      throw new AgendaApiError(json.error ?? 'Não foi possível atualizar a consulta.', res.status, json.code ?? null)
    }
    setAppointments((prev) => prev.map((a) => (a.id === id ? json : a)))
    if (prevStatus && json.status && prevStatus !== json.status) {
      trackAppointmentStatusChanged({
        ...analyticsBase,
        from_status: prevStatus,
        to_status: json.status,
      })
    }
  }

  const handleDelete = async (id: string, opts?: { localOnly?: boolean }) => {
    setError(null)
    const appt = appointments.find((a) => a.id === id)
    const query = opts?.localOnly ? '?local_only=1' : ''
    const res = await fetch(`/api/appointments/${id}${query}`, {
      method: 'DELETE',
      headers: workspaceHeader(appt?.workspace_id),
    })
    if (!res.ok) {
      const json = await res.json().catch(() => ({}))
      const message = json.error ?? 'Não foi possível cancelar a consulta.'
      // Consulta do ProDoctor: o modal mostra o erro (ou a pergunta do mismatch).
      if (appt?.prodoctor_paciente_codigo == null) setError(message)
      throw new AgendaApiError(message, res.status, json.code ?? null)
    }
    setAppointments((prev) => prev.map((a) => (a.id === id ? { ...a, status: 'cancelado' } : a)))
  }

  return (
    <>
      {error && <p className="mb-3 text-sm text-red-500">{friendlyErrorMessage(error, "Não foi possível salvar a alteração na agenda. Tente novamente.")}</p>}
      <CalendarView
        appointments={appointments}
        busyBlocks={busyBlocks}
        workspaces={workspaces}
        activeWorkspaceId={activeWorkspaceId}
        onCreate={handleCreate}
        onUpdate={handleUpdate}
        onDelete={handleDelete}
        showTranscriptions={showTranscriptions}
        proceduresByWorkspace={proceduresByWorkspace}
        healthPlans={healthPlans}
        billingInsurers={billingInsurers}
        prodoctorEvents={prodoctorEvents}
        prodoctorSync={prodoctorSync}
      />
    </>
  )
}
