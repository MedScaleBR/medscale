import { NextRequest, NextResponse } from 'next/server'
import { requireCronAuth } from '@/lib/cron-auth'
import { createAdminClient } from '@/lib/supabase/server'
import { dispatchReturnReminders } from '@/lib/returns/dispatch'

// Até duas consultas ao ProDoctor por retorno, com 1 s entre elas.
export const maxDuration = 300
const BUDGET_MS = 260_000

// Disparado pelo pg_cron (supabase/cron.sql) de hora em hora, em dias úteis,
// das 10h às 15h de São Paulo. Avisa quem tem retorno chegando.
export async function POST(req: NextRequest) {
  const denied = requireCronAuth(req)
  if (denied) return denied

  try {
    // Só contagens: nenhum dado de paciente na resposta.
    return NextResponse.json(await dispatchReturnReminders(createAdminClient(), { deadline: Date.now() + BUDGET_MS }))
  } catch {
    console.error('[returns] rodada falhou')
    return NextResponse.json({ error: 'Falha ao enviar os lembretes de retorno.' }, { status: 500 })
  }
}
