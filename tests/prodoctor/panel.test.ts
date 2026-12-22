import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createSupabaseMock, filterValue } from '../helpers/supabase-mock'
import { encryptToken } from '@/lib/crypto'
import type { ProdoctorConnection } from '@/lib/prodoctor/connection'

const booking = vi.hoisted(() => ({
  bookOnProdoctor: vi.fn(),
  cancelOnProdoctor: vi.fn(),
}))
vi.mock('@/lib/prodoctor/booking', () => booking)

import { getProdoctorUnitState, loadProdoctorConnection } from '@/lib/prodoctor/connection'
import { getProdoctorFreeSlotsForDay } from '@/lib/prodoctor/slots'
import { friendlyErrorMessage } from '@/lib/friendly-errors'
import {
  PRODOCTOR_AMBIGUOUS_INSURER_ERROR,
  PRODOCTOR_MIRROR_STUCK_ERROR,
  PRODOCTOR_MIRROR_UNDONE_ERROR,
  PRODOCTOR_NO_INSURER_ERROR,
  PRODOCTOR_SLOT_TAKEN_ERROR,
  bookFromPanel,
  cancelFromPanel,
  needsTeamMessage,
  resolvePanelConvenio,
  resolvePanelPatient,
  validatePanelBooking,
} from '@/lib/prodoctor/panel'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const asAdmin = (m: ReturnType<typeof createSupabaseMock>) => m.client as any

const conn: ProdoctorConnection = {
  workspaceId: 'w1', enabled: true, apiKey: 'k', apiPassword: 'p',
  localCodigo: 3, usuarioCodigo: 7, particularConvenioCodigo: 9,
}

beforeEach(() => {
  process.env.TOKEN_ENCRYPTION_KEY = 'a'.repeat(64)
  vi.clearAllMocks()
})
afterEach(() => vi.restoreAllMocks())

function linha(over: Record<string, unknown> = {}) {
  return {
    enabled: true,
    api_key_enc: encryptToken('k'),
    api_password_enc: encryptToken('p'),
    local_codigo: 3,
    usuario_codigo: 7,
    particular_convenio_codigo: 9,
    ...over,
  }
}

describe('getProdoctorUnitState', () => {
  const state = (select: { data?: unknown; error?: unknown }) =>
    getProdoctorUnitState(asAdmin(createSupabaseMock({ prodoctor_connections: { select } })), 'w1')

  it('sem conexão: off', async () => {
    expect(await state({ data: null })).toEqual({ kind: 'off' })
  })
  it('desligada: off', async () => {
    expect(await state({ data: linha({ enabled: false }) })).toEqual({ kind: 'off' })
  })
  it('tabela ausente (migration pendente): off', async () => {
    expect(await state({ error: { code: '42P01', message: 'relation does not exist' } })).toEqual({ kind: 'off' })
    expect(await state({ error: { code: 'PGRST205', message: 'not in schema cache' } })).toEqual({ kind: 'off' })
  })
  it('outro erro de leitura: unavailable', async () => {
    expect(await state({ error: { code: '08006', message: 'connection failure' } })).toEqual({ kind: 'unavailable' })
  })
  it('segredo ilegível: unavailable (nunca off)', async () => {
    expect(await state({ data: linha({ api_key_enc: 'lixo-ilegivel' }) })).toEqual({ kind: 'unavailable' })
  })
  it('ligada sem médico: unavailable', async () => {
    expect(await state({ data: linha({ usuario_codigo: null }) })).toEqual({ kind: 'unavailable' })
  })
  it('ligada e completa: on, com as credenciais', async () => {
    const s = await state({ data: linha() })
    expect(s.kind).toBe('on')
    if (s.kind === 'on') expect(s.conn).toMatchObject({ apiKey: 'k', apiPassword: 'p', localCodigo: 3, usuarioCodigo: 7 })
  })
  it('loadProdoctorConnection continua devolvendo null fora do on', async () => {
    const m = createSupabaseMock({ prodoctor_connections: { select: { data: linha({ api_key_enc: 'x' }) } } })
    expect(await loadProdoctorConnection(asAdmin(m), 'w1')).toBeNull()
  })
})

