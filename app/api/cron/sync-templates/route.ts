import { NextRequest, NextResponse } from 'next/server'
import { requireCronAuth } from '@/lib/cron-auth'
import { createAdminClient } from '@/lib/supabase/server'
import { syncTemplateStatus } from '@/lib/whatsapp/templates/ensure'

const STALE_DAYS = 7

// Disparado pelo Supabase pg_cron (ver supabase/cron.sql) uma vez por dia.
// Rede de segurança do webhook de status de template: revisita na Meta as
// WABAs com template em aprovação, com erro ou sem sincronizar há uma semana.
export async function POST(req: NextRequest) {
  const denied = requireCronAuth(req)
  if (denied) return denied

  const supabase = createAdminClient()
  const staleBefore = new Date(Date.now() - STALE_DAYS * 24 * 60 * 60 * 1000).toISOString()

  const { data: rows, error } = await supabase
    .from('whatsapp_templates')
    .select('waba_id')
    .or(`status.in.(pending,error),last_synced_at.is.null,last_synced_at.lt.${staleBefore}`)

  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  const wabaIds = [...new Set((rows ?? []).map((r) => r.waba_id))]
  // Em série: cada WABA é uma listagem na Graph API, sem pressa e sem rajada.
  for (const wabaId of wabaIds) {
    await syncTemplateStatus(wabaId)
  }

  return NextResponse.json({ synced: wabaIds.length })
}
