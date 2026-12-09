import { NextRequest, NextResponse } from 'next/server'
import { listLocais } from '@/lib/prodoctor/catalog'
import { prodoctorErrorText } from '@/lib/prodoctor/client'
import { authorizeProdoctorAdmin, loadSavedCredentials, loadUnit, unitNotFound } from '@/lib/prodoctor/route-helpers'

// Testa as credenciais (digitadas ou salvas) listando os locais. 200 nos dois casos.
export async function POST(req: NextRequest) {
  const auth = await authorizeProdoctorAdmin(req)
  if ('error' in auth) return auth.error
  const { session, admin } = auth

  const body = (await req.json().catch(() => null)) as
    { workspaceId?: unknown; apiKey?: unknown; apiPassword?: unknown } | null
  const workspaceId = typeof body?.workspaceId === 'string' ? body.workspaceId : ''
  if (!workspaceId) return NextResponse.json({ error: 'Unidade obrigatória.' }, { status: 400 })

  const unit = await loadUnit(admin, session.accountId, workspaceId)
  if (!unit) return unitNotFound()

  const typedKey = typeof body?.apiKey === 'string' ? body.apiKey.trim().slice(0, 200) : ''
  const typedPassword = typeof body?.apiPassword === 'string' ? body.apiPassword.trim().slice(0, 200) : ''
  const saved = !typedKey || !typedPassword ? await loadSavedCredentials(admin, workspaceId) : null
  const apiKey = typedKey || saved?.apiKey
  const apiPassword = typedPassword || saved?.apiPassword
  if (!apiKey || !apiPassword) {
    return NextResponse.json({ error: 'Informe a chave e a senha do ProDoctor.' }, { status: 400 })
  }

  try {
    return NextResponse.json({ ok: true, locais: await listLocais({ apiKey, apiPassword }) })
  } catch (err) {
    return NextResponse.json({ ok: false, error: prodoctorErrorText(err) })
  }
}
