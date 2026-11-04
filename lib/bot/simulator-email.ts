// E-mail de teste do simulador da Clara (/admin/clara/simulador). Quando o
// toggle está ligado e a Clara fecha uma solicitação de agendamento, o mesmo
// e-mail da produção vai para quem está simulando — nunca para a clínica.
// Fica fora de lib/llm/simulate.ts de propósito: a simulação continua sem
// conseguir enviar nada sozinha; só a rota chama isto.
//
// LGPD: log só com status. Nada de destinatário nem conteúdo.
import { createAdminClient } from '@/lib/supabase/server'
import { isMailerConfigured, sendMail } from '@/lib/email/mailer'
import { buildSchedulingRequestEmail } from '@/lib/email/templates/scheduling-request'
import { formatExternalRequestLines } from '@/lib/bot/unit-settings'
import type { AgentEffect } from '@/lib/llm/agent-plan'
import type { ExternalRequestSummary } from '@/types/database'

export interface SimulatorEmailOutcome {
  status: 'sent' | 'failed' | 'not_configured' | 'no_recipient'
  /** Quem recebeu o teste (o próprio usuário logado). */
  to: string | null
  /** Quantos endereços a unidade tem cadastrados — para quem iria em produção. */
  unit_emails: number
}

interface SimulatedRequest {
  workspace_id: string
  unit_name: string
  summary: ExternalRequestSummary
}

/** A solicitação que, em produção, dispararia o e-mail (handoff de agenda externa ou pendente). */
export function simulatedExternalRequest(effects: AgentEffect[]): SimulatedRequest | null {
  for (const e of effects) {
    if (e.kind === 'pending_request') return { workspace_id: e.workspace_id, unit_name: e.unit_name, summary: e.summary }
    if (e.kind === 'handoff' && e.summary) return { workspace_id: e.workspace_id, unit_name: e.unit_name, summary: e.summary }
  }
  return null
}

export async function sendSimulatorRequestEmail(input: {
  to: string | null | undefined
  request: SimulatedRequest
}): Promise<SimulatorEmailOutcome> {
  const { request } = input
  const to = input.to?.trim() || null

  const { data: unit, error } = await createAdminClient()
    .from('workspaces')
    .select('notification_emails')
    .eq('id', request.workspace_id)
    .maybeSingle()
  const unitEmails = error ? 0 : (unit?.notification_emails ?? []).length

  if (!to) return { status: 'no_recipient', to: null, unit_emails: unitEmails }
  if (!isMailerConfigured()) return { status: 'not_configured', to, unit_emails: unitEmails }

  const email = buildSchedulingRequestEmail({
    patientName: request.summary.full_name ?? null,
    unitName: request.unit_name,
    lines: formatExternalRequestLines(request.summary, request.unit_name),
    conversationUrl: null,
    hasCardPhoto: false,
    simulation: true,
  })

  const result = await sendMail({ to: [to], ...email })
  console.log(`[simulador] email_${result.sent ? 'sent' : 'failed'}`)
  return { status: result.sent ? 'sent' : 'failed', to, unit_emails: unitEmails }
}
