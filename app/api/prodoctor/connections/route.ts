import { NextRequest, NextResponse } from 'next/server'
import {
  authorizeProdoctorAdmin, CONNECTION_PUBLIC_COLUMNS, loadAgendaSyncRows, loadTeleconsultaRows, toUnitDto, UNIT_COLUMNS,
  type ConnectionPublicRow, type UnitRow,
} from '@/lib/prodoctor/route-helpers'

// Lista as unidades da account com o estado da conexão ProDoctor. Nunca devolve
// api_key_enc / api_password_enc (as colunas nem são selecionadas).
export async function GET(req: NextRequest) {
  const auth = await authorizeProdoctorAdmin(req)
  if ('error' in auth) return auth.error
  const { session, admin } = auth

  const [{ data: units }, { data: rows }, agenda, teleconsulta] = await Promise.all([
    admin
      .from('workspaces')
      .select(UNIT_COLUMNS)
      .eq('account_id', session.accountId)
      .eq('is_active', true)
      .order('display_order', { ascending: true }),
    admin
      .from('prodoctor_connections')
      .select(CONNECTION_PUBLIC_COLUMNS)
      .eq('account_id', session.accountId),
    loadAgendaSyncRows(admin, { accountId: session.accountId }),
    loadTeleconsultaRows(admin, { accountId: session.accountId }),
  ])

  const byWorkspace = new Map(((rows ?? []) as ConnectionPublicRow[]).map((r) => [r.workspace_id, r]))
  return NextResponse.json({
    units: ((units ?? []) as UnitRow[]).map((u) => toUnitDto(u, byWorkspace.get(u.id) ?? null, agenda, teleconsulta)),
  })
}
