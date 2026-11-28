import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/server'
import { requireMedscaleAdmin } from '@/lib/admin/require-admin'
import { ensureWhatsAppTemplates } from '@/lib/meta/whatsapp-templates'
import { SALES_TEMPLATES } from '@/lib/sales/templates'
import { getSalesConnection } from '@/lib/sales/connection'
import { clearTemplateCache } from '@/lib/sales/meta'

export async function POST() {
  const auth = await requireMedscaleAdmin()
  if ('error' in auth) return auth.error

  const conn = await getSalesConnection()
  if (!conn) return NextResponse.json({ error: 'Número não conectado.' }, { status: 409 })

  const result = await ensureWhatsAppTemplates(conn.wabaId, conn.token, SALES_TEMPLATES)
  clearTemplateCache()
  if (result.failed.length === 0) {
    await createAdminClient()
      .from('sales_whatsapp_connection')
      .update({ templates_seeded_at: new Date().toISOString() })
      .eq('singleton', true)
  }
  return NextResponse.json({ ok: result.failed.length === 0, failed: result.failed })
}
