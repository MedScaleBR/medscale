import { describe, it, expect, vi, afterEach } from 'vitest'
import { createSupabaseMock } from '../helpers/supabase-mock'
import { findOrCreateProdoctorPatient, type ProdoctorPatientInput } from '@/lib/prodoctor/patients'
import type { ProdoctorConnection } from '@/lib/prodoctor/connection'

const conn: ProdoctorConnection = {
  workspaceId: 'w1', enabled: true, apiKey: 'k', apiPassword: 'p',
  localCodigo: 3, usuarioCodigo: 7, particularConvenioCodigo: null,
}
const input: ProdoctorPatientInput = {
  patientId: 'p1', fullName: 'João da Silva', birthDate: '1990-05-20', sex: 'masculino',
  phone: '5561995704956', cpf: '12345678901', email: 'j@x.com',
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const asAdmin = (m: ReturnType<typeof createSupabaseMock>) => m.client as any

/** Responde por rota: busca (Pacientes) e inserção (Pacientes/Inserir). */
function api(opts: { cpf?: unknown[]; phone?: unknown[]; novo?: number; sexos?: unknown[] }) {
  return vi.spyOn(global, 'fetch').mockImplementation(async (url, init) => {
    const path = String(url)
    if (path.endsWith('/Dominios/Sexos')) {
      return new Response(JSON.stringify({ payload: { sexos: opts.sexos ?? [{ codigo: 1, nome: 'Masculino' }, { codigo: 2, nome: 'Feminino' }] } }), { status: 200 })
    }
    const body = JSON.parse(String((init as RequestInit).body))
    if (path.endsWith('/Pacientes/Inserir')) {
      return new Response(JSON.stringify({ payload: { paciente: { codigo: opts.novo ?? 99 } } }), { status: 200 })
    }
    const lista = body.campo === 1 ? opts.cpf ?? [] : opts.phone ?? []
    return new Response(JSON.stringify({ payload: { pacientes: lista } }), { status: 200 })
  })
}

const paciente = (codigo: number, nome: string, nasc: string) => ({ codigo, nome, dataNascimento: nasc, cpf: null })
const pathsOf = (spy: ReturnType<typeof api>) => spy.mock.calls.map(c => String(c[0]))

afterEach(() => vi.restoreAllMocks())

describe('findOrCreateProdoctorPatient', () => {
  it('usa código já guardado sem chamar a API', async () => {
    const m = createSupabaseMock({ prodoctor_patients: { select: { data: {
      paciente_codigo: 55, nome_normalizado: 'joao da silva', data_nascimento: '1990-05-20',
    } } } })
    const spy = api({})
    const r = await findOrCreateProdoctorPatient(asAdmin(m), conn, input, 40)
    expect(r).toEqual({ kind: 'found', codigo: 55 })
    expect(spy).not.toHaveBeenCalled()
  })

  it('vínculo salvo com outro nome não é reaproveitado', async () => {
    // Mãe marcou antes pelo mesmo número; agora o plano trouxe o nome do filho.
    const m = createSupabaseMock({ prodoctor_patients: { select: { data: {
      paciente_codigo: 55, nome_normalizado: 'maria da silva', data_nascimento: '1965-01-10',
    } } } })
    const spy = api({ phone: [paciente(55, 'Maria da Silva', '10/01/1965')], novo: 70 })
    const r = await findOrCreateProdoctorPatient(asAdmin(m), conn, { ...input, cpf: null }, 40)
    expect(r).toEqual({ kind: 'created', codigo: 70 })
    expect(pathsOf(spy).some(p => p.endsWith('/Inserir'))).toBe(true)
    const up = m.callsTo('prodoctor_patients', 'upsert')
    expect(up).toHaveLength(1)
    expect(up[0].payload).toMatchObject({
      workspace_id: 'w1', patient_id: 'p1', paciente_codigo: 70,
      nome_normalizado: 'joao da silva', data_nascimento: '1990-05-20',
    })
  })

  it('vínculo antigo sem nome guardado não é reaproveitado', async () => {
    const m = createSupabaseMock({ prodoctor_patients: { select: { data: {
      paciente_codigo: 55, nome_normalizado: null, data_nascimento: null,
    } } } })
    api({ phone: [paciente(21, 'Joao da Silva', '20/05/1990')] })
    const r = await findOrCreateProdoctorPatient(asAdmin(m), conn, { ...input, cpf: null }, 40)
    expect(r).toEqual({ kind: 'found', codigo: 21 })
  })

  it('acha por CPF', async () => {
    const m = createSupabaseMock()
    const spy = api({ cpf: [{ ...paciente(11, 'Joao Silva', '20/05/1990'), cpf: '123.456.789-01' }] })
    const r = await findOrCreateProdoctorPatient(asAdmin(m), conn, input, 40)
    expect(r).toEqual({ kind: 'found', codigo: 11 })
    const body = JSON.parse(String((spy.mock.calls[0][1] as RequestInit).body))
    expect(body).toMatchObject({ termo: '12345678901', campo: 1 })
    expect(m.callsTo('prodoctor_patients', 'upsert')[0].payload).toMatchObject({
      workspace_id: 'w1', patient_id: 'p1', paciente_codigo: 11,
    })
  })

  it('telefone igual com nome e nascimento iguais reaproveita', async () => {
    const m = createSupabaseMock()
    const spy = api({ phone: [paciente(21, '  JOAO  da silva ', '20/05/1990')] })
    const r = await findOrCreateProdoctorPatient(asAdmin(m), conn, { ...input, cpf: null }, 40)
    expect(r).toEqual({ kind: 'found', codigo: 21 })
    const body = JSON.parse(String((spy.mock.calls[0][1] as RequestInit).body))
    expect(body).toMatchObject({ termo: '61995704956', campo: 2 })
    expect(pathsOf(spy).some(p => p.endsWith('/Inserir'))).toBe(false)
  })

  it('telefone igual com nome diferente cria paciente', async () => {
    const m = createSupabaseMock()
    const spy = api({ phone: [paciente(31, 'Maria da Silva', '20/05/1990')], novo: 77 })
    const r = await findOrCreateProdoctorPatient(asAdmin(m), conn, { ...input, cpf: null }, 40)
    expect(r).toEqual({ kind: 'created', codigo: 77 })
    const call = spy.mock.calls.find(c => String(c[0]).endsWith('/Pacientes/Inserir'))!
    const body = JSON.parse(String((call[1] as RequestInit).body))
    expect(body.paciente).toMatchObject({
      nome: 'João da Silva', nomeCivil: 'João da Silva', dataNascimento: '20/05/1990', sexo: { codigo: 1 }, correioEletronico: 'j@x.com',
      telefone1: { numero: '61995704956' },
      registroConvenio1: { convenio: { codigo: 40 }, padrao: true },
    })
    // A API real recusa o cadastro sem este bloco.
    expect(body.suprimirAlertas).toEqual({
      suprimirAlertaValidadeCarteirinha: false,
      suprimirAlertaNomeCivilDiferenteDoNome: false,
    })
  })

  it('cadastro novo sem sexo, ou com sexo fora da lista da clínica, não chama Inserir', async () => {
    const spy = api({})
    await expect(findOrCreateProdoctorPatient(asAdmin(createSupabaseMock()), conn, { ...input, sex: null }, 40)).rejects.toThrow('Falta o sexo')
    spy.mockRestore()
    const semLista = api({ sexos: [] })
    await expect(findOrCreateProdoctorPatient(asAdmin(createSupabaseMock()), conn, input, 40)).rejects.toThrow('não existe na lista')
    expect(pathsOf(semLista).some(p => p.endsWith('/Inserir'))).toBe(false)
  })

  it('sem sexo, usa a dedução só quando precisa cadastrar', async () => {
    const inferSex = vi.fn(async () => 'feminino' as const)
    const spy = api({ novo: 81, sexos: [{ codigo: 4, nome: 'M' }, { codigo: 5, nome: 'F' }] })
    const r = await findOrCreateProdoctorPatient(asAdmin(createSupabaseMock()), conn, { ...input, sex: null, inferSex }, 40)
    expect(r).toEqual({ kind: 'created', codigo: 81 })
    const call = spy.mock.calls.find(c => String(c[0]).endsWith('/Pacientes/Inserir'))!
    expect(JSON.parse(String((call[1] as RequestInit).body)).paciente.sexo).toEqual({ codigo: 5 })
    spy.mockRestore()

    inferSex.mockClear()
    api({ phone: [paciente(21, 'Joao da Silva', '20/05/1990')] })
    await findOrCreateProdoctorPatient(asAdmin(createSupabaseMock()), conn, { ...input, cpf: null, sex: null, inferSex }, 40)
    expect(inferSex).not.toHaveBeenCalled()
  })

  it('dois resultados que batem devolve ambiguous', async () => {
    const m = createSupabaseMock()
    const spy = api({ phone: [paciente(41, 'Joao da Silva', '20/05/1990'), paciente(42, 'João da Silva', '20/05/1990')] })
    const r = await findOrCreateProdoctorPatient(asAdmin(m), conn, { ...input, cpf: null }, 40)
    expect(r).toEqual({ kind: 'ambiguous' })
    expect(pathsOf(spy).some(p => p.endsWith('/Inserir'))).toBe(false)
    expect(m.callsTo('prodoctor_patients', 'upsert')).toHaveLength(0)
  })

  it('grava prodoctor_patients após criar', async () => {
    const m = createSupabaseMock()
    api({ novo: 88 })
    await findOrCreateProdoctorPatient(asAdmin(m), conn, input, 40)
    const up = m.callsTo('prodoctor_patients', 'upsert')
    expect(up).toHaveLength(1)
    expect(up[0].payload).toMatchObject({ workspace_id: 'w1', patient_id: 'p1', paciente_codigo: 88 })
  })

  it('CPF parcial de outra pessoa não é reaproveitado', async () => {
    const m = createSupabaseMock()
    const spy = api({ cpf: [{ ...paciente(12, 'Outro', '01/01/1980'), cpf: '99912345678' }], novo: 60 })
    const r = await findOrCreateProdoctorPatient(asAdmin(m), conn, { ...input, phone: '' }, 40)
    expect(r).toEqual({ kind: 'created', codigo: 60 })
    expect(pathsOf(spy).some(p => p.endsWith('/Inserir'))).toBe(true)
  })

  it('telefone igual com mesmo nome e nascimento diferente cria paciente', async () => {
    const m = createSupabaseMock()
    api({ phone: [paciente(32, 'Joao da Silva', '21/05/1990')], novo: 61 })
    const r = await findOrCreateProdoctorPatient(asAdmin(m), conn, { ...input, cpf: null }, 40)
    expect(r).toEqual({ kind: 'created', codigo: 61 })
  })

  it('nome vazio nunca reaproveita telefone', async () => {
    const m = createSupabaseMock()
    const spy = api({ phone: [paciente(33, '', '20/05/1990')], novo: 62 })
    const r = await findOrCreateProdoctorPatient(asAdmin(m), conn, { ...input, cpf: null, fullName: '  ' }, 40)
    expect(r).toEqual({ kind: 'created', codigo: 62 })
    expect(spy.mock.calls.some(c => JSON.parse(String((c[1] as RequestInit).body ?? "{}")).campo === 2)).toBe(false)
  })

  it('falha ao gravar o vínculo não lança', async () => {
    const m = createSupabaseMock({ prodoctor_patients: { upsert: { error: { message: 'x' } } } })
    api({ novo: 5 })
    await expect(findOrCreateProdoctorPatient(asAdmin(m), conn, input, 40)).resolves.toEqual({ kind: 'created', codigo: 5 })
  })
})

describe('findOrCreateProdoctorPatient sem cadastro na MedScale (patientId null)', () => {
  it('não lê nem grava prodoctor_patients; a busca por telefone + nome + nascimento continua', async () => {
    const m = createSupabaseMock()
    api({ phone: [paciente(41, 'João da Silva', '20/05/1990')] })
    const r = await findOrCreateProdoctorPatient(asAdmin(m), conn, { ...input, patientId: null, cpf: null }, 40)
    expect(r).toEqual({ kind: 'found', codigo: 41 })
    expect(m.callsTo('prodoctor_patients')).toHaveLength(0)
  })

  it('cria no ProDoctor sem gravar vínculo', async () => {
    const m = createSupabaseMock()
    api({ novo: 77 })
    const r = await findOrCreateProdoctorPatient(asAdmin(m), conn, { ...input, patientId: null, cpf: null }, 40)
    expect(r).toEqual({ kind: 'created', codigo: 77 })
    expect(m.callsTo('prodoctor_patients')).toHaveLength(0)
  })
})
