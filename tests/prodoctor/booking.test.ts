import { describe, it, expect, vi, afterEach } from 'vitest'
import { createSupabaseMock } from '../helpers/supabase-mock'
import { bookOnProdoctor, cancelOnProdoctor } from '@/lib/prodoctor/booking'
import type { ProdoctorConnection } from '@/lib/prodoctor/connection'
import type { ProdoctorPatientInput } from '@/lib/prodoctor/patients'

const conn: ProdoctorConnection = {
  workspaceId: 'w1', enabled: true, apiKey: 'k', apiPassword: 'p',
  localCodigo: 3, usuarioCodigo: 7, particularConvenioCodigo: null,
}
const patient: ProdoctorPatientInput = {
  patientId: 'p1', fullName: 'João da Silva', birthDate: '1990-05-20', sex: 'masculino',
  phone: '5561995704956', cpf: null, email: 'j@x.com',
}
// 10/12/2026 14:30 em São Paulo
const START = new Date('2026-12-10T14:30:00-03:00')
const SLOT = { localProDoctor: { codigo: 3 }, usuario: { codigo: 7 }, data: '10/12/2026', hora: '14:30' }

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const asAdmin = (m: ReturnType<typeof createSupabaseMock>) => m.client as any

/** Paciente já vinculado (código 55): não precisa buscar no ProDoctor. */
const linked = () => createSupabaseMock({ prodoctor_patients: { select: { data: {
  paciente_codigo: 55, nome_normalizado: 'joao da silva', data_nascimento: '1990-05-20',
} } } })

type Route = { status?: number; body: unknown } | (() => Response)
const ok = (payload: unknown) => ({ body: { payload } })

/** Responde por rota (sufixo do caminho). Rota sem resposta configurada = erro de teste. */
function api(routes: Record<string, Route>) {
  return vi.spyOn(global, 'fetch').mockImplementation(async (url) => {
    const path = String(url)
    const key = Object.keys(routes).sort((a, b) => b.length - a.length).find(k => path.endsWith(k))
    if (!key) throw new Error(`rota inesperada: ${path}`)
    const r = routes[key]
    if (typeof r === 'function') return r()
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200 })
  })
}

const livre = ok({ agendamentos: [{ ...SLOT }] })
const calls = (spy: ReturnType<typeof api>, suffix: string) =>
  spy.mock.calls.filter(c => String(c[0]).endsWith(suffix))
const bodyOf = (call: unknown[]) => JSON.parse(String((call[1] as RequestInit).body))
const methodOf = (call: unknown[]) => (call[1] as RequestInit).method

const baseInput = { start: START, patient, convenioCodigo: 12, tipo: 'consulta' as const, reason: 'dor de cabeça' }

afterEach(() => vi.restoreAllMocks())

