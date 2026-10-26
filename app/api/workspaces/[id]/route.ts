import { NextRequest, NextResponse, after } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { resolveActiveSession } from '@/lib/session/server'
import { parseProviderFields } from '@/lib/billing/validation'
import {
  isOutsourcedWorkspace,
  OUTSOURCED_DISABLE_WITH_PENDING_ERROR,
  parseOutsourcedFields,
} from '@/lib/outsourced/config'
import { PENDING_EXTERNAL_STATUS, type Database } from '@/types/database'
import { ensureTemplates } from '@/lib/whatsapp/templates/ensure'
import { CONSULTA_CONFIRMADA, SOLICITACAO_AGENDAMENTO } from '@/lib/whatsapp/templates/registry'

type WorkspaceUpdate = Database['public']['Tables']['workspaces']['Update']

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const session = await resolveActiveSession()
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (session.role !== 'owner' && session.role !== 'admin') {
    return NextResponse.json({ error: 'Apenas admins do account podem editar unidades.' }, { status: 403 })
  }

  const supabase = await createClient()
  const body = await req.json()

  if (body.handoff_number && !/^\+\d{10,15}$/.test(body.handoff_number)) {
    return NextResponse.json(
      { error: 'Número de handoff inválido. Use o formato internacional: +5511999999999' },
      { status: 400 }
    )
  }

  const update: WorkspaceUpdate = {}
  let outsourcedTurnedOn = false
  for (const field of [
    'name',
    'address',
    'city',
    'state',
    'zip_code',
    'is_default',
    'is_active',
    // Campos que a Clara usa por unidade (ver bot_config para o que é por account).
    'business_hours',
    'directions_parking',
    'contact_info',
    'handoff_number',
  ] as const) {
    if (field in body) update[field] = body[field]
  }

  // Faturamento TISS: identificação do prestador (CNES, CNPJ, razão social).
  const provider = parseProviderFields(body)
  if (!provider.ok) return NextResponse.json({ error: provider.error }, { status: 400 })
  Object.assign(update, provider.value)

  // Agendamento terceirizado: valida contra o estado atual da unidade, mas só
  // consulta o banco quando o body mexe nesses campos.
  if ('is_outsourced' in body || 'external_clinic_phone' in body) {
    const { data: current } = await supabase
      .from('workspaces')
      .select('is_outsourced, external_clinic_phone')
      .eq('id', id)
      .eq('account_id', session.accountId)
      .maybeSingle()
    const currentFlags = {
      is_outsourced: current?.is_outsourced ?? false,
      external_clinic_phone: current?.external_clinic_phone ?? null,
    }
    const outsourced = parseOutsourcedFields(body, currentFlags)
    if (!outsourced.ok) return NextResponse.json({ error: outsourced.error }, { status: 400 })

    // Desligar com solicitações aguardando a clínica deixaria essas consultas
    // sem dono (a resposta da clínica não seria mais reconhecida).
    if (isOutsourcedWorkspace(currentFlags) && !isOutsourcedWorkspace({ ...currentFlags, ...outsourced.value })) {
      const { data: pending, error: pendingError } = await supabase
        .from('appointments')
        .select('id')
        .eq('workspace_id', id)
        .eq('status', PENDING_EXTERNAL_STATUS)
        .limit(1)
      if (pendingError) return NextResponse.json({ error: pendingError.message }, { status: 500 })
      if ((pending ?? []).length > 0) {
        return NextResponse.json({ error: OUTSOURCED_DISABLE_WITH_PENDING_ERROR }, { status: 400 })
      }
    }
    Object.assign(update, outsourced.value)
    outsourcedTurnedOn =
      !isOutsourcedWorkspace(currentFlags) && isOutsourcedWorkspace({ ...currentFlags, ...outsourced.value })
  }

  // Só pode existir uma workspace padrão por account — desmarca as outras.
  // Fica depois das validações para um 400 não deixar a account sem padrão.
  if (body.is_default === true) {
    await supabase.from('workspaces').update({ is_default: false }).eq('account_id', session.accountId)
  }

  const { data, error } = await supabase
    .from('workspaces')
    .update(update)
    .eq('id', id)
    .eq('account_id', session.accountId)
    .select()
    .single()

  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  // Ligou o terceirizado: cria os templates dele na WABA depois da resposta.
  // Até a Meta aprovar, a unidade agenda no fluxo nativo (ver getAccountUnits).
  if (outsourcedTurnedOn) {
    const accountId = session.accountId
    after(() => ensureTemplates(accountId, { only: [SOLICITACAO_AGENDAMENTO.name, CONSULTA_CONFIRMADA.name] }))
  }

  return NextResponse.json(data)
}
