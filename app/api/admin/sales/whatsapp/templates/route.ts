import { NextResponse } from 'next/server'
import * as Sentry from '@sentry/nextjs'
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
    const { error } = await createAdminClient()
      .from('sales_whatsapp_connection')
      .update({ templates_seeded_at: new Date().toISOString() })
      .eq('singleton', true)
    if (error) {
      Sentry.captureMessage('Falha ao marcar templates comerciais como criados', {
        level: 'warning',
        tags: { area: 'sales', flow: 'templates' },
        extra: { message: error.message },
      })
      return NextResponse.json({ ok: false, failed: [], error: error.message }, { status: 500 })
    }
  }
  return NextResponse.json({ ok: result.failed.length === 0, failed: result.failed })
}