describe('bookOnProdoctor', () => {
  it('horário sumiu na revalidação devolve slot_taken', async () => {
    const m = linked()
    const spy = api({ '/Agenda/Livres': ok({ agendamentos: [] }) })
    const r = await bookOnProdoctor(asAdmin(m), conn, baseInput)
    expect(r).toEqual({ ok: false, reason: 'slot_taken' })
    expect(calls(spy, '/Agenda/Inserir')).toHaveLength(0)
    expect(calls(spy, '/Agenda/Alterar')).toHaveLength(0)
    // cache descartado
    expect(m.callsTo('prodoctor_connections', 'update').some(c =>
      (c.payload as Record<string, unknown>).slots_cache === null)).toBe(true)
  })

  it('insere com convênio, tipo e naoEnviarMsgConfirmacao', async () => {
    const m = linked()
    const spy = api({
      '/Agenda/Livres': livre,
      '/Agenda/Detalhar': ok({ agendamento: null }),
      '/Agenda/Inserir': ok({ agendamento: { ...SLOT, paciente: { codigo: 55 } } }),
    })
    const r = await bookOnProdoctor(asAdmin(m), conn, baseInput)
    expect(r).toEqual({ ok: true, pacienteCodigo: 55 })

    const det = calls(spy, '/Agenda/Detalhar')
    expect(det).toHaveLength(1)
    expect(bodyOf(det[0])).toEqual(SLOT)

    const ins = calls(spy, '/Agenda/Inserir')
    expect(ins).toHaveLength(1)
    expect(methodOf(ins[0])).toBe('POST')
    const body = bodyOf(ins[0])
    expect(body.agendamento).toEqual({
      ...SLOT,
      paciente: { codigo: 55 },
      convenio: { codigo: 12 },
      tipoAgendamento: { consulta: true },
      telefone: { numero: '61995704956' },
      email: 'j@x.com',
      naoEnviarMsgConfirmacao: true,
      complemento: 'Agendado pela Clara (MedScale) — dor de cabeça',
    })
    expect(body.agendamentoAlertas).toEqual({
      suprimirAlertaMensagemEnviadaConfirmada: true,
      suprimirAlertaAlteracao: true,
    })
    // registra sucesso e descarta o cache
    const updates = m.callsTo('prodoctor_connections', 'update').map(c => c.payload as Record<string, unknown>)
    expect(updates.some(u => 'last_ok_at' in u)).toBe(true)
    expect(updates.some(u => u.slots_cache === null)).toBe(true)
  })

  it('retorno sem motivo marca tipo retorno e complemento sem travessão', async () => {
    const spy = api({
      '/Agenda/Livres': livre,
      '/Agenda/Detalhar': ok({ agendamento: null }),
      '/Agenda/Inserir': ok({ agendamento: { ...SLOT, paciente: { codigo: 55 } } }),
    })
    await bookOnProdoctor(asAdmin(linked()), conn, { ...baseInput, tipo: 'retorno', reason: null })
    const body = bodyOf(calls(spy, '/Agenda/Inserir')[0])
    expect(body.agendamento.tipoAgendamento).toEqual({ retorno: true })
    expect(body.agendamento.complemento).toBe('Agendado pela Clara (MedScale)')
  })

  it('agendamento vazio usa Alterar em vez de Inserir', async () => {
    const spy = api({
      '/Agenda/Livres': livre,
      '/Agenda/Detalhar': ok({ agendamento: { ...SLOT, paciente: null } }),
      '/Agenda/Alterar': ok({ agendamento: { ...SLOT, paciente: { codigo: 55 } } }),
    })
    const r = await bookOnProdoctor(asAdmin(linked()), conn, baseInput)
    expect(r).toEqual({ ok: true, pacienteCodigo: 55 })
    expect(calls(spy, '/Agenda/Inserir')).toHaveLength(0)
    const alt = calls(spy, '/Agenda/Alterar')
    expect(alt).toHaveLength(1)
    expect(methodOf(alt[0])).toBe('PUT')
    const body = bodyOf(alt[0])
    expect(body.agendamento).toMatchObject({ ...SLOT, paciente: { codigo: 55 }, convenio: { codigo: 12 } })
    expect(body.agendamentoOrigem).toEqual(SLOT)
    expect(body.agendamentoAlertas).toEqual({
      suprimirAlertaMensagemEnviadaConfirmada: true,
      suprimirAlertaAlteracao: true,
    })
  })

  it('agendamento de outro paciente no horário não é sobrescrito', async () => {
    const spy = api({
      '/Agenda/Livres': livre,
      '/Agenda/Detalhar': ok({ agendamento: { ...SLOT, paciente: { codigo: 999 } } }),
    })
    const r = await bookOnProdoctor(asAdmin(linked()), conn, baseInput)
    expect(r).toEqual({ ok: false, reason: 'slot_taken' })
    expect(calls(spy, '/Agenda/Inserir')).toHaveLength(0)
    expect(calls(spy, '/Agenda/Alterar')).toHaveLength(0)
  })

  it('Detalhar recusado (horário sem agendamento) segue para Inserir', async () => {
    const spy = api({
      '/Agenda/Livres': livre,
      '/Agenda/Detalhar': { status: 400, body: { message: { system: { message: 'Agendamento não encontrado' } } } },
      '/Agenda/Inserir': ok({ agendamento: { ...SLOT, paciente: { codigo: 55 } } }),
    })
    const r = await bookOnProdoctor(asAdmin(linked()), conn, baseInput)
    expect(r).toEqual({ ok: true, pacienteCodigo: 55 })
    expect(calls(spy, '/Agenda/Inserir')).toHaveLength(1)
  })

  it('Inserir 200 sem payload.agendamento não confirma', async () => {
    const m = linked()
    api({
      '/Agenda/Livres': livre,
      '/Agenda/Detalhar': ok({ agendamento: null }),
      '/Agenda/Inserir': ok({ agendamento: null }),
    })
    const r = await bookOnProdoctor(asAdmin(m), conn, baseInput)
    expect(r.ok).toBe(false)
    expect(r).toMatchObject({ reason: 'needs_team' })
    const updates = m.callsTo('prodoctor_connections', 'update').map(c => c.payload as Record<string, unknown>)
    expect(updates.some(u => 'last_error' in u)).toBe(true)
  })

  it('Inserir devolvendo outro paciente não confirma', async () => {
    api({
      '/Agenda/Livres': livre,
      '/Agenda/Detalhar': ok({ agendamento: null }),
      '/Agenda/Inserir': ok({ agendamento: { ...SLOT, paciente: { codigo: 999 } } }),
    })
    const r = await bookOnProdoctor(asAdmin(linked()), conn, baseInput)
    expect(r).toMatchObject({ ok: false, reason: 'needs_team' })
  })

  it('alerta de feriado não é suprimido', async () => {
    const spy = api({
      '/Agenda/Livres': livre,
      '/Agenda/Detalhar': ok({ agendamento: null }),
      '/Agenda/Inserir': { body: { payload: null, message: { suprimirAlerta: [
        { titulo: 'Feriado', mensagem: 'A data 10/12/2026 é feriado', tipo: 5 },
      ] } } },
    })
    const r = await bookOnProdoctor(asAdmin(linked()), conn, baseInput)
    expect(r.ok).toBe(false)
    if (r.ok || r.reason !== 'needs_team') throw new Error('esperava needs_team')
    expect(r.detail).toContain('A data 10/12/2026 é feriado')
    // não reenviou suprimindo
    const ins = calls(spy, '/Agenda/Inserir')
    expect(ins).toHaveLength(1)
    expect(bodyOf(ins[0]).agendamentoAlertas).not.toHaveProperty('suprimirAlertaFeriado')
  })

  it('paciente ambíguo vai para a equipe', async () => {
    const m = createSupabaseMock()
    const p = (codigo: number) => ({ codigo, nome: 'João da Silva', dataNascimento: '20/05/1990', cpf: null })
    const spy = api({
      '/Agenda/Livres': livre,
      '/Pacientes': ok({ pacientes: [p(41), p(42)] }),
    })
    const r = await bookOnProdoctor(asAdmin(m), conn, baseInput)
    expect(r).toEqual({ ok: false, reason: 'needs_team', detail: 'Paciente com cadastro duplicado no ProDoctor' })
    expect(calls(spy, '/Agenda/Detalhar')).toHaveLength(0)
    expect(calls(spy, '/Agenda/Inserir')).toHaveLength(0)
  })

  it('401 grava last_error e devolve needs_team', async () => {
    const m = linked()
    api({ '/Agenda/Livres': { status: 401, body: {} } })
    const r = await bookOnProdoctor(asAdmin(m), conn, baseInput)
    expect(r).toEqual({
      ok: false, reason: 'needs_team',
      detail: 'Chave ou senha do ProDoctor recusadas (ou contrato inativo).',
    })
    const updates = m.callsTo('prodoctor_connections', 'update').map(c => c.payload as Record<string, unknown>)
    expect(updates.some(u => u.last_error === 'Chave ou senha do ProDoctor recusadas (ou contrato inativo).')).toBe(true)
    expect(updates.some(u => u.slots_cache === null)).toBe(true)
  })

  it('falha de rede no Inserir não lança', async () => {
    api({
      '/Agenda/Livres': livre,
      '/Agenda/Detalhar': ok({ agendamento: null }),
      '/Agenda/Inserir': () => { throw new TypeError('fetch failed') },
    })
    await expect(bookOnProdoctor(asAdmin(linked()), conn, baseInput)).resolves.toMatchObject({
      ok: false, reason: 'needs_team',
    })
  })
})