describe('getProdoctorFreeSlotsForDay', () => {
  it('busca só o dia pedido, sem cache, e ignora outro médico', async () => {
    const spy = vi.spyOn(global, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      payload: { agendamentos: [
        { data: '16/12/2026', hora: '10:00', localProDoctor: { codigo: 3 }, usuario: { codigo: 7 } },
        { data: '16/12/2026', hora: '09:00', localProDoctor: { codigo: 3 }, usuario: { codigo: 7 } },
        { data: '16/12/2026', hora: '11:00', localProDoctor: { codigo: 3 }, usuario: { codigo: 99 } },
      ] },
    })))
    expect(await getProdoctorFreeSlotsForDay(conn, '2026-12-16')).toEqual(['09:00', '10:00'])
    const body = JSON.parse(String((spy.mock.calls[0][1] as RequestInit).body))
    expect(body.periodo).toEqual({ dataInicial: '16/12/2026', dataFinal: '16/12/2026' })
  })
})

describe('needsTeamMessage', () => {
  it('mantém o detalhe quando a tela pode mostrá-lo', () => {
    const msg = needsTeamMessage('Paciente com cadastro duplicado no ProDoctor')
    expect(msg).toBe('Não foi possível confirmar no ProDoctor: Paciente com cadastro duplicado no ProDoctor. Confira a agenda de lá antes de tentar de novo.')
    expect(friendlyErrorMessage(msg)).toBe(msg)
  })
  it('detalhe com termo técnico sai, mas a orientação fica', () => {
    const msg = needsTeamMessage('ProDoctor recusou a requisição (HTTP 400)')
    expect(msg).toBe('Não foi possível confirmar no ProDoctor. Confira a agenda de lá antes de tentar de novo.')
    expect(friendlyErrorMessage(msg)).toBe(msg)
  })
  it('detalhe vazio também traz a orientação', () => {
    expect(needsTeamMessage('  ')).toContain('Confira a agenda de lá')
  })
})

describe('validatePanelBooking', () => {
  const now = new Date('2026-12-16T12:00:00-03:00')
  const ok = { patientName: 'Maria Souza', birthDate: '1990-05-20', sex: 'feminino', scheduledAt: '2026-12-16T15:00:00-03:00' }

  it('aceita nome completo, nascimento real e horário futuro (inclusive hoje)', () => {
    expect(validatePanelBooking(ok, now)).toBeNull()
  })
  it('recusa "Paciente", nome sem sobrenome, nascimento ausente e horário passado', () => {
    expect(validatePanelBooking({ ...ok, patientName: 'Paciente' }, now)).toMatch(/nome completo/)
    expect(validatePanelBooking({ ...ok, patientName: 'Maria' }, now)).toMatch(/nome completo/)
    expect(validatePanelBooking({ ...ok, sex: 'x' }, now)).toMatch(/o sexo/)
    expect(validatePanelBooking({ ...ok, birthDate: undefined }, now)).toMatch(/data de nascimento/)
    expect(validatePanelBooking({ ...ok, birthDate: '1990-02-30' }, now)).toMatch(/data de nascimento/)
    expect(validatePanelBooking({ ...ok, birthDate: '2027-01-01' }, now)).toMatch(/data de nascimento/)
    expect(validatePanelBooking({ ...ok, scheduledAt: '2026-12-16T11:00:00-03:00' }, now)).toMatch(/horário futuro/)
  })
  it('lista tudo o que falta numa mensagem que a tela mostra', () => {
    const msg = validatePanelBooking({ patientName: 'Paciente', birthDate: null, sex: null, scheduledAt: 'x' }, now)!
    expect(msg).toBe('Informe o nome completo do paciente (nome e sobrenome), a data de nascimento, o sexo e um horário futuro para marcar no ProDoctor.')
    expect(friendlyErrorMessage(msg)).toBe(msg)
  })
})

