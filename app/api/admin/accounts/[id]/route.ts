import { NextRequest, NextResponse, after } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import type { Database } from '@/types/database'
import { ensureTemplates } from '@/lib/whatsapp/templates/ensure'

type AccountUpdate = Database['public']['Tables']['accounts']['Update']

// Módulos que dependem de template do WhatsApp (lembrete e avisos de vaga).
const TEMPLATE_MODULES = ['agenda', 'waitlist']

async function requireMedscaleAdmin() {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }

  const { data: isAdmin } = await supabase.rpc('is_medscale_admin')
  if (!isAdmin) return { error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }

  return { supabase }
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const result = await requireMedscaleAdmin()
  if ('error' in result) return result.error
  const { supabase } = result

  const body = await req.json()
  const update: AccountUpdate = {}
  for (const field of ['name', 'plan', 'modules', 'is_active', 'max_workspaces', 'max_members', 'billing_email'] as const) {
    if (field in body) update[field] = body[field]
  }

  let previousModules: string[] | null = null
  if (Array.isArray(update.modules)) {
    const { data: current } = await supabase.from('accounts').select('modules').eq('id', id).maybeSingle()
    previousModules = (current?.modules as string[] | null) ?? []
  }

  const { data, error } = await supabase.from('accounts').update(update).eq('id', id).select().single()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  // Ativou agenda ou lista de espera: cria os templates na WABA depois da resposta.
  const nextModules = (update.modules ?? []) as string[]
  const before = previousModules
  if (before && TEMPLATE_MODULES.some((m) => nextModules.includes(m) && !before.includes(m))) {
    after(() => ensureTemplates(id))
  }

  return NextResponse.json(data)
}