describe('cancelOnProdoctor', () => {
  const appt = { localCodigo: 3, usuarioCodigo: 7, pacienteCodigo: 55, start: START }

  it('Desmarcar recusa paciente diferente', async () => {
    const spy = api({ '/Agenda/Detalhar': ok({ agendamento: { ...SLOT, paciente: { codigo: 999 } } }) })
    const r = await cancelOnProdoctor(conn, appt)
    expect(r).toEqual({ ok: false, mismatch: true, detail: 'No ProDoctor, esse horário está com outro paciente (ou vazio).' })
    expect(calls(spy, '/Agenda/Desmarcar')).toHaveLength(0)
  })

  it('Desmarcar recusa horário sem agendamento', async () => {
    const spy = api({ '/Agenda/Detalhar': ok({ agendamento: null }) })
    const r = await cancelOnProdoctor(conn, appt)
    expect(r).toEqual({ ok: false, mismatch: true, detail: 'No ProDoctor, esse horário está com outro paciente (ou vazio).' })
    expect(calls(spy, '/Agenda/Desmarcar')).toHaveLength(0)
  })

  it('Desmarcar envia local, médico, data e hora', async () => {
    const spy = api({
      '/Agenda/Detalhar': ok({ agendamento: { ...SLOT, paciente: { codigo: 55 } } }),
      '/Agenda/Desmarcar': ok(null),
    })
    const r = await cancelOnProdoctor(conn, appt)
    expect(r).toEqual({ ok: true })
    const des = calls(spy, '/Agenda/Desmarcar')
    expect(des).toHaveLength(1)
    expect(methodOf(des[0])).toBe('PATCH')
    expect(bodyOf(des[0])).toEqual(SLOT)
    expect(bodyOf(calls(spy, '/Agenda/Detalhar')[0])).toEqual(SLOT)
  })

  it('erro do ProDoctor ao desmarcar não lança', async () => {
    api({
      '/Agenda/Detalhar': ok({ agendamento: { ...SLOT, paciente: { codigo: 55 } } }),
      '/Agenda/Desmarcar': { status: 500, body: {} },
    })
    await expect(cancelOnProdoctor(conn, appt)).resolves.toEqual({
      ok: false, detail: 'ProDoctor fora do ar ou sem resposta.',
    })
  })
})

