import { NextRequest, NextResponse } from 'next/server'
import { requireModule, requireWorkspaceSession } from '@/lib/session/api'
import { createAdminClient } from '@/lib/supabase/server'

/** Encerra um retorno em aberto: já marcou, já ligaram ou foi registrado por engano. */
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const result = await requireWorkspaceSession(req)
  if ('error' in result) return result.error
  const { session } = result
  const moduleCheck = requireModule(session, 'return_reminders')
  if (moduleCheck) return moduleCheck

  const { data, error } = await createAdminClient()
    .from('return_reminders')
    .update({ status: 'closed' })
    .eq('id', id)
    .eq('workspace_id', session.workspaceId)
    .eq('status', 'pending')
    .select('id')
  if (error) return NextResponse.json({ error: 'Não foi possível encerrar o retorno.' }, { status: 500 })
  if (!data?.length) return NextResponse.json({ error: 'Retorno não encontrado ou já encerrado.' }, { status: 404 })
  return NextResponse.json({ ok: true })
}
