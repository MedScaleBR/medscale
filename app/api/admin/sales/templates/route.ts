import { NextResponse } from 'next/server'
import { requireMedscaleAdmin } from '@/lib/admin/require-admin'
import { getSalesConnection } from '@/lib/sales/connection'
import { listApprovedTemplates } from '@/lib/sales/meta'
import { MetaApiError } from '@/lib/meta/graph'

export async function GET() {
  const auth = await requireMedscaleAdmin()
  if ('error' in auth) return auth.error
  const conn = await getSalesConnection()
  if (!conn) return NextResponse.json({ error: 'Número não conectado.' }, { status: 409 })
  try {
    return NextResponse.json({ templates: await listApprovedTemplates(conn.wabaId, conn.token) })
  } catch (err) {
    return NextResponse.json(
      {
        error: err instanceof Error ? err.message : 'Falha ao listar templates.',
        tokenExpired: err instanceof MetaApiError && err.isTokenExpired,
      },
      { status: 502 }
    )
  }
}
