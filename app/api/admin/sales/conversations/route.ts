import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/server'
import { requireMedscaleAdmin } from '@/lib/admin/require-admin'
import { parseOutboundRequest, sendFromPanel } from '@/lib/sales/outbound'
import { normalizeLeadPhone } from '@/lib/sales/rules'

// Nova conversa: sempre começa por template (não há janela aberta).
export async function POST(req: NextRequest) {
  const auth = await requireMedscaleAdmin()
  if ('error' in auth) return auth.error

  const body = await req.json().catch(() => null)
  const phone = normalizeLeadPhone(String(body?.phone ?? ''))
  if (!phone) return NextResponse.json({ error: 'Telefone inválido.' }, { status: 400 })
  const request = parseOutboundRequest({ ...body, type: 'template' })
  if (!request) return NextResponse.json({ error: 'Escolha um template.' }, { status: 400 })

  const { data: lead, error } = await createAdminClient()
    .from('sales_leads')
    .upsert({ phone }, { onConflict: 'phone' })
    .select('id')
    .single()
  if (error || !lead) return NextResponse.json({ error: error?.message ?? 'Falha ao criar a conversa.' }, { status: 500 })

  const result = await sendFromPanel({ leadId: lead.id, request, userId: auth.user.id })
  if (!result.ok) return NextResponse.json({ ...result, leadId: lead.id }, { status: result.status })
  return NextResponse.json({ ok: true, leadId: lead.id })
}
