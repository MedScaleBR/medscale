import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createSupabaseMock, type SupabaseMock } from '../helpers/supabase-mock'

const g = vi.hoisted(() => ({ supabase: null as unknown as SupabaseMock }))
vi.mock('@/lib/supabase/server', () => ({ createAdminClient: () => g.supabase.client }))
const sendHandoffPush = vi.hoisted(() => vi.fn(async () => undefined))
vi.mock('@/lib/push/send', () => ({ sendHandoffPush }))

const mailer = vi.hoisted(() => ({
  isMailerConfigured: vi.fn(() => true),
  sendMail: vi.fn<(m: { to: string[]; subject: string; text: string; html: string }) => Promise<{ sent: boolean }>>(async () => ({ sent: true })),
}))
vi.mock('@/lib/email/mailer', () => mailer)

import { escalateProdoctorFailure } from '@/lib/prodoctor/notify'

const INPUT = { accountId: 'acc1', workspaceId: 'w1', conversationId: 'c1', detail: 'Feriado na data escolhida' }

beforeEach(() => {
  vi.clearAllMocks()
  g.supabase = createSupabaseMock({
    conversations: { update: { data: { patient_phone: '5511988887777' } } },
    handoff_logs: { insert: { data: null } },
  })
})

describe('escalateProdoctorFailure', () => {
  it('pausa a conversa, registra o motivo e avisa a unidade', async () => {
    await escalateProdoctorFailure(INPUT)

    const update = g.supabase.callsTo('conversations', 'update')[0]
    expect(update.payload).toEqual({ status: 'handoff', bot_paused: true, workspace_id: 'w1' })
    expect(update.filters).toContainEqual(['eq', 'id', 'c1'])
    expect(g.supabase.callsTo('handoff_logs', 'insert')[0].payload).toMatchObject({
      workspace_id: 'w1',
      conversation_id: 'c1',
      patient_phone: '5511988887777',
      trigger_reason: 'prodoctor_falha',
      flagged_content: 'Feriado na data escolhida',
    })
    expect(sendHandoffPush).toHaveBeenCalledWith('w1', expect.objectContaining({ body: 'ProDoctor: Feriado na data escolhida' }))
  })

  it('nunca lança, mesmo com banco e push falhando', async () => {
    g.supabase = { client: { from: () => { throw new Error('db down') } } } as unknown as SupabaseMock
    sendHandoffPush.mockRejectedValueOnce(new Error('push down'))

    await expect(escalateProdoctorFailure(INPUT)).resolves.toBeUndefined()
  })

  function withEmails(emails: string[]) {
    g.supabase = createSupabaseMock({
      conversations: {
        update: { data: { patient_phone: '5511988887777' } },
        select: { data: { patient_phone: '5511988887777', patients: { full_name: 'Maria <b>Souza</b>', birth_date: '1980-05-03' } } },
      },
      handoff_logs: { insert: { data: null } },
      workspaces: { select: { data: { name: 'Clínica Centro', notification_emails: emails } } },
    })
  }

  it('manda e-mail para os endereços da unidade, com o que a recepção precisa', async () => {
    withEmails(['recepcao@clinica.com.br'])
    await escalateProdoctorFailure({ ...INPUT, requestedStart: new Date('2027-01-08T13:00:00Z') })

    expect(mailer.sendMail).toHaveBeenCalledTimes(1)
    const mail = mailer.sendMail.mock.calls[0][0]
    expect(mail.to).toEqual(['recepcao@clinica.com.br'])
    expect(mail.subject).toBe('Ação necessária: agendamento não concluído — Clínica Centro')
    expect(mail.text).toContain('Horário pedido: 08/01/2027 às 10:00')
    expect(mail.text).toContain('Nascimento: 03/05/1980')
    expect(mail.text).toContain('Telefone: +5511988887777')
    expect(mail.text).toContain('Motivo: Feriado na data escolhida')
    expect(mail.text).toContain('/bot?c=c1')
    expect(mail.html).not.toContain('<b>Souza')
  })

  it('sem e-mail cadastrado não manda; erro no envio não lança', async () => {
    withEmails([])
    await escalateProdoctorFailure(INPUT)
    expect(mailer.sendMail).not.toHaveBeenCalled()

    withEmails(['a@b.com'])
    mailer.sendMail.mockRejectedValueOnce(new Error('smtp'))
    await expect(escalateProdoctorFailure(INPUT)).resolves.toBeUndefined()
  })

  it('SMTP travado não segura a resposta ao paciente', async () => {
    withEmails(['a@b.com'])
    mailer.sendMail.mockImplementationOnce(() => new Promise(() => {}))
    vi.useFakeTimers()
    try {
      const done = escalateProdoctorFailure(INPUT)
      await vi.advanceTimersByTimeAsync(8000)
      await expect(done).resolves.toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })
})
