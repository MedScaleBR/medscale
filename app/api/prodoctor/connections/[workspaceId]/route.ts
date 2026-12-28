import { NextRequest, NextResponse } from 'next/server'
import type { Database } from '@/types/database'
import { encryptToken } from '@/lib/crypto'
import { parseConnectionBody } from '@/lib/prodoctor/validate'
import { invalidateProdoctorSlots } from '@/lib/prodoctor/slots'
import { invalidateBotConfigCache } from '@/lib/bot/config'
import {
  authorizeProdoctorAdmin, CONNECTION_PUBLIC_COLUMNS, loadAgendaSyncRows, loadTeleconsultaRows, loadUnit, toUnitDto, unitNotFound,
  type ConnectionPublicRow,
} from '@/lib/prodoctor/route-helpers'

const bad = (error: string) => NextResponse.json({ error }, { status: 400 })

export async function PUT(req: NextRequest, { params }: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await params
  const auth = await authorizeProdoctorAdmin(req)
  if ('error' in auth) return auth.error
  const { session, admin } = auth

  const unit = await loadUnit(admin, session.accountId, workspaceId)
  if (!unit) return unitNotFound()

  const parsed = parseConnectionBody(await req.json().catch(() => null))
  if (!parsed.ok) return bad(parsed.error)
  const body = parsed.value

  const { data: existingData } = await admin
    .from('prodoctor_connections')
    .select(CONNECTION_PUBLIC_COLUMNS)
    .eq('workspace_id', workspaceId)
    .maybeSingle()
  const existing = (existingData as ConnectionPublicRow | null) ?? null

  // Strings vazias = manter as salvas. Sem conexão salva, as duas são obrigatórias.
  const newKey = body.apiKey || undefined
  const newPassword = body.apiPassword || undefined
  if (!existing && (!newKey || !newPassword)) return bad('Informe a chave e a senha do ProDoctor.')

  const patch: Database['public']['Tables']['prodoctor_connections']['Update'] = { updated_by: session.userId }
  if (newKey) {
    patch.api_key_enc = encryptToken(newKey)
    patch.api_key_last4 = newKey.slice(-4)
  }
  if (newPassword) patch.api_password_enc = encryptToken(newPassword)
  // Credencial nova: o erro registrado era das antigas.
  if (newKey || newPassword) {
    patch.last_error = null
    patch.last_error_at = null
  }

  if (body.localCodigo !== undefined) {
    patch.local_codigo = body.localCodigo
    patch.local_nome = body.localCodigo === null ? null : (body.localNome ?? null)
  } else if (body.localNome !== undefined) patch.local_nome = body.localNome
  if (body.usuarioCodigo !== undefined) {
    patch.usuario_codigo = body.usuarioCodigo
    patch.usuario_nome = body.usuarioCodigo === null ? null : (body.usuarioNome ?? null)
  } else if (body.usuarioNome !== undefined) patch.usuario_nome = body.usuarioNome
  if (body.particularConvenioCodigo !== undefined) {
    patch.particular_convenio_codigo = body.particularConvenioCodigo
    patch.particular_convenio_nome =
      body.particularConvenioCodigo === null ? null : (body.particularConvenioNome ?? null)
  } else if (body.particularConvenioNome !== undefined) patch.particular_convenio_nome = body.particularConvenioNome
  if (body.enabled !== undefined) patch.enabled = body.enabled

  // Agenda do ProDoctor na /agenda: só liga com a conexão ligada e completa.
  // Desligar a opção ou a conexão, ou trocar local/médico, apaga as importadas
  // (trigger prodoctor_connections_clear_agenda).
  const agendaBefore = await loadAgendaSyncRows(admin, { workspaceId })
  if (body.agendaSyncEnabled !== undefined) {
    if (agendaBefore === null) return bad('A agenda do ProDoctor ainda não está disponível neste ambiente.')
    patch.agenda_sync_enabled = body.agendaSyncEnabled
  }

  const teleconsultaBefore = await loadTeleconsultaRows(admin, { workspaceId })
  if (body.teleconsultaEnabled !== undefined) {
    if (teleconsultaBefore === null) return bad('A teleconsulta ainda não está disponível neste ambiente.')
    patch.teleconsulta_enabled = body.teleconsultaEnabled
  }

  const merged = { ...(existing ?? { enabled: false, local_codigo: null, usuario_codigo: null }), ...patch } as
    ConnectionPublicRow & Record<string, unknown>

  if (merged.enabled) {
    if (unit.scheduling_mode === 'external' || (unit.is_outsourced && !!unit.external_clinic_phone?.trim())) {
      return bad('Esta unidade usa agenda externa ou agendamento terceirizado e não pode ligar o ProDoctor.')
    }
    if (merged.local_codigo == null || merged.usuario_codigo == null) {
      return bad('Escolha o local e o médico do ProDoctor antes de ligar a integração.')
    }
  }
  if (body.agendaSyncEnabled === true && !(merged.enabled && merged.local_codigo != null && merged.usuario_codigo != null)) {
    return bad('Ligue a integração com o ProDoctor antes de mostrar a agenda de lá.')
  }
  if (body.teleconsultaEnabled === true && !merged.enabled) {
    return bad('Ligue a integração com o ProDoctor antes de atender teleconsulta.')
  }
  if (merged.enabled === false && teleconsultaBefore?.get(workspaceId)) patch.teleconsulta_enabled = false
  // Conexão desligada: a opção desliga junto (as importadas saem pelo trigger).
  if (agendaBefore !== null && merged.enabled === false && (body.agendaSyncEnabled ?? agendaBefore.get(workspaceId)?.agenda_sync_enabled)) {
    patch.agenda_sync_enabled = false
  }

  const { error } = existing
    ? await admin.from('prodoctor_connections').update(patch).eq('workspace_id', workspaceId)
    : await admin.from('prodoctor_connections').insert({ ...patch, api_key_enc: patch.api_key_enc!, api_password_enc: patch.api_password_enc!, workspace_id: workspaceId, account_id: session.accountId })
  if (error) return NextResponse.json({ error: 'Não foi possível salvar a conexão.' }, { status: 500 })

  // Credenciais, local ou médico mudaram: os horários em cache são do contexto antigo.
  if (existing && (newKey || newPassword || merged.local_codigo !== existing.local_codigo || merged.usuario_codigo !== existing.usuario_codigo)) {
    await invalidateProdoctorSlots(admin, workspaceId)
  }
  // getBotConfig guarda prodoctorEnabled em cache (5 min) por account.
  invalidateBotConfigCache(session.accountId)

  const { api_key_enc: _k, api_password_enc: _p, ...safe } = merged as Record<string, unknown>
  void _k; void _p
  const [agendaAfter, teleconsultaAfter] = await Promise.all([
    loadAgendaSyncRows(admin, { workspaceId }),
    loadTeleconsultaRows(admin, { workspaceId }),
  ])
  return NextResponse.json(toUnitDto(unit, { ...safe, workspace_id: workspaceId } as unknown as ConnectionPublicRow, agendaAfter, teleconsultaAfter))
}
