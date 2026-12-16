import { NextRequest, NextResponse } from 'next/server'
import { normalizeBrazilianPhone } from '@/lib/phone'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { cancelEvent, deleteEvent, updateEvent } from '@/lib/google/calendar'
import { requireModule, requireWorkspaceSession } from '@/lib/session/api'
import { syncRevenueEntryToAppointmentStatus, applyAppointmentRevenue } from '@/lib/revenue/cycle'
import { resolveAppointmentBilling } from '@/lib/billing/appointments'
import { ensureGuideSafely } from '@/lib/billing/guides'
import { PENDING_EXTERNAL_STATUS, type Database } from '@/types/database'
import {
  PENDING_STATUS_FORBIDDEN_ERROR,
  PENDING_TRANSITION_FORBIDDEN_ERROR,
  isOutsourcedWorkspace,
} from '@/lib/outsourced/config'
import { confirmOutsourcedAppointment } from '@/lib/outsourced/confirm'
import { unitPaymentProblem } from '@/lib/billing/insurer-units'
import {
  PRODOCTOR_LOCKED_FIELDS,
  PRODOCTOR_READONLY_ERROR,
  getProdoctorUnitState,
} from '@/lib/prodoctor/connection'
import { PRODOCTOR_CANCELLED_ERROR, PRODOCTOR_PANEL_STATUSES } from '@/lib/prodoctor/readonly'
import {
  PRODOCTOR_CANCEL_FAILED_ERROR,
  PRODOCTOR_CANCEL_MISMATCH_QUESTION,
  PRODOCTOR_UNAVAILABLE_CANCEL_ERROR,
  cancelFromPanel,
} from '@/lib/prodoctor/panel'

// Cancelar numa unidade com ProDoctor faz 2 chamadas (até 8 s cada) antes de gravar aqui.
export const maxDuration = 60

// Unidade terceirizada: o evento no Google é só um espaço reservado, então
// cancelar apaga o evento (cancelEvent o deixaria riscado na agenda do médico).
async function removeGoogleEvent(
  supabase: Awaited<ReturnType<typeof createClient>>,
  workspaceId: string,
  eventId: string
) {
  const { data: ws } = await supabase
    .from('workspaces')
    .select('is_outsourced, external_clinic_phone')
    .eq('id', workspaceId)
    .maybeSingle()
  if (ws && isOutsourcedWorkspace(ws)) await deleteEvent(workspaceId, eventId)
  else await cancelEvent(workspaceId, eventId)
}

type AppointmentUpdate = Database['public']['Tables']['appointments']['Update']

