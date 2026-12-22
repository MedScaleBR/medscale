import { NextRequest, NextResponse } from 'next/server'
import { normalizeBrazilianPhone } from '@/lib/phone'
import { createClient, createAdminClient } from '@/lib/supabase/server'
import { createEvent, cancelEvent } from '@/lib/google/calendar'
import { isGoogleConnected } from '@/lib/google/auth'
import { reconcileAccountCalendars } from '@/lib/google/reconcile'
import { requireWorkspaceSession, requireModule } from '@/lib/session/api'
import { applyAppointmentRevenue } from '@/lib/revenue/cycle'
import { resolveAppointmentBilling } from '@/lib/billing/appointments'
import { ensureGuideSafely } from '@/lib/billing/guides'
import { unitPaymentProblem } from '@/lib/billing/insurer-units'
import { PENDING_EXTERNAL_STATUS, type Database } from '@/types/database'
import { PENDING_STATUS_FORBIDDEN_ERROR } from '@/lib/outsourced/config'
import { appointmentDedupKey, queueLeadConversion } from '@/lib/meta/conversions'
import { parseSex } from '@/lib/bot/security'
import { getProdoctorUnitState } from '@/lib/prodoctor/connection'
import {
  PRODOCTOR_UNAVAILABLE_BOOK_ERROR,
  bookFromPanel,
  resolvePanelConvenio,
  resolvePanelPatient,
  validatePanelBooking,
} from '@/lib/prodoctor/panel'

// Numa unidade com ProDoctor, marcar faz até 6 ou 7 chamadas em sequência (até
// 8 s cada). Se a função morrer depois de marcar lá, o espelho se perde.
export const maxDuration = 60

export async function GET(req: NextRequest) {
  const result = await requireWorkspaceSession(req)
  if ('error' in result) return result.error
  const { session } = result
  const moduleCheck = requireModule(session, 'agenda')
  if (moduleCheck) return moduleCheck

  const fromParam = req.nextUrl.searchParams.get('from')
  const toParam = req.nextUrl.searchParams.get('to')
  const now = new Date()
  const from = fromParam ? new Date(fromParam) : new Date(now.getFullYear(), now.getMonth() - 1, 1)
  const to = toParam ? new Date(toParam) : new Date(now.getFullYear(), now.getMonth() + 2, 0)

  const reconciled = await reconcileAccountCalendars(session.accountId, from, to)
  return NextResponse.json(reconciled)
}

