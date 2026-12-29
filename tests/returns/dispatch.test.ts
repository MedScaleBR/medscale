import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createSupabaseMock, type SupabaseMockConfig } from '../helpers/supabase-mock'
import { ProdoctorUnavailableError } from '@/lib/prodoctor/client'
import type { ReturnSendResult } from '@/lib/whatsapp/send'

const g = vi.hoisted(() => ({ send: vi.fn(), state: vi.fn(), booked: vi.fn(), contact: vi.fn() }))
vi.mock('@/lib/whatsapp/send', () => ({ sendReturnReminderTemplate: g.send }))
vi.mock('@/lib/crypto', () => ({ decryptToken: (t: string) => t }))
vi.mock('@/lib/prodoctor/connection', () => ({ getProdoctorUnitState: g.state }))
vi.mock('@/lib/prodoctor/returns', () => ({ hasProdoctorAppointment: g.booked, getProdoctorPatientContact: g.contact }))
import { dispatchReturnReminders, nextAttempt } from '@/lib/returns/dispatch'

const NOW = new Date('2027-03-15T14:00:00Z') // segunda, 11h em SP
const reminder = (o: Record<string, unknown> = {}) => ({
  id: 'r1', workspace_id: 'w1', account_id: 'a1', patient_name: 'MARIA DA SILVA', patient_phone: '5511988887777',
  phone_key: '551188887777', patient_key: '551188887777|maria da silva', prodoctor_paciente_codigo: 55,
  due_date: '2027-03-28', send_from: '2027-03-13', consent: true, status: 'pending', created_at: '2026-12-28T15:00:00Z',
  return_reminder_sends: [], ...o,
})
const sent = (o: Record<string, unknown> = {}) => ({ attempt: 1, status: 'sent', reserved_at: '2027-03-07T14:00:00Z', sent_at: '2027-03-07T14:00:01Z', ...o })

async function run(opts: { reminders?: unknown[]; tables?: SupabaseMockConfig; claim?: unknown; now?: Date } = {}) {
  const mock = createSupabaseMock({
    return_reminders: { select: { data: opts.reminders ?? [reminder()] } },
    accounts: { select: { data: [{ id: 'a1', name: 'Clínica Centro', modules: ['return_reminders'], is_active: true }] } },
    bot_config: { select: { data: [{ account_id: 'a1', is_active: true, phone_number_id: 'pn', meta_token: 't' }] } },
    workspaces: { select: { data: [{ id: 'w1', is_active: true, booking_open_until: null }] } },
    conversations: { select: { data: [] }, insert: { data: { id: 'c-new' } } },
    appointments: { select: { data: [] } },
    ...opts.tables,
  })
  mock.rpc.mockResolvedValue({ data: 'claim' in opts ? opts.claim : 's1', error: null } as never)
  const summary = await dispatchReturnReminders(mock.client as never, { now: opts.now ?? NOW, sleep: async () => {} })
  return { mock, summary }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  g.send.mockResolvedValue({ kind: 'sent', messageId: 'wamid.1', waId: '551188887777' } satisfies ReturnSendResult)
  g.state.mockResolvedValue({ kind: 'off' })
  g.booked.mockResolvedValue(false)
  g.contact.mockResolvedValue({ nome: 'Maria', phone: null, blocked: false })
})

