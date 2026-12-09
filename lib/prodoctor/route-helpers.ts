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

export function toUnitDto(unit: UnitRow, row: ConnectionPublicRow | null) {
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