export async function POST(req: NextRequest) {
  const result = await requireWorkspaceSession(req)
  if ('error' in result) return result.error
  const { session } = result
  const moduleCheck = requireModule(session, 'agenda')
  if (moduleCheck) return moduleCheck

  const supabase = await createClient()
  const body = await req.json()
  // Só a Clara cria consulta pendente de clínica parceira — nunca pela API manual.
  if (body.status === PENDING_EXTERNAL_STATUS) {
    return NextResponse.json({ error: PENDING_STATUS_FORBIDDEN_ERROR }, { status: 400 })
  }
  const phone = normalizeBrazilianPhone(body.patient_phone)
  if (!phone) return NextResponse.json({ error: 'Informe um telefone válido com DDD.' }, { status: 400 })
  body.patient_phone = phone
  if (!body.patient_name || !body.patient_phone || !body.scheduled_at) {
    return NextResponse.json(
      { error: 'patient_name, patient_phone e scheduled_at são obrigatórios' },
      { status: 400 }
    )
  }

  // Unidade da consulta: o body pode escolher qualquer unidade da account
  // (agenda consolidada). Sem body.workspace_id, cai na workspace ativa.
  let targetWorkspaceId = session.workspaceId
  if (typeof body.workspace_id === 'string' && body.workspace_id && body.workspace_id !== session.workspaceId) {
    const { data: ws } = await supabase
      .from('workspaces')
      .select('id')
      .eq('id', body.workspace_id)
      .eq('account_id', session.accountId)
      .maybeSingle()
    if (!ws) {
      return NextResponse.json({ error: 'Unidade inválida para esta conta.' }, { status: 400 })
    }
    targetWorkspaceId = ws.id
  }

  // Convênio da consulta (nome de um convênio de health_insurers). Consulta por convênio
  // fica fora do ciclo de receita: sem preço, sem procedimento, sem entrada.
  // Com o módulo "billing", o convênio vem das operadoras cadastradas
  // (health_insurers) e o health_plan passa a ser o nome da operadora.
  const billing = await resolveAppointmentBilling(supabase, {
    accountId: session.accountId,
    patientId: body.patient_id ?? null,
    body,
  })
  if (!billing.ok) return NextResponse.json({ error: billing.error }, { status: 400 })
  const healthPlan: string | null = billing.fields
    ? billing.fields.health_plan
    : typeof body.health_plan === 'string' && body.health_plan.trim()
      ? body.health_plan.trim()
      : null

  // Particular e convênio só nas unidades que aceitam (tela de Convênios).
  const paymentProblem = await unitPaymentProblem(supabase, {
    accountId: session.accountId,
    workspaceId: targetWorkspaceId,
    insurerId: billing.fields?.insurer_id ?? null,
    healthPlan,
  })
  if (paymentProblem) return NextResponse.json({ error: paymentProblem }, { status: 400 })

  // Ciclo de receita: se veio um procedimento do catálogo, tira o snapshot de
  // nome e preço agora (imutável). Um body.price explícito tem prioridade.
  let procedureName: string | null = null
  let snapshotPrice: number | null = healthPlan ? null : (body.price ?? null)
  const procedureId: string | null = healthPlan ? null : (body.procedure_id ?? null)
  if (procedureId) {
    const { data: proc } = await supabase
      .from('procedure_catalog')
      .select('name, default_price')
      .eq('id', procedureId)
      .eq('workspace_id', targetWorkspaceId)
      .maybeSingle()
    if (proc) {
      procedureName = proc.name
      if (snapshotPrice == null) snapshotPrice = Number(proc.default_price)
    }
  }

  // Unidade com ProDoctor: a agenda oficial é a de lá. Marca lá primeiro e só
  // depois grava o espelho aqui, sem evento no Google. Ligada mas sem como usar
  // (segredo ilegível, erro de leitura) nunca cai no fluxo sem ProDoctor.
  const admin = createAdminClient()
  const prodoctor = await getProdoctorUnitState(admin, targetWorkspaceId)
  if (prodoctor.kind === 'unavailable') {
    return NextResponse.json({ error: PRODOCTOR_UNAVAILABLE_BOOK_ERROR }, { status: 503 })
  }
  if (prodoctor.kind === 'on') {
    const now = new Date()
    const invalid = validatePanelBooking(
      { patientName: body.patient_name, birthDate: body.birth_date, sex: body.sex, scheduledAt: body.scheduled_at },
      now,
    )
    const sex = parseSex(body.sex)
    if (invalid || !sex) return NextResponse.json({ error: invalid }, { status: 400 })
    const fullName = String(body.patient_name).trim()
    const birthDate = String(body.birth_date)

    const convenio = await resolvePanelConvenio(supabase, admin, prodoctor.conn, {
      accountId: session.accountId,
      insurerId: billing.fields?.insurer_id ?? null,
      healthPlan,
    })
    if (!convenio.ok) return NextResponse.json({ error: convenio.error }, { status: 400 })

    const patient = await resolvePanelPatient(supabase, {
      accountId: session.accountId,
      patientId: typeof body.patient_id === 'string' && body.patient_id ? body.patient_id : null,
      fullName,
      phone: body.patient_phone,
      birthDate,
      sex,
    })
    if (!patient.ok) return NextResponse.json({ error: patient.error }, { status: 400 })

    const start = new Date(body.scheduled_at)
    const booked = await bookFromPanel<AppointmentRow>(
      admin,
      prodoctor.conn,
      {
        start,
        patient: { ...patient.patient, fullName, birthDate, sex, phone: body.patient_phone },
        convenioCodigo: convenio.codigo,
        tipo: body.type === 'retorno' ? 'retorno' : 'consulta',
      },
      async (codes) =>
        supabase
          .from('appointments')
          .insert({
            workspace_id: targetWorkspaceId,
            account_id: session.accountId,
            doctor_id: session.userId,
            patient_id: patient.patient.patientId,
            patient_name: fullName,
            patient_phone: body.patient_phone,
            scheduled_at: start.toISOString(),
            duration_min: 30,
            type: body.type ?? 'consulta',
            source: 'manual',
            // A presença é registrada depois; nasce sempre agendada.
            status: 'agendado',
            notes: body.notes ?? null,
            procedure_id: procedureId,
            procedure_name: procedureName,
            price: snapshotPrice,
            health_plan: healthPlan,
            ...(billing.fields ?? {}),
            gcal_event_id: null,
            ...codes,
          })
          .select()
          .single(),
    )
    if (!booked.ok) return NextResponse.json({ error: booked.error }, { status: booked.status })
    await afterCreate(booked.row, { accountId: session.accountId, workspaceId: targetWorkspaceId, procedureId, procedureName, snapshotPrice, healthPlan })
    return NextResponse.json(booked.row, { status: 201 })
  }

  // Google Calendar é a fonte de verdade: se o workspace está conectado, o
  // evento precisa existir lá antes de gravarmos qualquer coisa no Supabase —
  // sem isso, uma falha do Google ficava em silêncio e o /agenda mostrava uma
  // consulta que não existia de verdade na agenda do médico.
  const { connected, email } = await isGoogleConnected(session.accountId)
  let gcalEventId: string | null = null

  if (connected && email) {
    try {
      const { data: workspace } = await supabase.from('workspaces').select('name').eq('id', targetWorkspaceId).single()
      const gcalEvent = await createEvent({
        workspaceId: targetWorkspaceId,
        patientName: body.patient_name,
        patientEmail: body.patient_email,
        patientPhone: body.patient_phone,
        appointmentType: body.type ?? 'consulta',
        startTime: new Date(body.scheduled_at),
        durationMin: body.duration_min ?? 30,
        notes: body.notes,
        workspaceName: workspace?.name ?? 'MedScale',
        doctorEmail: email,
      })
      gcalEventId = gcalEvent.id ?? null
    } catch (gcalErr) {
      console.error('Google Calendar create failed:', gcalErr)
      return NextResponse.json(
        { error: 'Não foi possível criar o evento no Google Calendar. A consulta não foi salva.' },
        { status: 502 }
      )
    }
  }

  const { data, error } = await supabase
    .from('appointments')
    .insert({
      workspace_id: targetWorkspaceId,
      account_id: session.accountId,
      doctor_id: session.userId,
      patient_id: body.patient_id ?? null,
      patient_name: body.patient_name,
      patient_phone: body.patient_phone,
      scheduled_at: body.scheduled_at,
      duration_min: body.duration_min ?? 30,
      type: body.type ?? 'consulta',
      source: 'manual',
      status: body.status ?? 'agendado',
      notes: body.notes ?? null,
      procedure_id: procedureId,
      procedure_name: procedureName,
      price: snapshotPrice,
      health_plan: healthPlan,
      ...(billing.fields ?? {}),
      gcal_event_id: gcalEventId,
    })
    .select()
    .single()

  if (error) {
    // Google já aceitou o evento mas o Supabase falhou — desfaz no Google pra
    // não deixar um evento órfão que o próximo reconcile reimportaria sem
    // nenhum dado de CRM por trás.
    if (gcalEventId) {
      try {
        await cancelEvent(targetWorkspaceId, gcalEventId)
      } catch (cleanupErr) {
        console.error('Google Calendar cleanup failed after Supabase insert error:', cleanupErr)
      }
    }
    return NextResponse.json({ error: error.message }, { status: 500 })
  }

  if (data) {
    await afterCreate(data, { accountId: session.accountId, workspaceId: targetWorkspaceId, procedureId, procedureName, snapshotPrice, healthPlan })
  }

  return NextResponse.json(data, { status: 201 })
}

