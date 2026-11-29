import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/server'
import { requireMedscaleAdmin } from '@/lib/admin/require-admin'
import { parseOutboundRequest, sendFromPanel } from '@/lib/sales/outbound'
import { leadPhoneVariants, normalizeLeadPhone } from '@/lib/sales/rules'

// Nova conversa: sempre começa por template (não há janela aberta).
export async function POST(req: NextRequest) {
  const auth = await requireMedscaleAdmin()
  if ('error' in auth) return auth.error

  const body = await req.json().catch(() => null)
  const phone = normalizeLeadPhone(String(body?.phone ?? ''))
  if (!phone) return NextResponse.json({ error: 'Telefone inválido.' }, { status: 400 })
  const request = parseOutboundRequest({ ...body, type: 'template' })
  if (!request) return NextResponse.json({ error: 'Escolha um template.' }, { status: 400 })

  // Reaproveita o lead que já existe com o mesmo celular com/sem o 9, para não
  // abrir uma segunda conversa com a mesma pessoa.
  const supabase = createAdminClient()
  const { data: existing, error: findError } = await supabase
    .from('sales_leads')
    .select('id')
    .in('phone', leadPhoneVariants(phone))
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle()
  if (findError) return NextResponse.json({ error: findError.message }, { status: 500 })

  const { data: lead, error } = existing
    ? { data: existing, error: null }
    : await supabase.from('sales_leads').upsert({ phone }, { onConflict: 'phone' }).select('id').single()
  if (error || !lead) return NextResponse.json({ error: error?.message ?? 'Falha ao criar a conversa.' }, { status: 500 })

  const result = await sendFromPanel({ leadId: lead.id, request, userId: auth.user.id })
  if (!result.ok) return NextResponse.json({ ...result, leadId: lead.id }, { status: result.status })
  return NextResponse.json({ ok: true, leadId: lead.id })
}