describe('bookOnProdoctor: origem no complemento', () => {
  it('pelo painel: "Agendado pelo painel (MedScale)"; a Clara continua como antes', async () => {
    const spy = api({
      '/Agenda/Livres': livre,
      '/Agenda/Detalhar': { status: 400, body: { message: { system: { message: 'sem agendamento' } } } },
      '/Agenda/Inserir': ok({ agendamento: { paciente: { codigo: 55 } } }),
    })
    await bookOnProdoctor(asAdmin(linked()), conn, { ...baseInput, reason: null, origin: 'painel' })
    await bookOnProdoctor(asAdmin(linked()), conn, baseInput)
    const complementos = calls(spy, '/Agenda/Inserir').map(c => bodyOf(c).agendamento.complemento)
    expect(complementos).toEqual(['Agendado pelo painel (MedScale)', 'Agendado pela Clara (MedScale) — dor de cabeça'])
  })
})

describe('bookOnProdoctor: teleconsulta', () => {
  const tele = { ...baseInput, modalidade: 'teleconsulta' as const }

  it('presencial envia o mesmo corpo de sempre', async () => {
    const spy = api({
      '/Agenda/Livres': livre,
      '/Agenda/Detalhar': ok({ agendamento: null }),
      '/Agenda/Inserir': ok({ agendamento: { ...SLOT, paciente: { codigo: 55 } } }),
    })
    const r = await bookOnProdoctor(asAdmin(linked()), conn, { ...baseInput, modalidade: 'presencial' })
    await bookOnProdoctor(asAdmin(linked()), conn, baseInput)
    expect(r).toEqual({ ok: true, pacienteCodigo: 55 })
    const [presencial, semModalidade] = calls(spy, '/Agenda/Inserir').map(bodyOf)
    expect(presencial).toEqual(semModalidade)
    expect(presencial.agendamento.tipoAgendamento).toEqual({ consulta: true })
  })

  it('com e-mail marca como teleconsulta e deixa o ProDoctor enviar a mensagem', async () => {
    const spy = api({
      '/Agenda/Livres': livre,
      '/Agenda/Detalhar': ok({ agendamento: null }),
      '/Agenda/Inserir': ok({ agendamento: { ...SLOT, paciente: { codigo: 55 }, teleconsulta: { id: 'abc' } } }),
    })
    const r = await bookOnProdoctor(asAdmin(linked()), conn, tele)
    expect(r).toEqual({ ok: true, pacienteCodigo: 55, teleconsultaConfirmada: true })
    const { agendamento } = bodyOf(calls(spy, '/Agenda/Inserir')[0])
    expect(agendamento.tipoAgendamento).toEqual({ consulta: true, teleconsulta: true })
    expect(agendamento.email).toBe('j@x.com')
    expect(agendamento.naoEnviarMsgConfirmacao).toBe(false)
  })

  it('retorno por teleconsulta mantém o retorno', async () => {
    const spy = api({
      '/Agenda/Livres': livre,
      '/Agenda/Detalhar': ok({ agendamento: null }),
      '/Agenda/Inserir': ok({ agendamento: { paciente: { codigo: 55 }, teleconsulta: { id: 'abc' } } }),
    })
    await bookOnProdoctor(asAdmin(linked()), conn, { ...tele, tipo: 'retorno' })
    expect(bodyOf(calls(spy, '/Agenda/Inserir')[0]).agendamento.tipoAgendamento).toEqual({ retorno: true, teleconsulta: true })
  })

  it('sem e-mail não chama o ProDoctor e vai para a equipe', async () => {
    const m = linked()
    const spy = api({})
    const r = await bookOnProdoctor(asAdmin(m), conn, { ...tele, patient: { ...patient, email: null } })
    expect(r).toEqual({ ok: false, reason: 'needs_team', detail: 'Teleconsulta sem o e-mail do paciente.' })
    expect(spy).not.toHaveBeenCalled()
    // Nenhuma chamada foi feita: o estado da conexão não muda.
    expect(m.callsTo('prodoctor_connections', 'update')).toHaveLength(0)
  })

  /** Detalhar antes de marcar (livre) e depois (o que o ProDoctor guardou). */
  function detalharDepois(depois: () => Response) {
    let n = 0
    return () => (++n === 1 ? new Response(JSON.stringify({ payload: { agendamento: null } })) : depois())
  }

  it('resposta sem o id da teleconsulta: confere no Detalhar', async () => {
    api({
      '/Agenda/Livres': livre,
      '/Agenda/Detalhar': detalharDepois(() => new Response(JSON.stringify({ payload: { agendamento: { paciente: { codigo: 55 }, tipoAgendamento: { teleconsulta: true } } } }))),
      '/Agenda/Inserir': ok({ agendamento: { paciente: { codigo: 55 } } }),
    })
    const r = await bookOnProdoctor(asAdmin(linked()), conn, tele)
    expect(r).toEqual({ ok: true, pacienteCodigo: 55, teleconsultaConfirmada: true })
  })

  it('ProDoctor marcou, mas não como teleconsulta: a consulta existe e o resultado avisa', async () => {
    api({
      '/Agenda/Livres': livre,
      '/Agenda/Detalhar': detalharDepois(() => new Response(JSON.stringify({ payload: { agendamento: { paciente: { codigo: 55 }, tipoAgendamento: { consulta: true, teleconsulta: false } } } }))),
      '/Agenda/Inserir': ok({ agendamento: { paciente: { codigo: 55 } } }),
    })
    const r = await bookOnProdoctor(asAdmin(linked()), conn, tele)
    expect(r).toEqual({ ok: true, pacienteCodigo: 55, teleconsultaConfirmada: false })
  })

  it('falha ao conferir não desfaz a marcação', async () => {
    api({
      '/Agenda/Livres': livre,
      '/Agenda/Detalhar': detalharDepois(() => new Response('{}', { status: 500 })),
      '/Agenda/Inserir': ok({ agendamento: { paciente: { codigo: 55 } } }),
    })
    const r = await bookOnProdoctor(asAdmin(linked()), conn, tele)
    expect(r).toEqual({ ok: true, pacienteCodigo: 55, teleconsultaConfirmada: false })
  })
})
