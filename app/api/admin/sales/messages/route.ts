import { NextRequest, NextResponse } from 'next/server'
import { requireMedscaleAdmin } from '@/lib/admin/require-admin'
import { parseOutboundRequest, sendFromPanel } from '@/lib/sales/outbound'

// Upload da mídia + envio na Meta podem passar do limite padrão da função.
export const maxDuration = 60

export async function POST(req: NextRequest) {
  const auth = await requireMedscaleAdmin()
  if ('error' in auth) return auth.error

  const body = await req.json().catch(() => null)
  const leadId = typeof body?.leadId === 'string' ? body.leadId : null
  const request = parseOutboundRequest(body)
  if (!leadId || !request) return NextResponse.json({ error: 'Mensagem inválida.' }, { status: 400 })

  const result = await sendFromPanel({ leadId, request, userId: auth.user.id })
  return NextResponse.json(result, { status: result.ok ? 200 : result.status })
}
