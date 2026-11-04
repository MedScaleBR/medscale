import { describe, it, expect, beforeEach, vi } from 'vitest'

type Mail = { to: string[]; subject: string; html: string; text: string }
const sendMail = vi.hoisted(() => vi.fn<(mail: Mail) => Promise<{ sent: boolean }>>(async () => ({ sent: true })))
const mailerConfigured = vi.hoisted(() => ({ value: true }))
const unitRow = vi.hoisted(() => ({ value: { notification_emails: ['a@clinica.com', 'b@clinica.com'] } as unknown }))

vi.mock('@/lib/email/mailer', () => ({
  sendMail,
  isMailerConfigured: () => mailerConfigured.value,
}))
vi.mock('@/lib/supabase/server', () => ({
  createAdminClient: () => ({
    from: () => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: unitRow.value, error: null }) }) }),
    }),
  }),
}))

import { sendSimulatorRequestEmail, simulatedExternalRequest } from '@/lib/bot/simulator-email'
import { buildSchedulingRequestEmail } from '@/lib/email/templates/scheduling-request'
import type { AgentEffect } from '@/lib/llm/agent-plan'
import type { ExternalRequestSummary } from '@/types/database'

const W1 = '22222222-2222-4222-8222-222222222222'
const SUMMARY = { full_name: 'Maria Teste', insurance_card_number: '123456' } as unknown as ExternalRequestSummary
const REQUEST = { workspace_id: W1, unit_name: 'IAD Lauro', summary: SUMMARY }

describe('simulatedExternalRequest', () => {
  it('pega handoff de agenda externa (com resumo) ou solicitação pendente', () => {
    const handoff = { kind: 'handoff', reason: 'external_scheduling', workspace_id: W1, unit_name: 'IAD Lauro', summary: SUMMARY } as AgentEffect
    const pending = { kind: 'pending_request', workspace_id: W1, unit_name: 'IAD Lauro', summary: SUMMARY } as AgentEffect
    expect(simulatedExternalRequest([handoff])).toEqual(REQUEST)
    expect(simulatedExternalRequest([pending])).toEqual(REQUEST)
  })

  it('ignora handoff comum (sem resumo) e agendamento normal', () => {
    const handoff = { kind: 'handoff', reason: 'user_request', workspace_id: W1, unit_name: 'IAD Lauro', summary: null } as AgentEffect
    const book = { kind: 'book', workspace_id: W1 } as unknown as AgentEffect
    expect(simulatedExternalRequest([handoff, book])).toBeNull()
  })
})

describe('sendSimulatorRequestEmail', () => {
  beforeEach(() => {
    sendMail.mockClear()
    mailerConfigured.value = true
    unitRow.value = { notification_emails: ['a@clinica.com', 'b@clinica.com'] }
  })

  it('envia só para quem está simulando, marcado como simulação e sem link', async () => {
    const r = await sendSimulatorRequestEmail({ to: 'staff@medscale.com', request: REQUEST })

    expect(r).toEqual({ status: 'sent', to: 'staff@medscale.com', unit_emails: 2 })
    expect(sendMail).toHaveBeenCalledTimes(1)
    const mail = sendMail.mock.calls[0][0]
    expect(mail.to).toEqual(['staff@medscale.com'])
    expect(mail.subject).toMatch(/^\[SIMULAÇÃO\] Nova solicitação de agendamento — Maria Teste — IAD Lauro$/)
    expect(mail.text).toContain('simulador da Clara')
    expect(mail.text).not.toContain('Abrir conversa')
    expect(mail.html).not.toContain('href=')
  })

  it('sem e-mail no usuário ou sem SMTP: não envia e diz o motivo', async () => {
    expect(await sendSimulatorRequestEmail({ to: null, request: REQUEST })).toMatchObject({ status: 'no_recipient' })
    mailerConfigured.value = false
    expect(await sendSimulatorRequestEmail({ to: 'staff@medscale.com', request: REQUEST })).toMatchObject({ status: 'not_configured' })
    expect(sendMail).not.toHaveBeenCalled()
  })

  it('falha no SMTP vira status failed; unidade sem e-mails conta zero', async () => {
    sendMail.mockResolvedValueOnce({ sent: false })
    unitRow.value = null
    expect(await sendSimulatorRequestEmail({ to: 'staff@medscale.com', request: REQUEST })).toEqual({
      status: 'failed',
      to: 'staff@medscale.com',
      unit_emails: 0,
    })
  })
})

describe('buildSchedulingRequestEmail — produção continua igual', () => {
  it('sem simulação: assunto sem marca e com o link da conversa', () => {
    const e = buildSchedulingRequestEmail({
      patientName: 'Maria',
      unitName: 'IAD Lauro',
      lines: ['Nome: Maria'],
      conversationUrl: 'https://app.medscale.com/bot?c=1',
      hasCardPhoto: false,
    })
    expect(e.subject).toBe('Nova solicitação de agendamento — Maria — IAD Lauro')
    expect(e.text).toContain('Abrir conversa: https://app.medscale.com/bot?c=1')
    expect(e.text).not.toContain('simulador')
    expect(e.html).toContain('href="https://app.medscale.com/bot?c=1"')
  })
})