type AppointmentRow = Database['public']['Tables']['appointments']['Row']

// Depois de gravar a consulta (Google ou espelho do ProDoctor): receita, guia
// TISS e conversão da Meta, iguais nos dois caminhos.
async function afterCreate(
  data: AppointmentRow,
  ctx: {
    accountId: string
    workspaceId: string
    procedureId: string | null
    procedureName: string | null
    snapshotPrice: number | null
    healthPlan: string | null
  },
) {
  const { procedureId, procedureName, snapshotPrice, healthPlan } = ctx
  // Ciclo de receita: entrada PREVISTA ligada ao agendamento e, se a consulta
  // já nasce realizada/no-show, promove/cancela a entrada em seguida. Consulta
  // por convênio (healthPlan) fica fora do ciclo. Client admin (revenue_entries
  // é RLS exclusiva de owner). No-op se o módulo estiver inativo, sem preço
  // conhecido, ou já criada para este appointment.
  await applyAppointmentRevenue(createAdminClient(), {
    booking: {
      workspaceId: ctx.workspaceId,
      accountId: ctx.accountId,
      appointmentId: data.id,
      patientId: data.patient_id ?? null,
      procedureId,
      procedureName,
      amount: snapshotPrice,
      scheduledAt: data.scheduled_at,
      source: 'manual',
    },
    previousStatus: null,
    nextStatus: data.status,
    healthPlan,
  })

  // Faturamento TISS: consulta de convênio que já nasce realizada ganha a
  // guia. Nunca derruba a criação da consulta.
  if (data.billing_type === 'convenio' && data.status === 'realizado') await ensureGuideSafely(data.id)

  // Paciente que veio de anúncio: avisa a Meta (LeadSubmitted). Best-effort,
  // nunca lança.
  if (data.patient_phone && data.status !== 'cancelado') {
    await queueLeadConversion({
      accountId: ctx.accountId,
      patientPhone: data.patient_phone,
      dedupKey: appointmentDedupKey(data.id),
      appointmentId: data.id,
    })
  }
}
