import { NextRequest, NextResponse } from 'next/server'
import { requireMedscaleAdmin } from '@/lib/admin/require-admin'
import { retrySend } from '@/lib/sales/outbound'

export async function POST(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireMedscaleAdmin()
  if ('error' in auth) return auth.error
  const { id } = await params
  const result = await retrySend({ messageId: id, userId: auth.user.id })
  return NextResponse.json(result, { status: result.ok ? 200 : result.status })
}