describe('resolvePanelConvenio', () => {
  const run = (config: Parameters<typeof createSupabaseMock>[0], input: { insurerId: string | null; healthPlan: string | null }, c = conn) => {
    const m = createSupabaseMock(config)
    return resolvePanelConvenio(asAdmin(m), asAdmin(m), c, { accountId: 'acc1', ...input })
  }

  it('particular usa o convênio da conexão', async () => {
    expect(await run({}, { insurerId: null, healthPlan: null })).toEqual({ ok: true, codigo: 9 })
  })
  it('particular sem correspondente: recusa', async () => {
    const r = await run({}, { insurerId: null, healthPlan: null }, { ...conn, particularConvenioCodigo: null })
    expect(r.ok).toBe(false)
  })
  it('convênio pelo id (módulo de faturamento)', async () => {
    const r = await run(
      { prodoctor_insurer_map: { select: { data: [{ insurer_id: 'ins1', convenio_codigo: 44 }] } } },
      { insurerId: 'ins1', healthPlan: 'Unimed' },
    )
    expect(r).toEqual({ ok: true, codigo: 44 })
  })
  it('convênio só pelo nome: acha o id na account', async () => {
    const m = createSupabaseMock({
      health_insurers: { select: { data: [{ id: 'ins1' }] } },
      prodoctor_insurer_map: { select: { data: [{ insurer_id: 'ins1', convenio_codigo: 44 }] } },
    })
    const r = await resolvePanelConvenio(asAdmin(m), asAdmin(m), conn, { accountId: 'acc1', insurerId: null, healthPlan: 'Unimed' })
    expect(r).toEqual({ ok: true, codigo: 44 })
    const q = m.callsTo('health_insurers', 'select')[0]
    expect(filterValue(q, 'eq', 'account_id')).toBe('acc1')
    expect(filterValue(q, 'eq', 'name')).toBe('Unimed')
  })
  it('nome que casa com dois convênios: recusa', async () => {
    const r = await run({ health_insurers: { select: { data: [{ id: 'a' }, { id: 'b' }] } } }, { insurerId: null, healthPlan: 'Unimed' })
    expect(r).toEqual({ ok: false, error: PRODOCTOR_AMBIGUOUS_INSURER_ERROR })
  })
  it('convênio sem correspondente no ProDoctor: recusa com a orientação', async () => {
    const r = await run(
      { health_insurers: { select: { data: [{ id: 'ins1' }] } }, prodoctor_insurer_map: { select: { data: [] } } },
      { insurerId: null, healthPlan: 'Unimed' },
    )
    expect(r).toEqual({ ok: false, error: PRODOCTOR_NO_INSURER_ERROR })
  })
  it('nome que não existe: recusa', async () => {
    const r = await run({ health_insurers: { select: { data: [] } } }, { insurerId: null, healthPlan: 'Inexistente' })
    expect(r).toEqual({ ok: false, error: PRODOCTOR_NO_INSURER_ERROR })
  })
})

