import { NextRequest, NextResponse } from 'next/server'
import { requireMedscaleAdmin } from '@/lib/admin/require-admin'
import { ensureTemplates } from '@/lib/whatsapp/templates/ensure'

// Botão "Sincronizar templates" do /admin: cria o que falta na WABA da account
// e atualiza o status de tudo. Só admin MedScale.
export async function POST(req: NextRequest) {
  const auth = await requireMedscaleAdmin()
  if ('error' in auth) return auth.error

  const body = await req.json().catch(() => null)
  const accountId = typeof body?.accountId === 'string' ? body.accountId : null
  if (!accountId) return NextResponse.json({ error: 'accountId é obrigatório' }, { status: 400 })

  const results = await ensureTemplates(accountId)
  return NextResponse.json({ results })
}
