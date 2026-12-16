import { NextRequest, NextResponse } from 'next/server'
import { requireCronAuth } from '@/lib/cron-auth'
import { createAdminClient } from '@/lib/supabase/server'
import { syncProdoctorAgenda } from '@/lib/prodoctor/agenda-sync'

// Rodada completa: 31 chamadas por unidade, com 1 s entre elas.
export const maxDuration = 300
// Margem para gravar o fim da rodada antes de a função ser encerrada.
const BUDGET_MS = 260_000

// Disparado pelo pg_cron (supabase/cron.sql): minutos 5, 20 e 35 com
// {"full": false} (hoje até +2) e minuto 50 com {"full": true} (hoje até +30),
// antes dos lembretes do ponto. O alcance vem do corpo, não do relógio.
export async function POST(req: NextRequest) {
  const denied = requireCronAuth(req)
  if (denied) return denied

  const body = await req.json().catch(() => ({}))
  const full = body?.full === true

  try {
    const summary = await syncProdoctorAgenda(createAdminClient(), { full, deadline: Date.now() + BUDGET_MS })
    // Só ids, resultados e contagens.
    return NextResponse.json(summary)
  } catch {
    console.error('[prodoctor-agenda] rodada falhou ao listar as unidades')
    return NextResponse.json({ error: 'Falha ao sincronizar a agenda do ProDoctor.' }, { status: 500 })
  }
}