describe('resolvePanelPatient', () => {
  const base = { accountId: 'acc1', patientId: null, fullName: 'Maria Souza', phone: '5561999990000', birthDate: '1990-05-20', sex: 'feminino' as const }
  const row = (over: Record<string, unknown> = {}) => ({
    id: 'pat1', full_name: 'Maria Souza', birth_date: null, cpf: '12345678901', email: 'm@x.com', ...over,
  })

  it('telefone novo: cria o cadastro com nome, telefone e nascimento', async () => {
    const m = createSupabaseMock({ patients: { select: { data: null }, insert: { data: row({ id: 'new', cpf: null, email: null }) } } })
    const r = await resolvePanelPatient(asAdmin(m), base)
    expect(r).toEqual({ ok: true, patient: { patientId: 'new', cpf: null, email: null } })
    expect(m.callsTo('patients', 'insert')[0].payload).toEqual({
      account_id: 'acc1', full_name: 'Maria Souza', phone: '5561999990000', birth_date: '1990-05-20',
    })
  })
  it('mesmo nome (sem acento/maiúscula) e nascimento vazio: usa o cadastro e preenche o nascimento', async () => {
    const m = createSupabaseMock({ patients: { select: { data: row({ full_name: 'MARIA  souza' }) } } })
    const r = await resolvePanelPatient(asAdmin(m), { ...base, fullName: 'Mária Souza' })
    expect(r).toEqual({ ok: true, patient: { patientId: 'pat1', cpf: '12345678901', email: 'm@x.com' } })
    expect(m.callsTo('patients', 'update')[0].payload).toEqual({ birth_date: '1990-05-20' })
    expect(m.callsTo('patients', 'update')[1].payload).toEqual({ sex: 'feminino' })
  })
  it('mesmo telefone com outro nome: não altera o cadastro e fica sem patient_id, CPF e e-mail', async () => {
    const m = createSupabaseMock({ patients: { select: { data: row({ full_name: 'Joana Souza' }) } } })
    const r = await resolvePanelPatient(asAdmin(m), base)
    expect(r).toEqual({ ok: true, patient: { patientId: null, cpf: null, email: null } })
    expect(m.callsTo('patients', 'update')).toHaveLength(0)
    expect(m.callsTo('patients', 'insert')).toHaveLength(0)
  })
  it('mesmo nome com outro nascimento: também não altera', async () => {
    const m = createSupabaseMock({ patients: { select: { data: row({ birth_date: '2015-01-01' }) } } })
    const r = await resolvePanelPatient(asAdmin(m), base)
    expect(r).toEqual({ ok: true, patient: { patientId: null, cpf: null, email: null } })
    expect(m.callsTo('patients', 'update')).toHaveLength(0)
  })
  it('patient_id de outra account: recusa', async () => {
    const m = createSupabaseMock({ patients: { select: { data: null } } })
    const r = await resolvePanelPatient(asAdmin(m), { ...base, patientId: 'outro' })
    expect(r.ok).toBe(false)
    const q = m.callsTo('patients', 'select')[0]
    expect(filterValue(q, 'eq', 'account_id')).toBe('acc1')
  })
  it('nome provisório da Clara: é o mesmo contato, completa nome e nascimento', async () => {
    const m = createSupabaseMock({ patients: { select: { data: row({ full_name: 'Paciente' }) } } })
    const r = await resolvePanelPatient(asAdmin(m), { ...base, patientId: 'pat1' })
    expect(r).toEqual({ ok: true, patient: { patientId: 'pat1', cpf: '12345678901', email: 'm@x.com' } })
    expect(m.callsTo('patients', 'update')[0].payload).toEqual({ birth_date: '1990-05-20', full_name: 'Maria Souza' })
  })
})

describe('bookFromPanel', () => {
  const input = {
    start: new Date('2026-12-17T09:00:00-03:00'),
    patient: { patientId: null, fullName: 'Maria Souza', birthDate: '1990-05-20', sex: 'feminino' as const, phone: '5561999990000', cpf: null, email: null },
    convenioCodigo: 9,
    tipo: 'consulta' as const,
  }

  it('marca como painel, sem observações, e grava o espelho com os três códigos', async () => {
    booking.bookOnProdoctor.mockResolvedValue({ ok: true, pacienteCodigo: 55 })
    const insert = vi.fn(async () => ({ data: { id: 'a1' }, error: null }))
    const r = await bookFromPanel(asAdmin(createSupabaseMock()), conn, input, insert)
    expect(r).toEqual({ ok: true, row: { id: 'a1' } })
    expect(booking.bookOnProdoctor.mock.calls[0][2]).toMatchObject({ origin: 'painel', reason: null, convenioCodigo: 9 })
    expect(insert).toHaveBeenCalledWith({ prodoctor_local_codigo: 3, prodoctor_usuario_codigo: 7, prodoctor_paciente_codigo: 55 })
  })
  it('slot_taken: 409 e nada gravado', async () => {
    booking.bookOnProdoctor.mockResolvedValue({ ok: false, reason: 'slot_taken' })
    const insert = vi.fn()
    expect(await bookFromPanel(asAdmin(createSupabaseMock()), conn, input, insert))
      .toEqual({ ok: false, status: 409, error: PRODOCTOR_SLOT_TAKEN_ERROR })
    expect(insert).not.toHaveBeenCalled()
  })
  it('needs_team: 422 com a orientação de conferir lá', async () => {
    booking.bookOnProdoctor.mockResolvedValue({ ok: false, reason: 'needs_team', detail: 'ProDoctor fora do ar ou sem resposta.' })
    const insert = vi.fn()
    const r = await bookFromPanel(asAdmin(createSupabaseMock()), conn, input, insert)
    expect(r).toMatchObject({ ok: false, status: 422 })
    if (!r.ok) expect(r.error).toContain('Confira a agenda de lá antes de tentar de novo.')
    expect(insert).not.toHaveBeenCalled()
  })
  it('espelho falhou e o ProDoctor desfez: "Nada ficou marcado"', async () => {
    booking.bookOnProdoctor.mockResolvedValue({ ok: true, pacienteCodigo: 55 })
    booking.cancelOnProdoctor.mockResolvedValue({ ok: true })
    const r = await bookFromPanel(asAdmin(createSupabaseMock()), conn, input, async () => ({ data: null, error: { message: 'x' } }))
    expect(r).toEqual({ ok: false, status: 500, error: PRODOCTOR_MIRROR_UNDONE_ERROR })
    expect(booking.cancelOnProdoctor.mock.calls[0][1]).toEqual({ localCodigo: 3, usuarioCodigo: 7, pacienteCodigo: 55, start: input.start })
  })
  it('espelho falhou e não desfez: avisa que ficou marcado lá', async () => {
    booking.bookOnProdoctor.mockResolvedValue({ ok: true, pacienteCodigo: 55 })
    booking.cancelOnProdoctor.mockResolvedValue({ ok: false, detail: 'fora' })
    const r = await bookFromPanel(asAdmin(createSupabaseMock()), conn, input, async () => { throw new Error('boom') })
    expect(r).toEqual({ ok: false, status: 500, error: PRODOCTOR_MIRROR_STUCK_ERROR })
  })
})