// Google Calendar é a fonte de verdade: se a consulta tem um evento vinculado
// (gcal_event_id), a mudança precisa ser aceita lá antes de gravar no
// Supabase — antes o Google era só best-effort e uma falha silenciosa deixava
// o /agenda mostrando um estado que não batia com a agenda real do médico.
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const result = await requireWorkspaceSession(req)
  if ('error' in result) return result.error
  const { session } = result

  const supabase = await createClient()
  const body = await req.json()
  if ('patient_phone' in body) {
    const phone = normalizeBrazilianPhone(body.patient_phone)
    if (!phone) return NextResponse.json({ error: 'Informe um telefone válido com DDD.' }, { status: 400 })
    body.patient_phone = phone
  }

  // Allow-list dos campos gravaveis por esta rota — o corpo cru nunca vai para
  // .update() (workspace_id/account_id/doctor_id/source/gcal_event_id ficam de
  // fora). `body` continua sendo lido abaixo só para intenção do cliente.
  const update: AppointmentUpdate = {}
  for (const field of [
    'patient_name',
    'patient_phone',
    'scheduled_at',
    'duration_min',
    'type',
    'status',
    'notes',
    'price',
    'procedure_id',
    'procedure_name',
    'health_plan',
  ] as const) {
    if (field in body) update[field] = body[field]
  }

  const { data: current, error: fetchError } = await supabase
    .from('appointments')
    .select('*')
    .eq('id', id)
    .eq('workspace_id', session.workspaceId)
    .single()

  if (fetchError || !current) {
    return NextResponse.json({ error: fetchError?.message ?? 'Consulta não encontrada' }, { status: 404 })
  }

  // Espelho do ProDoctor: horário e paciente só mudam por lá. A presença
  // (confirmado/realizado/no_show) fica só aqui; cancelar é pelo DELETE, que
  // desmarca lá. Consulta já cancelada não muda: o horário foi liberado lá.
  if (current.prodoctor_paciente_codigo != null) {
    if (current.status === 'cancelado') {
      return NextResponse.json({ error: PRODOCTOR_CANCELLED_ERROR }, { status: 400 })
    }
    if (PRODOCTOR_LOCKED_FIELDS.some((f) => f in body)) {
      return NextResponse.json({ error: PRODOCTOR_READONLY_ERROR }, { status: 400 })
    }
    if (
      'status' in body &&
      body.status !== current.status &&
      !(PRODOCTOR_PANEL_STATUSES as readonly string[]).includes(body.status)
    ) {
      return NextResponse.json({ error: PRODOCTOR_READONLY_ERROR }, { status: 400 })
    }
  }

  // Só a Clara põe a consulta em "Aguardando clínica"; quem já está nesse
  // status pode reenviar o mesmo valor sem erro.
  if (body.status === PENDING_EXTERNAL_STATUS && current.status !== PENDING_EXTERNAL_STATUS) {
    return NextResponse.json({ error: PENDING_STATUS_FORBIDDEN_ERROR }, { status: 400 })
  }

  // Consulta aguardando a clínica parceira só sai desse status confirmando ou
  // cancelando — "agendado"/"realizado" pulariam o fluxo da clínica.
  if (
    current.status === PENDING_EXTERNAL_STATUS &&
    'status' in body &&
    ![PENDING_EXTERNAL_STATUS, 'confirmado', 'cancelado'].includes(body.status)
  ) {
    return NextResponse.json({ error: PENDING_TRANSITION_FORBIDDEN_ERROR }, { status: 400 })
  }

  // Pendente → confirmado pelo painel reusa o fluxo da clínica parceira
  // (aviso ao paciente, Google, receita): o status não vai no update normal,
  // senão o update condicional do confirm não acharia mais a consulta pendente.
  const confirmingPending = current.status === PENDING_EXTERNAL_STATUS && body.status === 'confirmado'
  if (confirmingPending) delete update.status

  // Convênio da consulta (nome de um convênio de health_insurers). Consulta por convênio
  // fica fora do ciclo de receita: limpa preço/procedimento na mesma gravação
  // e não cria entrada. body.health_plan ausente = não mexeu; '' = particular.
  // Com o módulo "billing" e body.billing_type presente, o convênio vem das
  // operadoras cadastradas e health_plan vira o nome da operadora.
  const billing = await resolveAppointmentBilling(supabase, {
    accountId: session.accountId,
    patientId: body.patient_id ?? current.patient_id ?? null,
    body,
  })
  if (!billing.ok) return NextResponse.json({ error: billing.error }, { status: 400 })
  if (billing.fields) Object.assign(update, billing.fields)

  const healthPlan: string | null = billing.fields
    ? billing.fields.health_plan
    : body.health_plan === undefined
      ? (current.health_plan ?? null)
      : typeof body.health_plan === 'string' && body.health_plan.trim()
        ? body.health_plan.trim()
        : null
  if (body.health_plan !== undefined && !billing.fields) update.health_plan = healthPlan

  // Particular e convênio só nas unidades que aceitam — conferido só quando a
  // forma de atendimento muda, para não travar a edição de consultas antigas.
  const insurerId = billing.fields ? billing.fields.insurer_id : (current.insurer_id ?? null)
  if (insurerId !== (current.insurer_id ?? null) || healthPlan !== (current.health_plan ?? null)) {
    const paymentProblem = await unitPaymentProblem(supabase, {
      accountId: session.accountId,
      workspaceId: current.workspace_id,
      insurerId,
      healthPlan,
    })
    if (paymentProblem) return NextResponse.json({ error: paymentProblem }, { status: 400 })
  }
  if (healthPlan) {
    update.price = null
    update.procedure_id = null
    update.procedure_name = null
  }

  // Ciclo de receita: se o procedimento mudou, atualiza o snapshot de nome
  // (e o preço, se não veio um explícito no body).
  if (!healthPlan && body.procedure_id !== undefined && body.procedure_id !== current.procedure_id) {
    if (body.procedure_id) {
      const { data: proc } = await supabase
        .from('procedure_catalog')
        .select('name, default_price')
        .eq('id', body.procedure_id)
        .eq('workspace_id', session.workspaceId)
        .maybeSingle()
      update.procedure_name = proc?.name ?? null
      if (proc && (body.price === undefined || body.price === null)) update.price = Number(proc.default_price)
    } else {
      update.procedure_name = null
    }
  }

  if (current.gcal_event_id) {
    const cancelling = body.status === 'cancelado' && current.status !== 'cancelado'
    const newStart = body.scheduled_at ? new Date(body.scheduled_at) : null
    const timeChanged =
      newStart !== null &&
      (newStart.getTime() !== new Date(current.scheduled_at).getTime() ||
        (body.duration_min != null && body.duration_min !== current.duration_min))
    const notesChanged = body.notes !== undefined && body.notes !== current.notes

    try {
      if (cancelling) {
        await removeGoogleEvent(supabase, session.workspaceId, current.gcal_event_id)
      } else if (timeChanged || notesChanged) {
        await updateEvent(session.workspaceId, current.gcal_event_id, {
          startTime: newStart ?? undefined,
          durationMin: body.duration_min ?? current.duration_min,
          notes: body.notes,
        })
      }
      // Só status (confirmado/realizado/no_show) ou campos que o Google não
      // rastreia (price, patient_id) — nada pra sincronizar, segue direto.
    } catch (gcalErr) {
      console.error('Google Calendar update failed:', gcalErr)
      return NextResponse.json(
        { error: 'Não foi possível atualizar o evento no Google Calendar. Nenhuma alteração foi salva.' },
        { status: 502 }
      )
    }
  }

  // Só confirmar (sem outros campos) não tem o que gravar: update vazio é pulado.
  const skipUpdate = confirmingPending && Object.keys(update).length === 0
  let data: typeof current | null = current
  if (!skipUpdate) {
    const { data: updated, error } = await supabase
      .from('appointments')
      .update(update)
      .eq('id', id)
      .eq('workspace_id', session.workspaceId)
      .select()
      .single()

    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    data = updated
  }

  if (confirmingPending) {
    // O confirm já aplica a receita; a rota não repete. Ele lança em erro de
    // banco — responde genérico, sem detalhes.
    let confirmed
    try {
      confirmed = await confirmOutsourcedAppointment(id)
    } catch {
      console.error('Confirmação da consulta terceirizada falhou appointment=' + id)
      return NextResponse.json({ error: 'Não foi possível confirmar a consulta.' }, { status: 500 })
    }
    if (!confirmed.ok) {
      return NextResponse.json({ error: 'Esta consulta já não está aguardando a clínica parceira.' }, { status: 409 })
    }
    const { data: reread, error: rereadError } = await supabase
      .from('appointments')
      .select()
      .eq('id', id)
      .eq('workspace_id', session.workspaceId)
      .single()
    if (rereadError || !reread) {
      return NextResponse.json({ error: 'Não foi possível confirmar a consulta.' }, { status: 500 })
    }
    return NextResponse.json(reread)
  }

  // Ciclo de receita: cria a previsão (caso a consulta tenha ganhado um
  // preço/procedimento nesta edição) e move a entrada conforme o novo status —
  // nesta ordem, senão uma gravação que muda preço e status juntos deixaria a
  // entrada presa em 'previsto/pending'. Client admin — revenue_entries é RLS
  // exclusiva de owner e quem edita a agenda pode ser admin/member. O id já foi
  // validado contra o workspace da sessão acima.
  if (data) {
    await applyAppointmentRevenue(createAdminClient(), {
      booking: {
        workspaceId: session.workspaceId,
        accountId: session.accountId,
        appointmentId: data.id,
        patientId: data.patient_id ?? null,
        procedureId: data.procedure_id ?? null,
        procedureName: data.procedure_name ?? null,
        amount: data.price != null ? Number(data.price) : null,
        scheduledAt: data.scheduled_at,
        source: 'manual',
      },
      previousStatus: current.status,
      nextStatus: data.status,
      healthPlan: data.health_plan ?? null,
    })

    // Faturamento TISS: consulta de convênio marcada como realizada ganha a
    // guia (idempotente — no-op se já existir). Nunca desfaz a mudança de
    // status: ensureGuideSafely engole e reporta qualquer falha.
    if (data.billing_type === 'convenio' && data.status === 'realizado') await ensureGuideSafely(data.id)
  }

  return NextResponse.json(data)
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const result = await requireWorkspaceSession(req)
  if ('error' in result) return result.error
  const { session } = result

  const supabase = await createClient()
  const { data: current, error: fetchError } = await supabase
    .from('appointments')
    .select('gcal_event_id, status, scheduled_at, prodoctor_local_codigo, prodoctor_usuario_codigo, prodoctor_paciente_codigo')
    .eq('id', id)
    .eq('workspace_id', session.workspaceId)
    .single()

  if (fetchError || !current) {
    return NextResponse.json({ error: fetchError?.message ?? 'Consulta não encontrada' }, { status: 404 })
  }

  if (current.prodoctor_paciente_codigo != null) {
    const moduleCheck = requireModule(session, 'agenda')
    if (moduleCheck) return moduleCheck
    const localOnly = new URL(req.url).searchParams.get('local_only') === '1'
    return cancelProdoctorAppointment(supabase, session.workspaceId, id, current, localOnly)
  }

  if (current.gcal_event_id && current.status !== 'cancelado') {
    try {
      await removeGoogleEvent(supabase, session.workspaceId, current.gcal_event_id)
    } catch (gcalErr) {
      console.error('Google Calendar cancel failed:', gcalErr)
      return NextResponse.json(
        { error: 'Não foi possível cancelar o evento no Google Calendar. A consulta não foi cancelada.' },
        { status: 502 }
      )
    }
  }

  const { data, error } = await supabase
    .from('appointments')
    .update({ status: 'cancelado' })
    .eq('id', id)
    .eq('workspace_id', session.workspaceId)
    .select('gcal_event_id')
    .single()

  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  if (current.status !== 'cancelado') {
    await syncRevenueEntryToAppointmentStatus(createAdminClient(), id, 'cancelado')
  }

  return NextResponse.json({ ok: true, gcal_event_id: data?.gcal_event_id ?? null })
}

