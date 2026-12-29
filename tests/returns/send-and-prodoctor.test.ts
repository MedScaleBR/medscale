import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const request = vi.hoisted(() => vi.fn())
vi.mock('@/lib/prodoctor/client', async (original) => ({ ...(await original<object>()), prodoctorRequest: request }))
import { sendReturnReminderTemplate } from '@/lib/whatsapp/send'
import { getProdoctorPatientContact, hasProdoctorAppointment } from '@/lib/prodoctor/returns'
import { POST } from '@/app/api/cron/return-reminders/route'

const conn = { localCodigo: 3, usuarioCodigo: 7 } as never
const params = { to: '55', phoneNumberId: 'pn', token: 't', reminderId: 'r1', params: ['C', 'Maria', 'abril de 2027'] }
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })

describe('envio do template', () => {
  beforeEach(() => vi.stubGlobal('fetch', vi.fn()))
  afterEach(() => vi.unstubAllGlobals())

  it('manda os dois botões com o id do retorno', async () => {
    vi.mocked(fetch).mockResolvedValue(reply(200, { messages: [{ id: 'wamid.1' }], contacts: [{ wa_id: '551188887777' }] }))
    expect(await sendReturnReminderTemplate(params)).toEqual({ kind: 'sent', messageId: 'wamid.1', waId: '551188887777' })
    const { template } = JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body))
    expect(template.name).toBe('return_reminder')
    expect(template.components.slice(1).map((c: { index: string; parameters: { payload: string }[] }) => [c.index, c.parameters[0].payload]))
      .toEqual([['0', 'return_book:r1'], ['1', 'return_optout:r1']])
  })
  it('4xx é recusa; 5xx, rede e corpo ilegível nunca viram "não saiu"', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(reply(400, { error: { code: 132001 } }))
    expect(await sendReturnReminderTemplate(params)).toEqual({ kind: 'rejected', code: 132001 })
    vi.mocked(fetch).mockResolvedValueOnce(reply(503, {}))
    expect(await sendReturnReminderTemplate(params)).toEqual({ kind: 'uncertain' })
    vi.mocked(fetch).mockRejectedValueOnce(new Error('timeout'))
    expect(await sendReturnReminderTemplate(params)).toEqual({ kind: 'uncertain' })
    vi.mocked(fetch).mockResolvedValueOnce(new Response('<html>', { status: 200 }))
    expect(await sendReturnReminderTemplate(params)).toEqual({ kind: 'sent', messageId: null, waId: null })
  })
})

describe('leituras do ProDoctor', () => {
  const ag = (o: object = {}) => ({ agendamentos: [{ usuario: { codigo: 7 }, paciente: { codigo: 55 }, ...o }] })
  it.each<[string, unknown, boolean]>([
    ['com consulta', ag(), true],
    ['faltou', ag({ estadoAgendaConsulta: { faltou: true } }), false],
    ['outro médico', ag({ usuario: { codigo: 9 } }), false],
    ['outro paciente', ag({ paciente: { codigo: 1 } }), false],
    ['vazio', { agendamentos: [] }, false],
  ])('consulta: %s', async (_n, payload, expected) => {
    request.mockResolvedValue(payload)
    expect(await hasProdoctorAppointment(conn, 55, '2027-01-01', '2027-12-31')).toBe(expected)
    expect(request.mock.lastCall?.[3]).toMatchObject({ periodo: { dataInicial: '01/01/2027', dataFinal: '31/12/2027' }, localProDoctor: { codigo: 3 } })
  })
  it('resposta não reconhecida lança', async () => {
    request.mockResolvedValue({})
    await expect(hasProdoctorAppointment(conn, 55, '2027-01-01', '2027-12-31')).rejects.toThrow()
    await expect(getProdoctorPatientContact(conn, 55)).rejects.toThrow()
  })
  it('prefere o celular e respeita "não aceita mensagens"', async () => {
    request.mockResolvedValue({ paciente: { codigo: 55, nome: 'Maria', telefone1: { numero: '(11) 3333-4444' }, telefone2: { numero: '(11) 98888-7777' }, envioMensagemConfirmacao: 2 } })
    expect(await getProdoctorPatientContact(conn, 55)).toEqual({ nome: 'Maria', phone: '11988887777', blocked: true })
  })
})

it('cron exige o segredo', async () => {
  const res = await POST(new Request('https://app.test/api/cron/return-reminders', { method: 'POST' }) as never)
  expect(res.status).toBe(401)
})
