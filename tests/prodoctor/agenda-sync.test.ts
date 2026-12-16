import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createSupabaseMock, filterValue, type SupabaseMockConfig } from '../helpers/supabase-mock'
import { encryptToken } from '@/lib/crypto'
import type { ProdoctorConnection } from '@/lib/prodoctor/connection'
import { listProdoctorDay, normalizePacienteCodigo, pacienteChave } from '@/lib/prodoctor/agenda'
import { AGENDA_FULL_DAYS, AGENDA_SHORT_DAYS, syncProdoctorAgenda } from '@/lib/prodoctor/agenda-sync'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const asAdmin = (m: ReturnType<typeof createSupabaseMock>) => m.client as any

const conn: ProdoctorConnection = {
  workspaceId: 'w1', enabled: true, apiKey: 'k', apiPassword: 'p',
  localCodigo: 3, usuarioCodigo: 7, particularConvenioCodigo: null,
}

beforeEach(() => {
  process.env.TOKEN_ENCRYPTION_KEY = 'a'.repeat(64)
})
afterEach(() => vi.restoreAllMocks())

/** Agenda/Listar de um dia: resposta como o swagger descreve. */
function listar(dayBr: string, agendamentos: unknown[] | null, extra: Record<string, unknown> = {}) {
  return {
    payload: {
      diaAgendaConsulta: {
        usuario: { codigo: 7 },
        localProDoctor: { codigo: 3 },
        data: dayBr,
        agendamentos,
        ...extra,
      },
    },
  }
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
const bodyOf = (call: unknown[]) => JSON.parse(String((call[1] as RequestInit).body))

describe('listProdoctorDay', () => {
  it('grava só as consultas: ignora horários livres, normaliza código em texto, descarta dados extras', async () => {
    const spy = vi.spyOn(global, 'fetch').mockResolvedValue(json(listar('20/12/2030', [
      { hora: '08:00', paciente: null, livre: true },
      { hora: '08:30', paciente: { codigo: '55', nome: 'Maria Souza' }, telefone: { numero: '61999990000' }, email: 'm@x.com', complemento: 'obs' },
      { hora: '09:00:00', paciente: { codigo: 56, nome: 'João Lima' }, estadoAgendaConsulta: { faltou: true } },
      { hora: '09:30', paciente: { codigo: null, nome: 'Sem Cadastro' } },
      { hora: '10:00', paciente: null, bloqueado: true, descricaoPaciente: 'Bloqueio' },
      { hora: 'xx', paciente: { codigo: 57, nome: 'Hora ruim' } },
    ])))
    const items = await listProdoctorDay(conn, '2030-12-20')
    expect(items).toEqual([
      { startsAt: '2030-12-20T11:30:00.000Z', pacienteCodigo: 55, pacienteNome: 'Maria Souza' },
      // Falta (faltou) continua consulta: status desconhecido conta como ativa.
      { startsAt: '2030-12-20T12:00:00.000Z', pacienteCodigo: 56, pacienteNome: 'João Lima' },
      { startsAt: '2030-12-20T12:30:00.000Z', pacienteCodigo: null, pacienteNome: 'Sem Cadastro' },
    ])
    expect(bodyOf(spy.mock.calls[0])).toEqual({ usuario: { codigo: 7 }, localProDoctor: { codigo: 3 }, data: '20/12/2030' })
    expect(String(spy.mock.calls[0][0])).toMatch(/\/api\/v1\/Agenda\/Listar$/)
  })

  it('lista vazia é um dia sem consultas', async () => {
    vi.spyOn(global, 'fetch').mockResolvedValue(json(listar('20/12/2030', [])))
    expect(await listProdoctorDay(conn, '2030-12-20')).toEqual([])
  })

  it.each([
    ['sem diaAgendaConsulta', { payload: {} }],
    ['payload nulo', { payload: null }],
    ['sem a lista', listar('20/12/2030', null)],
    ['outro dia', listar('21/12/2030', [])],
    ['outro local', listar('20/12/2030', [], { localProDoctor: { codigo: 4 } })],
    ['outro médico', listar('20/12/2030', [], { usuario: { codigo: 8 } })],
  ])('%s é erro, nunca dia vazio', async (_label, body) => {
    vi.spyOn(global, 'fetch').mockResolvedValue(json(body))
    await expect(listProdoctorDay(conn, '2030-12-20')).rejects.toThrow()
  })

  it('código: número ou texto vira número; inválido vira null', () => {
    expect(normalizePacienteCodigo(' 12 ')).toBe(12)
    expect(normalizePacienteCodigo(12)).toBe(12)
    expect(normalizePacienteCodigo('abc')).toBeNull()
    expect(normalizePacienteCodigo(0)).toBeNull()
    expect(pacienteChave({ pacienteCodigo: null, pacienteNome: ' Sém  Cadastro ' })).toBe('nome:sem cadastro')
  })
})

// ------------------------------------------------------------------ sync

const NOW = new Date('2030-12-20T13:00:00Z') // 10:00 em São Paulo

function unit(workspaceId: string, apiKey: string, syncedAt: string | null = null) {
  return {
    workspace_id: workspaceId,
    api_key_enc: encryptToken(apiKey),
    api_password_enc: encryptToken('p'),
    local_codigo: 3,
    usuario_codigo: 7,
    agenda_synced_at: syncedAt,
  }
}

function setup(units: ReturnType<typeof unit>[], extra: SupabaseMockConfig = {}) {
  return createSupabaseMock({
    prodoctor_connections: {
      select: { data: units },
      // Trava: a atualização condicional devolve a linha (pegou a trava).
      update: (call) =>
        call.filters.some((f) => f[0] === 'or')
          ? { data: [{ workspace_id: filterValue(call, 'eq', 'workspace_id') }] }
          : { data: null },
    },
    ...extra,
  })
}

/** Fetch simulado por chave de API: cada chamada responde com o handler daquela chave. */
function api(handler: (apiKey: string, day: string) => Response) {
  return vi.spyOn(global, 'fetch').mockImplementation(async (_url, init) => {
    const headers = (init as RequestInit).headers as Record<string, string>
    const body = JSON.parse(String((init as RequestInit).body))
    return handler(headers['X-APIKEY'], body.data)
  })
}

// Relógio novo a cada teste (andando 10 ms por leitura).
let opts: { now: Date; sleep: () => Promise<void>; clock: () => number }
beforeEach(() => {
  let t = NOW.getTime()
  opts = { now: NOW, sleep: async () => {}, clock: () => (t += 10) }
})

describe('syncProdoctorAgenda', () => {
  it('rodada curta lê hoje até +2, grava os vistos e apaga do dia o que não veio', async () => {
    const m = setup([unit('w1', 'chave-a')])
    const spy = api((_k, dayBr) => json(listar(dayBr, dayBr === '20/12/2030'
      ? [{ hora: '14:00', paciente: { codigo: 55, nome: 'Maria Souza' } }]
      : [])))
    const s = await syncProdoctorAgenda(asAdmin(m), { ...opts, full: false })

    expect(spy).toHaveBeenCalledTimes(AGENDA_SHORT_DAYS)
    expect(spy.mock.calls.map((c) => bodyOf(c).data)).toEqual(['20/12/2030', '21/12/2030', '22/12/2030'])
    expect(s.units[0]).toMatchObject({ workspaceId: 'w1', outcome: 'ok', daysOk: 3, daysFailed: 0, events: 1 })

    const upserts = m.callsTo('prodoctor_agenda_events', 'upsert')
    expect(upserts).toHaveLength(1)
    const row = (upserts[0].payload as Record<string, unknown>[])[0]
    expect(row).toMatchObject({ workspace_id: 'w1', local_codigo: 3, usuario_codigo: 7, paciente_codigo: 55, paciente_chave: '55' })
    expect(row).not.toHaveProperty('first_seen_at')
    expect(upserts[0].options).toEqual({ onConflict: 'workspace_id,local_codigo,usuario_codigo,starts_at,paciente_chave' })

    // Um delete por dia lido, limitado ao dia e ao que não foi visto agora.
    const deletes = m.callsTo('prodoctor_agenda_events', 'delete')
    expect(deletes).toHaveLength(3)
    expect(filterValue(deletes[0], 'gte', 'starts_at')).toBe('2030-12-20T03:00:00.000Z')
    expect(filterValue(deletes[0], 'lt', 'starts_at')).toBe('2030-12-21T03:00:00.000Z')
    expect(filterValue(deletes[0], 'lt', 'last_seen_at')).toBe(row.last_seen_at)

    // Fim: solta a trava e grava a hora da sincronização.
    const finals = m.callsTo('prodoctor_connections', 'update').map((c) => c.payload as Record<string, unknown>)
    expect(finals.some((p) => p.agenda_sync_started_at === null && typeof p.agenda_synced_at === 'string')).toBe(true)
  })

  it('nunca grava em appointments nem em patients, e nunca escreve no ProDoctor', async () => {
    const m = setup([unit('w1', 'chave-a')])
    const spy = api((_k, dayBr) => json(listar(dayBr, [{ hora: '14:00', paciente: { codigo: 55, nome: 'Maria' } }])))
    await syncProdoctorAgenda(asAdmin(m), { ...opts, full: true })
    expect(m.calls.filter((c) => c.table === 'appointments' || c.table === 'patients')).toHaveLength(0)
    expect(spy.mock.calls.every((c) => String(c[0]).endsWith('/Agenda/Listar'))).toBe(true)
    expect(spy).toHaveBeenCalledTimes(AGENDA_FULL_DAYS)
  })

  it('rodada completa lê 31 dias e aplica a retenção de 60 dias', async () => {
    const m = setup([unit('w1', 'chave-a')])
    api((_k, dayBr) => json(listar(dayBr, [])))
    const s = await syncProdoctorAgenda(asAdmin(m), { ...opts, full: true })
    expect(s.units[0].daysOk).toBe(AGENDA_FULL_DAYS)
    const retention = m.callsTo('prodoctor_agenda_events', 'delete').find((c) => !c.filters.some((f) => f[1] === 'workspace_id'))
    expect(filterValue(retention!, 'lt', 'starts_at')).toBe('2030-10-21T13:00:00.000Z')
  })

  it.each([
    ['sem diaAgendaConsulta', () => json({ payload: {} })],
    ['401', () => json({}, 401)],
    ['429', () => json({}, 429)],
    ['5xx', () => json({}, 503)],
    ['tempo esgotado', () => { throw new TypeError('network') }],
  ])('%s: nenhum evento apagado nem gravado', async (_label, fail) => {
    const m = setup([unit('w1', 'chave-a')])
    api(() => fail())
    const s = await syncProdoctorAgenda(asAdmin(m), { ...opts, full: false })
    expect(m.callsTo('prodoctor_agenda_events', 'delete')).toHaveLength(0)
    expect(m.callsTo('prodoctor_agenda_events', 'upsert')).toHaveLength(0)
    expect(s.units[0].daysOk).toBe(0)
    // Sem sincronização completa: agenda_synced_at não muda; o erro é registrado.
    const updates = m.callsTo('prodoctor_connections', 'update').map((c) => c.payload as Record<string, unknown>)
    expect(updates.some((p) => 'agenda_synced_at' in p)).toBe(false)
    expect(updates.some((p) => typeof p.last_error === 'string')).toBe(true)
  })

  it('um dia que falha não apaga nada dele; os outros seguem', async () => {
    const m = setup([unit('w1', 'chave-a')])
    api((_k, dayBr) => (dayBr === '21/12/2030' ? json({}, 503) : json(listar(dayBr, []))))
    const s = await syncProdoctorAgenda(asAdmin(m), { ...opts, full: false })
    expect(s.units[0]).toMatchObject({ outcome: 'partial', daysOk: 2, daysFailed: 1 })
    const deletedDays = m.callsTo('prodoctor_agenda_events', 'delete').map((c) => filterValue(c, 'gte', 'starts_at'))
    expect(deletedDays).toEqual(['2030-12-20T03:00:00.000Z', '2030-12-22T03:00:00.000Z'])
  })

  it('429 na primeira unidade: a segunda do mesmo contrato não é chamada; a de outro contrato é', async () => {
    const m = setup([unit('w1', 'chave-a'), unit('w2', 'chave-a'), unit('w3', 'chave-b')])
    const spy = api((key, dayBr) => (key === 'chave-a' ? json({}, 429) : json(listar(dayBr, []))))
    const s = await syncProdoctorAgenda(asAdmin(m), { ...opts, full: false })
    expect(s.units.map((u) => [u.workspaceId, u.outcome])).toEqual([['w1', 'blocked'], ['w2', 'blocked'], ['w3', 'ok']])
    const keys = spy.mock.calls.map((c) => ((c[1] as RequestInit).headers as Record<string, string>)['X-APIKEY'])
    // Uma chamada da chave-a (parou no 429, sem nova tentativa) e as 3 da chave-b.
    expect(keys).toEqual(['chave-a', 'chave-b', 'chave-b', 'chave-b'])
  })

  it('espera pelo menos 1 s entre chamadas', async () => {
    const m = setup([unit('w1', 'chave-a')])
    api((_k, dayBr) => json(listar(dayBr, [])))
    const sleep = vi.fn(async () => {})
    const t = NOW.getTime()
    await syncProdoctorAgenda(asAdmin(m), { full: false, now: NOW, sleep, clock: () => t })
    // Relógio parado: antes da 2ª e da 3ª chamada espera 1 s.
    expect(sleep.mock.calls).toEqual([[1000], [1000]])
  })

  it('rodada simultânea: sem a trava, a unidade não é lida', async () => {
    const m = createSupabaseMock({
      prodoctor_connections: { select: { data: [unit('w1', 'chave-a')] }, update: { data: [] } },
    })
    const spy = api(() => json({}))
    const s = await syncProdoctorAgenda(asAdmin(m), { ...opts, full: false })
    expect(s.units[0].outcome).toBe('locked')
    expect(spy).not.toHaveBeenCalled()
    expect(m.calls.filter((c) => c.table === 'prodoctor_agenda_events')).toHaveLength(0)
  })

  it('a trava é condicional (vazia ou vencida há 5 min) e confere se a opção segue ligada', async () => {
    const m = setup([unit('w1', 'chave-a')])
    api((_k, dayBr) => json(listar(dayBr, [])))
    await syncProdoctorAgenda(asAdmin(m), { ...opts, full: false })
    const lock = m.callsTo('prodoctor_connections', 'update')[0]
    expect(filterValue(lock, 'eq', 'agenda_sync_enabled')).toBe(true)
    expect(filterValue(lock, 'eq', 'enabled')).toBe(true)
    const or = lock.filters.find((f) => f[0] === 'or')![1] as string
    expect(or).toMatch(/^agenda_sync_started_at\.is\.null,agenda_sync_started_at\.lt\.2030-12-20T12:55:00/)
  })

  it('tempo acabando: para entre dois dias e não começa a próxima unidade', async () => {
    const m = setup([unit('w1', 'chave-a'), unit('w2', 'chave-b')])
    api((_k, dayBr) => json(listar(dayBr, [])))
    let t = NOW.getTime()
    const s = await syncProdoctorAgenda(asAdmin(m), {
      full: true, now: NOW, sleep: async () => {}, clock: () => (t += 1000), deadline: NOW.getTime() + 6500,
    })
    expect(s.units[0].outcome).toBe('stopped')
    expect(s.units[0].daysOk).toBeGreaterThan(0)
    expect(s.units[0].daysOk).toBeLessThan(AGENDA_FULL_DAYS)
    expect(s.units[1].outcome).toBe('stopped')
  })

  it('consulta desmarcada some na rodada seguinte', async () => {
    // 1ª rodada: viu a consulta; 2ª: a lista veio sem ela. O delete do dia leva
    // tudo com last_seen_at anterior ao desta rodada.
    const m = setup([unit('w1', 'chave-a')])
    let round = 0
    api((_k, dayBr) => json(listar(dayBr, round === 0 && dayBr === '20/12/2030' ? [{ hora: '14:00', paciente: { codigo: 55, nome: 'Maria' } }] : [])))
    await syncProdoctorAgenda(asAdmin(m), { ...opts, full: false })
    round = 1
    const before = m.callsTo('prodoctor_agenda_events', 'upsert').length
    await syncProdoctorAgenda(asAdmin(m), { ...opts, full: false })
    expect(m.callsTo('prodoctor_agenda_events', 'upsert').length).toBe(before)
    const lastDelete = m.callsTo('prodoctor_agenda_events', 'delete').at(-3)!
    expect(filterValue(lastDelete, 'gte', 'starts_at')).toBe('2030-12-20T03:00:00.000Z')
  })

  it('segredo ilegível: a unidade é pulada sem chamar o ProDoctor', async () => {
    const m = setup([{ ...unit('w1', 'chave-a'), api_key_enc: 'lixo' }])
    const spy = api(() => json({}))
    const s = await syncProdoctorAgenda(asAdmin(m), { ...opts, full: false })
    expect(s.units[0].outcome).toBe('unreadable')
    expect(spy).not.toHaveBeenCalled()
  })

  it('começa pela unidade sincronizada há mais tempo', async () => {
    const m = setup([unit('w1', 'chave-a')])
    api((_k, dayBr) => json(listar(dayBr, [])))
    await syncProdoctorAgenda(asAdmin(m), { ...opts, full: false })
    const list = m.callsTo('prodoctor_connections', 'select')[0]
    expect(list.filters).toContainEqual(['order', 'agenda_synced_at', { ascending: true, nullsFirst: true }])
    expect(filterValue(list, 'eq', 'agenda_sync_enabled')).toBe(true)
  })
})