describe('envio do lembrete de retorno', () => {
  it('reserva antes de enviar, registra o envio e grava na conversa com o número da Meta', async () => {
    const order: string[] = []
    g.send.mockImplementation(async () => { order.push('send'); return { kind: 'sent', messageId: 'wamid.1', waId: '551188887777' } })
    const { mock, summary } = await run()
    expect(summary.sent).toBe(1)
    expect(mock.rpc).toHaveBeenCalledWith('claim_return_reminder_send', { p_reminder_id: 'r1', p_attempt: 1 })
    expect(mock.rpc.mock.invocationCallOrder[0]).toBeLessThan(g.send.mock.invocationCallOrder[0])
    expect(g.send.mock.calls[0][0]).toMatchObject({ reminderId: 'r1', params: ['Clínica Centro', 'Maria', 'março de 2027'] })
    expect(mock.callsTo('return_reminder_sends', 'update')[0].payload).toMatchObject({ status: 'sent', whatsapp_id: 'wamid.1' })
    expect(mock.callsTo('conversations', 'insert')[0].payload).toMatchObject({ patient_phone: '551188887777', workspace_id: 'w1' })
    const msg = mock.callsTo('messages', 'insert')[0].payload as Record<string, unknown>
    expect(msg).toMatchObject({ conversation_id: 'c-new', role: 'assistant' })
    expect(msg).not.toHaveProperty('whatsapp_id')
  })

  it('sem a reserva não envia', async () => {
    await run({ claim: null })
    expect(g.send).not.toHaveBeenCalled()
  })

  it('fora do horário não consulta nem envia', async () => {
    const { mock, summary } = await run({ now: new Date('2027-03-14T14:00:00Z') })
    expect(summary.outsideHours).toBe(true)
    expect(mock.calls).toHaveLength(0)
  })

  it('resposta incerta: fica reservado, sem reenvio nem registro de sucesso', async () => {
    g.send.mockResolvedValue({ kind: 'uncertain' })
    const { mock, summary } = await run()
    expect(summary).toMatchObject({ sent: 0, uncertain: 1 })
    expect(g.send).toHaveBeenCalledTimes(1)
    expect(mock.callsTo('return_reminder_sends', 'update')).toHaveLength(0)
    expect(mock.callsTo('messages', 'insert')).toHaveLength(0)
  })

  it('recusa da Meta marca failed com o código', async () => {
    g.send.mockResolvedValue({ kind: 'rejected', code: 132001 })
    const { mock } = await run()
    expect(mock.callsTo('return_reminder_sends', 'update')[0].payload).toEqual({ status: 'failed', error_code: 132001 })
  })

  const unit = (o: object) => ({ workspaces: { select: { data: [{ id: 'w1', is_active: true, booking_open_until: null, ...o }] } } })
  const conversation = (o: object) => ({ conversations: { select: { data: [{ id: 'c1', status: 'open', bot_paused: false, bot_paused_until: null, patient_phone: '551188887777', ...o }] } } })
  const appt = (name: string) => ({ appointments: { select: { data: [{ patient_name: name, patient_phone: '(11) 98888-7777' }] } } })
  it.each<[string, SupabaseMockConfig, string]>([
    ['agenda fechada para a data', unit({ booking_open_until: '2027-03-20' }), 'agenda_closed'],
    ['conversa pausada', conversation({ bot_paused: true }), 'paused'],
    ['conversa com a equipe', conversation({ status: 'handoff' }), 'paused'],
    ['consulta no MedScale', appt('Maria Silva'), 'has_appointment'],
    ['erro ao ler consultas', { appointments: { select: { error: { message: 'x' } } } }, 'check_failed'],
    ['Clara desligada', { bot_config: { select: { data: [{ account_id: 'a1', is_active: false, phone_number_id: 'pn', meta_token: 't' }] } } }, 'channel_off'],
  ])('não envia: %s', async (_n, tables, reason) => {
    const { mock, summary } = await run({ tables })
    expect(g.send).not.toHaveBeenCalled()
    expect(mock.rpc).not.toHaveBeenCalled()
    expect(summary.held).toEqual({ [reason]: 1 })
    expect(mock.callsTo('return_reminders', 'update')[0].payload).toMatchObject({ hold_reason: reason })
  })

  it('consulta de outra pessoa do mesmo telefone não impede', async () => {
    expect((await run({ tables: appt('João Silva') })).summary.sent).toBe(1)
  })

  it('módulo desligado: não mexe', async () => {
    const { mock } = await run({ tables: { accounts: { select: { data: [{ id: 'a1', name: 'C', modules: [], is_active: true }] } } } })
    expect(g.send).not.toHaveBeenCalled()
    expect(mock.callsTo('return_reminders', 'update')).toHaveLength(0)
  })

  describe('ProDoctor', () => {
    beforeEach(() => g.state.mockResolvedValue({ kind: 'on', conn: { workspaceId: 'w1' } }))
    it('confere do dia seguinte ao registro até um ano à frente e envia', async () => {
      expect((await run()).summary.sent).toBe(1)
      expect(g.booked).toHaveBeenCalledWith(expect.anything(), 55, '2026-12-29', '2028-03-14')
    })
    it('consulta marcada lá', async () => {
      g.booked.mockResolvedValue(true)
      expect((await run()).summary.held).toEqual({ has_appointment: 1 })
    })
    it('não aceita mensagens lá', async () => {
      g.contact.mockResolvedValue({ nome: 'M', phone: null, blocked: true })
      expect((await run()).summary.held).toEqual({ patient_blocked: 1 })
    })
    it('fora do ar: não envia e não insiste no próximo da mesma unidade', async () => {
      g.booked.mockRejectedValue(new ProdoctorUnavailableError('fora'))
      const { summary } = await run({ reminders: [reminder(), reminder({ id: 'r2' })] })
      expect(summary.held).toEqual({ prodoctor_unavailable: 2 })
      expect(g.booked).toHaveBeenCalledTimes(1)
      expect(g.send).not.toHaveBeenCalled()
    })
    it('conexão ilegível nunca vira "sem consulta"', async () => {
      g.state.mockResolvedValue({ kind: 'unavailable' })
      expect((await run()).summary.held).toEqual({ prodoctor_unavailable: 1 })
    })
    it('sem código do paciente não envia', async () => {
      expect((await run({ reminders: [reminder({ prodoctor_paciente_codigo: null })] })).summary.held).toEqual({ prodoctor_no_code: 1 })
    })
  })

  it('segunda tentativa: não sai se o paciente respondeu', async () => {
    const tables = { ...conversation({}), messages: { select: { data: [{ id: 'm1' }] } } }
    const { mock, summary } = await run({ reminders: [reminder({ return_reminder_sends: [sent()] })], tables })
    expect(summary.held).toEqual({ replied: 1 })
    expect(mock.callsTo('messages', 'select')[0].filters).toContainEqual(['gt', 'sent_at', '2027-03-07T14:00:01Z'])
  })

  it('segunda tentativa sai sem resposta', async () => {
    const { mock } = await run({ reminders: [reminder({ return_reminder_sends: [sent()] })] })
    expect(mock.rpc).toHaveBeenCalledWith('claim_return_reminder_send', { p_reminder_id: 'r1', p_attempt: 2 })
  })

  it('erro num retorno não para o próximo', async () => {
    g.send.mockRejectedValueOnce(new Error('boom'))
    expect((await run({ reminders: [reminder(), reminder({ id: 'r2' })] })).summary.sent).toBe(1)
  })
})

it('nextAttempt', () => {
  const at = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString()
  const s = (attempt: number, status: string, h: number) => ({ attempt, status, reserved_at: at(h) }) as never
  expect(nextAttempt([], NOW)).toBe(1)
  expect(nextAttempt([s(1, 'reserved', 999)], NOW)).toBeNull()
  expect(nextAttempt([s(1, 'failed', 2)], NOW)).toBeNull()
  expect(nextAttempt([s(1, 'failed', 21)], NOW)).toBe(1)
  expect(nextAttempt([s(1, 'sent', 24 * 6)], NOW)).toBeNull()
  expect(nextAttempt([s(1, 'undelivered', 24 * 7)], NOW)).toBe(2)
  expect(nextAttempt([s(1, 'sent', 999), s(2, 'sent', 500)], NOW)).toBeNull()
})
