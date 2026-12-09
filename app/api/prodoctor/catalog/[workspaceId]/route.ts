import { NextRequest, NextResponse } from 'next/server'
import { listConvenios, listLocais, listUsuarios } from '@/lib/prodoctor/catalog'
import { prodoctorErrorText } from '@/lib/prodoctor/client'
import { authorizeProdoctorAdmin, loadSavedCredentials, loadUnit, unitNotFound } from '@/lib/prodoctor/route-helpers'

export async function GET(req: NextRequest, { params }: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await params
  const auth = await authorizeProdoctorAdmin(req)
  if ('error' in auth) return auth.error
  const { session, admin } = auth

  const unit = await loadUnit(admin, session.accountId, workspaceId)
  if (!unit) return unitNotFound()

  const kind = req.nextUrl.searchParams.get('kind')
  if (kind !== 'locais' && kind !== 'usuarios' && kind !== 'convenios') {
    return NextResponse.json({ error: 'Tipo de lista inválido.' }, { status: 400 })
  }

  const creds = await loadSavedCredentials(admin, workspaceId)
  if (!creds) return NextResponse.json({ error: 'Salve a chave e a senha do ProDoctor primeiro.' }, { status: 400 })

  try {
    if (kind === 'locais') return NextResponse.json({ items: await listLocais(creds) })
    if (kind === 'usuarios') return NextResponse.json({ items: await listUsuarios(creds) })
    const { data } = await admin
      .from('prodoctor_connections')
      .select('local_codigo, usuario_codigo')
      .eq('workspace_id', workspaceId)
      .maybeSingle()
    return NextResponse.json({
      items: await listConvenios(creds, {
        localCodigo: data?.local_codigo ?? undefined,
        usuarioCodigo: data?.usuario_codigo ?? undefined,
      }),
    })
  } catch (err) {
    return NextResponse.json({ error: prodoctorErrorText(err) }, { status: 502 })
  }
}