describe('cancelFromPanel', () => {
  const appt = { id: 'a1', localCodigo: 4, usuarioCodigo: 8, pacienteCodigo: 55, start: new Date('2026-12-17T09:00:00-03:00') }

  it('usa os códigos guardados na consulta e registra sucesso', async () => {
    booking.cancelOnProdoctor.mockResolvedValue({ ok: true })
    const m = createSupabaseMock()
    expect(await cancelFromPanel(asAdmin(m), conn, appt)).toBe('cancelled')
    expect(booking.cancelOnProdoctor.mock.calls[0][1]).toEqual(appt)
    const updates = m.callsTo('prodoctor_connections', 'update').map((c) => c.payload as Record<string, unknown>)
    expect(updates.some((p) => p.last_error === null)).toBe(true)
    // cache de horários descartado
    expect(updates.some((p) => 'slots_cache' in p)).toBe(true)
  })
  it('mismatch não conta como falha da conexão', async () => {
    booking.cancelOnProdoctor.mockResolvedValue({ ok: false, mismatch: true, detail: 'outro' })
    const m = createSupabaseMock()
    expect(await cancelFromPanel(asAdmin(m), conn, appt)).toBe('mismatch')
    const updates = m.callsTo('prodoctor_connections', 'update').map((c) => c.payload as Record<string, unknown>)
    expect(updates.some((p) => p.last_error === null)).toBe(true)
  })
  it('falha registra o erro', async () => {
    booking.cancelOnProdoctor.mockResolvedValue({ ok: false, detail: 'ProDoctor fora do ar ou sem resposta.' })
    const m = createSupabaseMock()
    expect(await cancelFromPanel(asAdmin(m), conn, appt)).toBe('failed')
    const updates = m.callsTo('prodoctor_connections', 'update').map((c) => c.payload as Record<string, unknown>)
    expect(updates.some((p) => typeof p.last_error === 'string')).toBe(true)
  })
})

describe('mensagens do painel passam pelo filtro da tela', () => {
  it('nenhuma é trocada pelo texto genérico', async () => {
    const panel = await import('@/lib/prodoctor/panel')
    const readonly = await import('@/lib/prodoctor/readonly')
    const messages = [
      ...Object.entries(panel).filter(([k, v]) => k.startsWith('PRODOCTOR_') && typeof v === 'string').map(([, v]) => v as string)
        // A pergunta do mismatch não é erro: a tela mostra com botões, pelo code.
        .filter((m) => m !== panel.PRODOCTOR_CANCEL_MISMATCH_QUESTION),
      readonly.PRODOCTOR_READONLY_ERROR,
      readonly.PRODOCTOR_CANCELLED_ERROR,
    ]
    expect(messages.length).toBeGreaterThan(8)
    for (const m of messages) expect(friendlyErrorMessage(m, 'GENERICO')).toBe(m)
  })
})
