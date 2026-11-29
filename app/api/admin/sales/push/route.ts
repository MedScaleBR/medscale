import { NextRequest, NextResponse } from 'next/server'
import { requireMedscaleAdmin } from '@/lib/admin/require-admin'

// Aparelhos dos sócios que recebem push das conversas comerciais. Tabela
// própria: push_subscriptions das clínicas exige workspace.
export async function POST(req: NextRequest) {
  const auth = await requireMedscaleAdmin()
  if ('error' in auth) return auth.error

  const body = await req.json().catch(() => null)
  const endpoint = body?.endpoint
  const p256dh = body?.keys?.p256dh
  const key = body?.keys?.auth
  if (typeof endpoint !== 'string' || typeof p256dh !== 'string' || typeof key !== 'string') {
    return NextResponse.json({ error: 'endpoint e keys (p256dh, auth) são obrigatórios' }, { status: 400 })
  }

  const { error } = await auth.supabase.from('sales_push_subscriptions').upsert(
    {
      user_id: auth.user.id,
      endpoint,
      p256dh,
      auth: key,
      user_agent: typeof body?.userAgent === 'string' ? body.userAgent.slice(0, 500) : null,
    },
    { onConflict: 'endpoint' }
  )
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true }, { status: 201 })
}

export async function DELETE(req: NextRequest) {
  const auth = await requireMedscaleAdmin()
  if ('error' in auth) return auth.error
  const body = await req.json().catch(() => null)
  if (typeof body?.endpoint !== 'string') return NextResponse.json({ error: 'endpoint é obrigatório' }, { status: 400 })
  await auth.supabase.from('sales_push_subscriptions').delete().eq('endpoint', body.endpoint).eq('user_id', auth.user.id)
  return NextResponse.json({ ok: true })
}
