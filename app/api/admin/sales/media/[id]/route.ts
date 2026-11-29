import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/server'
import { requireMedscaleAdmin } from '@/lib/admin/require-admin'
import { SALES_MEDIA_BUCKET } from '@/lib/sales/rules'

const TTL_SECONDS = 300

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireMedscaleAdmin()
  if ('error' in auth) return auth.error
  const { id } = await params

  const supabase = createAdminClient()
  const { data: msg } = await supabase.from('sales_messages').select('media_path').eq('id', id).maybeSingle()
  if (!msg?.media_path) return NextResponse.json({ error: 'Mídia indisponível.' }, { status: 404 })

  const { data, error } = await supabase.storage.from(SALES_MEDIA_BUCKET).createSignedUrl(msg.media_path, TTL_SECONDS)
  if (error || !data) return NextResponse.json({ error: 'Mídia indisponível.' }, { status: 404 })
  return NextResponse.redirect(data.signedUrl, 302)
}