/**
 * Cancela a consulta espelho: desmarca no ProDoctor primeiro, com os códigos
 * guardados na consulta (os da conexão podem ter mudado), e só então marca
 * cancelado aqui. mismatch (a recepção já desmarcou, ou o horário é de outro
 * paciente) devolve 409 para a tela perguntar; local_only=1 confere de novo lá
 * antes de cancelar só aqui.
 */
async function cancelProdoctorAppointment(
  supabase: Awaited<ReturnType<typeof createClient>>,
  workspaceId: string,
  id: string,
  current: {
    status: string
    scheduled_at: string
    prodoctor_local_codigo: number | null
    prodoctor_usuario_codigo: number | null
    prodoctor_paciente_codigo: number | null
  },
  localOnly: boolean,
) {
  if (current.status === 'cancelado') return NextResponse.json({ ok: true, gcal_event_id: null })

  const admin = createAdminClient()
  const state = await getProdoctorUnitState(admin, workspaceId)
  if (state.kind !== 'on' || current.prodoctor_local_codigo == null || current.prodoctor_usuario_codigo == null) {
    return NextResponse.json({ error: PRODOCTOR_UNAVAILABLE_CANCEL_ERROR }, { status: 503 })
  }

  const outcome = await cancelFromPanel(admin, state.conn, {
    id,
    localCodigo: current.prodoctor_local_codigo,
    usuarioCodigo: current.prodoctor_usuario_codigo,
    pacienteCodigo: current.prodoctor_paciente_codigo!,
    start: new Date(current.scheduled_at),
  })

  if (outcome === 'failed') return NextResponse.json({ error: PRODOCTOR_CANCEL_FAILED_ERROR }, { status: 502 })
  if (outcome === 'mismatch' && !localOnly) {
    return NextResponse.json(
      { error: PRODOCTOR_CANCEL_MISMATCH_QUESTION, code: 'prodoctor_mismatch' },
      { status: 409 },
    )
  }

  const { error } = await supabase
    .from('appointments')
    .update({ status: 'cancelado' })
    .eq('id', id)
    .eq('workspace_id', workspaceId)
  if (error) {
    console.error(`[prodoctor] painel: desmarcou lá mas não gravou cancelado aqui appointment=${id}`)
    return NextResponse.json(
      { error: 'A consulta foi desmarcada no ProDoctor, mas não foi possível salvar aqui. Tente cancelar de novo.' },
      { status: 500 },
    )
  }
  await syncRevenueEntryToAppointmentStatus(admin, id, 'cancelado')
  return NextResponse.json({ ok: true, gcal_event_id: null })
}
