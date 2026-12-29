import { NextRequest, NextResponse } from 'next/server'
import { brazilianPhoneKey, normalizeBrazilianPhone } from '@/lib/phone'
import { dueDateProblem, patientKey, saoPauloDay, sendFrom } from '@/lib/returns/config'
import { requireModule, requireWorkspaceSession } from '@/lib/session/api'
import { createAdminClient } from '@/lib/supabase/server'

const SELECT = 'id, patient_name, patient_phone, due_date, send_from, consent, status, hold_reason, return_reminder_sends(attempt, status, sent_at)'

// Registra um retorno. Troca o que estiver em aberto para o mesmo paciente na
// unidade. Sem campo de motivo, de propósito.
export async function POST(req: NextRequest) {
  const result = await requireWorkspaceSession(req)
  if ('error' in result) return result.error
  const { session } = result
  const moduleCheck = requireModule(session, 'return_reminders')
  if (moduleCheck) return moduleCheck

  const body = await req.json().catch(() => null)
  const name = typeof body?.patient_name === 'string' ? body.patient_name.replace(/\s+/g, ' ').trim() : ''
  const phone = normalizeBrazilianPhone(body?.patient_phone)
  const codigo = body?.prodoctor_codigo ?? null
  const today = saoPauloDay(new Date())
  const problem =
    !name || name.length > 120 ? 'Informe o nome do paciente.'
    : !phone ? 'Informe um telefone válido com DDD.'
    : codigo !== null && !(Number.isInteger(codigo) && codigo > 0) ? 'Código do ProDoctor inválido.'
    : dueDateProblem(today, body?.due_date)
  if (problem || !phone) return NextResponse.json({ error: problem }, { status: 400 })

  const admin = createAdminClient()
  const phoneKey = brazilianPhoneKey(phone)
  const consent = body.consent === true
  if (consent) {
    const { data: optOut, error } = await admin
      .from('return_reminder_opt_outs')
      .select('phone_key')
      .eq('account_id', session.accountId)
      .eq('phone_key', phoneKey)
      .maybeSingle()
    if (error) return NextResponse.json({ error: 'Não foi possível salvar o retorno.' }, { status: 500 })
    if (optOut) {
      return NextResponse.json(
        { error: 'Este telefone pediu para não receber lembretes. Desmarque o aceite para salvar só na lista da equipe.' },
        { status: 409 }
      )
    }
  }

  const key = patientKey(phone, name)
  const { data: replaced, error: closeError } = await admin
    .from('return_reminders')
    .update({ status: 'closed' })
    .eq('workspace_id', session.workspaceId)
    .eq('patient_key', key)
    .eq('status', 'pending')
    .select('id')
  if (closeError) return NextResponse.json({ error: 'Não foi possível salvar o retorno.' }, { status: 500 })

  const { data, error } = await admin
    .from('return_reminders')
    .insert({
      workspace_id: session.workspaceId,
      account_id: session.accountId,
      patient_name: name,
      patient_phone: phone,
      phone_key: phoneKey,
      patient_key: key,
      prodoctor_paciente_codigo: codigo,
      due_date: body.due_date,
      send_from: sendFrom(today, body.due_date),
      consent,
      consent_at: consent ? new Date().toISOString() : null,
      created_by: session.userId,
    })
    .select(SELECT)
    .single()
  const replacedIds = (replaced ?? []).map((r) => r.id)
  if (error || !data) {
    // Não perde o retorno anterior se o novo não entrou.
    if (replacedIds.length > 0) await admin.from('return_reminders').update({ status: 'pending' }).in('id', replacedIds)
    return NextResponse.json({ error: 'Não foi possível salvar o retorno.' }, { status: 500 })
  }
  return NextResponse.json({ reminder: data, replaced: replacedIds }, { status: 201 })
}
