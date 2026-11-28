import { NextRequest, NextResponse } from 'next/server'
import { randomUUID } from 'crypto'
import { createAdminClient } from '@/lib/supabase/server'
import { requireMedscaleAdmin } from '@/lib/admin/require-admin'
import { extensionForMime, SALES_MEDIA_BUCKET, validateOutboundMedia } from '@/lib/sales/rules'

// O arquivo vai do navegador direto para o bucket (a função da Vercel aceita
// ~4,5 MB de corpo; documento pode ter 100 MB). Aqui só validamos e assinamos.
export async function POST(req: NextRequest) {
  const auth = await requireMedscaleAdmin()
  if ('error' in auth) return auth.error

  const body = await req.json().catch(() => null)
  const leadId = typeof body?.leadId === 'string' ? body.leadId : null
  const mime = typeof body?.mime === 'string' ? body.mime : ''
  const size = Number(body?.size)
  if (!leadId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(leadId) || !Number.isFinite(size)) return NextResponse.json({ error: 'Arquivo inválido.' }, { status: 400 })

  const check = validateOutboundMedia(mime, size)
  if (!check.ok) return NextResponse.json({ error: check.error }, { status: 400 })

  const path = `${leadId}/${randomUUID()}.${extensionForMime(mime)}`
  const { data, error } = await createAdminClient().storage.from(SALES_MEDIA_BUCKET).createSignedUploadUrl(path)
  if (error || !data) return NextResponse.json({ error: error?.message ?? 'Falha ao preparar o envio.' }, { status: 500 })
  return NextResponse.json({ path, token: data.token })
}
