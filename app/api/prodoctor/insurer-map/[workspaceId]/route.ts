import { NextRequest, NextResponse } from 'next/server'
import { parseInsurerMapBody } from '@/lib/prodoctor/validate'
import { authorizeProdoctorAdmin, loadUnit, unitNotFound, type Admin } from '@/lib/prodoctor/route-helpers'

async function listItems(admin: Admin, accountId: string, workspaceId: string) {
  const [{ data: insurers }, { data: map }] = await Promise.all([
    admin.from('health_insurers').select('id, name').eq('account_id', accountId).order('name', { ascending: true }),
    admin.from('prodoctor_insurer_map').select('insurer_id, convenio_codigo, convenio_nome').eq('workspace_id', workspaceId),
  ])
  const byInsurer = new Map((map ?? []).map((m) => [m.insurer_id, m]))
  return (insurers ?? []).map((i) => {
    const m = byInsurer.get(i.id)
    return {
      insurerId: i.id,
      insurerName: i.name,
      convenioCodigo: m?.convenio_codigo ?? null,
      convenioNome: m?.convenio_nome ?? null,
    }
  })
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await params
  const auth = await authorizeProdoctorAdmin(req)
  if ('error' in auth) return auth.error
  const { session, admin } = auth
  if (!(await loadUnit(admin, session.accountId, workspaceId))) return unitNotFound()
  return NextResponse.json({ items: await listItems(admin, session.accountId, workspaceId) })
}

// Substitui o mapeamento da unidade; convenioCodigo null = remove o vínculo.
export async function PUT(req: NextRequest, { params }: { params: Promise<{ workspaceId: string }> }) {
  const { workspaceId } = await params
  const auth = await authorizeProdoctorAdmin(req)
  if ('error' in auth) return auth.error
  const { session, admin } = auth
  if (!(await loadUnit(admin, session.accountId, workspaceId))) return unitNotFound()

  const parsed = parseInsurerMapBody(await req.json().catch(() => null))
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })

  const { data: insurers } = await admin.from('health_insurers').select('id').eq('account_id', session.accountId)
  const valid = new Set((insurers ?? []).map((i) => i.id))
  if (parsed.value.some((i) => !valid.has(i.insurerId))) {
    return NextResponse.json({ error: 'Convênio não encontrado nesta conta.' }, { status: 400 })
  }

  const kept = parsed.value.filter((i) => i.convenioCodigo !== null)
  if (kept.length > 0) {
    const { error } = await admin.from('prodoctor_insurer_map').upsert(
      kept.map((i) => ({
        workspace_id: workspaceId,
        insurer_id: i.insurerId,
        convenio_codigo: i.convenioCodigo as number,
        convenio_nome: i.convenioNome,
      })),
      { onConflict: 'workspace_id,insurer_id' },
    )
    if (error) return NextResponse.json({ error: 'Não foi possível salvar o mapeamento.' }, { status: 500 })
  }

  let del = admin.from('prodoctor_insurer_map').delete().eq('workspace_id', workspaceId)
  if (kept.length > 0) del = del.not('insurer_id', 'in', `(${kept.map((i) => i.insurerId).join(',')})`)
  const { error: delError } = await del
  if (delError) return NextResponse.json({ error: 'Não foi possível salvar o mapeamento.' }, { status: 500 })

  return NextResponse.json({ items: await listItems(admin, session.accountId, workspaceId) })
}
