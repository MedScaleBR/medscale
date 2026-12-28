import { NextRequest, NextResponse } from 'next/server'
import { requireRole, requireWorkspaceSession, type ApiSession } from '@/lib/session/api'
import { createAdminClient } from '@/lib/supabase/server'
import { decryptToken } from '@/lib/crypto'
import type { ProdoctorCredentials } from '@/lib/prodoctor/client'

export type Admin = ReturnType<typeof createAdminClient>

export interface UnitRow {
  id: string
  name: string
  scheduling_mode: string
  is_outsourced: boolean
  external_clinic_phone: string | null
}

export const UNIT_COLUMNS = 'id, name, scheduling_mode, is_outsourced, external_clinic_phone'

/** Linha de prodoctor_connections SEM os campos criptografados (seguro de devolver). */
export const CONNECTION_PUBLIC_COLUMNS =
  'workspace_id, enabled, api_key_last4, local_codigo, local_nome, usuario_codigo, usuario_nome, particular_convenio_codigo, particular_convenio_nome, last_error, last_error_at, last_ok_at'

export interface ConnectionPublicRow {
  workspace_id: string
  enabled: boolean
  api_key_last4: string | null
  local_codigo: number | null
  local_nome: string | null
  usuario_codigo: number | null
  usuario_nome: string | null
  particular_convenio_codigo: number | null
  particular_convenio_nome: string | null
  last_error: string | null
  last_error_at: string | null
  last_ok_at: string | null
}

/** Estado da agenda importada; null = colunas ainda não existem (migration pendente). */
export interface AgendaSyncRow {
  agenda_sync_enabled: boolean
  agenda_synced_at: string | null
}

/**
 * agenda_sync_* por unidade, numa consulta à parte: sem a migration da agenda,
 * o card continua funcionando e só esconde a opção (devolve null).
 */
export async function loadAgendaSyncRows(
  admin: Admin,
  filter: { accountId: string } | { workspaceId: string },
): Promise<Map<string, AgendaSyncRow> | null> {
  let query = admin.from('prodoctor_connections').select('workspace_id, agenda_sync_enabled, agenda_synced_at')
  query = 'accountId' in filter ? query.eq('account_id', filter.accountId) : query.eq('workspace_id', filter.workspaceId)
  const { data, error } = await query
  if (error) return null
  const rows = (Array.isArray(data) ? data : []) as Partial<AgendaSyncRow & { workspace_id: string }>[]
  if (rows.some((r) => r.agenda_sync_enabled === undefined)) return null
  return new Map(
    (rows as (AgendaSyncRow & { workspace_id: string })[]).map((r) => [
      r.workspace_id,
      { agenda_sync_enabled: r.agenda_sync_enabled, agenda_synced_at: r.agenda_synced_at },
    ]),
  )
}

/** "Atende teleconsulta" por unidade, também à parte; null = migration pendente. */
export async function loadTeleconsultaRows(
  admin: Admin,
  filter: { accountId: string } | { workspaceId: string },
): Promise<Map<string, boolean> | null> {
  let query = admin.from('prodoctor_connections').select('workspace_id, teleconsulta_enabled')
  query = 'accountId' in filter ? query.eq('account_id', filter.accountId) : query.eq('workspace_id', filter.workspaceId)
  const { data, error } = await query
  if (error) return null
  const rows = (Array.isArray(data) ? data : []) as { workspace_id: string; teleconsulta_enabled?: boolean }[]
  if (rows.some((r) => r.teleconsulta_enabled === undefined)) return null
  return new Map(rows.map((r) => [r.workspace_id, r.teleconsulta_enabled === true]))
}

export function toUnitDto(
  unit: UnitRow,
  row: ConnectionPublicRow | null,
  agenda?: Map<string, AgendaSyncRow> | null,
  teleconsulta?: Map<string, boolean> | null,
) {
  const agendaRow = agenda?.get(unit.id) ?? null
  return {
    workspaceId: unit.id,
    name: unit.name,
    schedulingMode: unit.scheduling_mode,
    isOutsourced: unit.is_outsourced === true && !!unit.external_clinic_phone?.trim(),
    connected: row !== null,
    enabled: row?.enabled ?? false,
    apiKeyLast4: row?.api_key_last4 ?? null,
    localCodigo: row?.local_codigo ?? null,
    localNome: row?.local_nome ?? null,
    usuarioCodigo: row?.usuario_codigo ?? null,
    usuarioNome: row?.usuario_nome ?? null,
    particularConvenioCodigo: row?.particular_convenio_codigo ?? null,
    particularConvenioNome: row?.particular_convenio_nome ?? null,
    lastError: row?.last_error ?? null,
    lastErrorAt: row?.last_error_at ?? null,
    lastOkAt: row?.last_ok_at ?? null,
    // null: opção indisponível (migration pendente).
    agendaSyncEnabled: agenda ? (agendaRow?.agenda_sync_enabled ?? false) : null,
    agendaSyncedAt: agendaRow?.agenda_synced_at ?? null,
    teleconsultaEnabled: teleconsulta ? (teleconsulta.get(unit.id) ?? false) : null,
  }
}

/** Sessão + papel owner/admin + admin client. */
export async function authorizeProdoctorAdmin(
  req: NextRequest,
): Promise<{ session: ApiSession; admin: Admin } | { error: NextResponse }> {
  const auth = await requireWorkspaceSession(req)
  if ('error' in auth) return auth
  const denied = requireRole(auth.session, ['owner', 'admin'])
  if (denied) return { error: denied }
  return { session: auth.session, admin: createAdminClient() }
}

/** Unidade ativa da account da sessão; 404 se não existir ou for de outra account. */
export async function loadUnit(
  admin: Admin,
  accountId: string,
  workspaceId: string,
): Promise<UnitRow | null> {
  const { data } = await admin
    .from('workspaces')
    .select(UNIT_COLUMNS)
    .eq('id', workspaceId)
    .eq('account_id', accountId)
    .eq('is_active', true)
    .maybeSingle()
  return (data as UnitRow | null) ?? null
}

export const unitNotFound = () =>
  NextResponse.json({ error: 'Unidade não encontrada.' }, { status: 404 })

/** Credenciais salvas decriptadas; null se não há conexão ou o segredo está ilegível. */
export async function loadSavedCredentials(
  admin: Admin,
  workspaceId: string,
): Promise<ProdoctorCredentials | null> {
  const { data } = await admin
    .from('prodoctor_connections')
    .select('api_key_enc, api_password_enc')
    .eq('workspace_id', workspaceId)
    .maybeSingle()
  if (!data) return null
  try {
    return { apiKey: decryptToken(data.api_key_enc), apiPassword: decryptToken(data.api_password_enc) }
  } catch {
    return null
  }
}
