import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { createSupabaseMock, type SupabaseMock } from '../helpers/supabase-mock'
import { decryptToken } from '@/lib/crypto'

const g = vi.hoisted(() => ({
  admin: null as unknown,
  session: { userId: 'u1', accountId: 'a1', workspaceId: 'w1', role: 'owner', modules: [] } as Record<string, unknown>,
  invalidateSlots: vi.fn(),
  invalidateBot: vi.fn(),
}))

vi.mock('@/lib/session/api', async () => {
  const actual = await vi.importActual<typeof import('@/lib/session/api')>('@/lib/session/api')
  return { ...actual, requireWorkspaceSession: async () => ({ session: g.session }) }
})
vi.mock('@/lib/supabase/server', () => ({ createAdminClient: () => (g.admin as SupabaseMock).client }))
vi.mock('@/lib/prodoctor/slots', () => ({ invalidateProdoctorSlots: g.invalidateSlots }))
vi.mock('@/lib/bot/config', () => ({ invalidateBotConfigCache: g.invalidateBot }))

import { GET as getConnections } from '@/app/api/prodoctor/connections/route'
import { PUT as putConnection } from '@/app/api/prodoctor/connections/[workspaceId]/route'
import { POST as postTest } from '@/app/api/prodoctor/test/route'
import { GET as getCatalog } from '@/app/api/prodoctor/catalog/[workspaceId]/route'
import { GET as getMap, PUT as putMap } from '@/app/api/prodoctor/insurer-map/[workspaceId]/route'
import { encryptToken } from '@/lib/crypto'

let mock: SupabaseMock
const WS = { id: 'w1', name: 'Unidade 1', scheduling_mode: 'internal', is_outsourced: false, external_clinic_phone: null }
const params = (workspaceId = 'w1') => ({ params: Promise.resolve({ workspaceId }) })
const json = (url: string, method: string, body?: unknown) =>
  new NextRequest(`http://localhost${url}`, { method, body: body === undefined ? undefined : JSON.stringify(body) })

function savedRow(over: Record<string, unknown> = {}) {
  return {
    workspace_id: 'w1', enabled: false,
    api_key_enc: encryptToken('chave-salva-1234'), api_password_enc: encryptToken('senha-salva'),
    api_key_last4: '1234', local_codigo: null, local_nome: null, usuario_codigo: null, usuario_nome: null,
    particular_convenio_codigo: null, particular_convenio_nome: null,
    last_error: null, last_error_at: null, last_ok_at: null, ...over,
  }
}

function setup(opts: { ws?: unknown; conn?: unknown; insurers?: unknown[]; map?: unknown[] } = {}) {
  mock = createSupabaseMock({
    workspaces: { select: { data: 'ws' in opts ? opts.ws : WS, error: null } },
    prodoctor_connections: {
      select: { data: opts.conn ?? null, error: null },
      insert: { data: null, error: null },
      update: { data: null, error: null },
    },
    health_insurers: { select: { data: opts.insurers ?? [], error: null } },
    prodoctor_insurer_map: { select: { data: opts.map ?? [], error: null }, upsert: { data: null, error: null }, delete: { data: null, error: null } },
  })
  g.admin = mock
}

beforeEach(() => {
  process.env.TOKEN_ENCRYPTION_KEY = 'a'.repeat(64)
  g.session = { userId: 'u1', accountId: 'a1', workspaceId: 'w1', role: 'owner', modules: [] }
  g.invalidateSlots.mockReset()
  g.invalidateBot.mockReset()
  vi.restoreAllMocks()
  setup()
})

describe('permissões e escopo', () => {
  it('member recebe 403', async () => {
    g.session = { ...g.session, role: 'member' }
    const res = await putConnection(json('/x', 'PUT', {}), params())
    expect(res.status).toBe(403)
    expect((await getConnections(json('/x', 'GET'))).status).toBe(403)
    expect(mock.calls).toHaveLength(0)
  })

  it('workspace de outra account recebe 404', async () => {
    setup({ ws: null })
    const res = await putConnection(json('/x', 'PUT', { apiKey: 'k', apiPassword: 'p' }), params('w9'))
    expect(res.status).toBe(404)
    expect(mock.callsTo('prodoctor_connections', 'insert')).toHaveLength(0)
    const [q] = mock.callsTo('workspaces', 'select')
    expect(q.filters).toContainEqual(['eq', 'account_id', 'a1'])
  })
})

describe('GET /connections', () => {
  it('não devolve chave nem senha', async () => {
    mock = createSupabaseMock({
      workspaces: { select: { data: [WS], error: null } },
      prodoctor_connections: { select: { data: [savedRow({ local_codigo: 3, local_nome: 'L' })], error: null } },
    })
    g.admin = mock
    const res = await getConnections(json('/api/prodoctor/connections', 'GET'))
    const text = JSON.stringify(await res.json())
    expect(res.status).toBe(200)
    expect(text).not.toContain('_enc')
    expect(text).not.toContain('chave-salva')
    expect(text).not.toContain('senha-salva')
    expect(text).toContain('"apiKeyLast4":"1234"')
    expect(text).toContain('"connected":true')
  })
})

describe('PUT /connections/[workspaceId]', () => {
  it('criptografa e guarda os 4 últimos', async () => {
    const res = await putConnection(json('/x', 'PUT', { apiKey: 'minha-chave-9876', apiPassword: 'minha-senha' }), params())
    expect(res.status).toBe(200)
    const [ins] = mock.callsTo('prodoctor_connections', 'insert')
    const p = ins.payload as Record<string, unknown>
    expect(p.api_key_enc).not.toBe('minha-chave-9876')
    expect(decryptToken(p.api_key_enc as string)).toBe('minha-chave-9876')
    expect(decryptToken(p.api_password_enc as string)).toBe('minha-senha')
    expect(p.api_key_last4).toBe('9876')
    expect(p.updated_by).toBe('u1')
    const text = JSON.stringify(await res.json())
    expect(text).not.toContain('_enc')
    expect(text).not.toContain('minha-chave')
    expect(g.invalidateBot).toHaveBeenCalledWith('a1')
  })

  it('sem chave numa unidade nova recusa', async () => {
    const res = await putConnection(json('/x', 'PUT', { apiKey: '', apiPassword: '' }), params())
    expect(res.status).toBe(400)
    expect(mock.callsTo('prodoctor_connections', 'insert')).toHaveLength(0)
  })

  it('chave vazia mantém a salva', async () => {
    setup({ conn: savedRow() })
    const res = await putConnection(json('/x', 'PUT', { apiKey: '', apiPassword: '', particularConvenioCodigo: 5, particularConvenioNome: 'Particular' }), params())
    expect(res.status).toBe(200)
    const [upd] = mock.callsTo('prodoctor_connections', 'update')
    const p = upd.payload as Record<string, unknown>
    expect(p).not.toHaveProperty('api_key_enc')
    expect(p).not.toHaveProperty('api_password_enc')
    expect(p).not.toHaveProperty('api_key_last4')
    expect(p.particular_convenio_codigo).toBe(5)
    expect(g.invalidateSlots).not.toHaveBeenCalled()
  })

  it('trocar o médico invalida os horários em cache', async () => {
    setup({ conn: savedRow({ local_codigo: 3, usuario_codigo: 7 }) })
    const res = await putConnection(json('/x', 'PUT', { usuarioCodigo: 8, usuarioNome: 'Dra. B' }), params())
    expect(res.status).toBe(200)
    expect(g.invalidateSlots).toHaveBeenCalledWith(mock.client, 'w1')
  })

  it('recusa ligar em unidade externa', async () => {
    setup({ ws: { ...WS, scheduling_mode: 'external' }, conn: savedRow({ local_codigo: 3, usuario_codigo: 7 }) })
    const res = await putConnection(json('/x', 'PUT', { enabled: true }), params())
    expect(res.status).toBe(400)
    expect(mock.callsTo('prodoctor_connections', 'update')).toHaveLength(0)
  })

  it('recusa ligar em unidade terceirizada', async () => {
    setup({ ws: { ...WS, is_outsourced: true, external_clinic_phone: '5571999990000' }, conn: savedRow({ local_codigo: 3, usuario_codigo: 7 }) })
    const res = await putConnection(json('/x', 'PUT', { enabled: true }), params())
    expect(res.status).toBe(400)
  })

  it('recusa ligar sem médico', async () => {
    setup({ conn: savedRow({ local_codigo: 3 }) })
    const res = await putConnection(json('/x', 'PUT', { enabled: true }), params())
    expect(res.status).toBe(400)
    expect(mock.callsTo('prodoctor_connections', 'update')).toHaveLength(0)
  })

  it('liga com local e médico', async () => {
    setup({ conn: savedRow({ local_codigo: 3, usuario_codigo: 7 }) })
    const res = await putConnection(json('/x', 'PUT', { enabled: true }), params())
    expect(res.status).toBe(200)
    expect((mock.callsTo('prodoctor_connections', 'update')[0].payload as Record<string, unknown>).enabled).toBe(true)
  })

  it('corpo inválido recusa', async () => {
    const res = await putConnection(json('/x', 'PUT', { apiKey: 'k'.repeat(201), apiPassword: 'p' }), params())
    expect(res.status).toBe(400)
    const res2 = await putConnection(json('/x', 'PUT', { apiKey: 'minha-chave-9876', apiPassword: 'p', localCodigo: -1 }), params())
    expect(res2.status).toBe(400)
  })

  it('chave curta recusa (os 4 últimos não podem expor a chave)', async () => {
    const res = await putConnection(json('/x', 'PUT', { apiKey: 'curta-12345', apiPassword: 'p' }), params())
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'Chave da API inválida.' })
    expect(mock.callsTo('prodoctor_connections', 'insert')).toHaveLength(0)
  })

  it('nova chave ou senha limpa o último erro', async () => {
    setup({ conn: savedRow({ last_error: 'Chave recusada', last_error_at: '2026-12-01T00:00:00Z' }) })
    const res = await putConnection(json('/x', 'PUT', { apiKey: 'nova-chave-0001', apiPassword: '' }), params())
    expect(res.status).toBe(200)
    expect(mock.callsTo('prodoctor_connections', 'update')[0].payload).toMatchObject({ last_error: null, last_error_at: null })

    setup({ conn: savedRow({ last_error: 'Chave recusada', last_error_at: '2026-12-01T00:00:00Z' }) })
    await putConnection(json('/x', 'PUT', { apiKey: '', apiPassword: 'nova-senha' }), params())
    expect(mock.callsTo('prodoctor_connections', 'update')[0].payload).toMatchObject({ last_error: null, last_error_at: null })
  })

  it('salvar sem trocar credenciais mantém o último erro', async () => {
    setup({ conn: savedRow({ last_error: 'Chave recusada' }) })
    await putConnection(json('/x', 'PUT', { particularConvenioCodigo: 5 }), params())
    expect(mock.callsTo('prodoctor_connections', 'update')[0].payload).not.toHaveProperty('last_error')
  })
})

describe('POST /test', () => {
  it('devolve erro legível em 401', async () => {
    setup({ conn: savedRow() })
    vi.spyOn(global, 'fetch').mockResolvedValue(new Response('{}', { status: 401 }))
    const res = await postTest(json('/api/prodoctor/test', 'POST', { workspaceId: 'w1' }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: false, error: 'Chave ou senha do ProDoctor recusadas (ou contrato inativo).' })
  })

  it('usa as credenciais digitadas e devolve os locais', async () => {
    const f = vi.spyOn(global, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ payload: { locaisProDoctor: [{ codigo: 3, nome: 'Matriz' }] } }), { status: 200 }),
    )
    const res = await postTest(json('/api/prodoctor/test', 'POST', { workspaceId: 'w1', apiKey: 'k', apiPassword: 'p' }))
    expect(await res.json()).toEqual({ ok: true, locais: [{ codigo: 3, nome: 'Matriz' }] })
    expect(f).toHaveBeenCalled()
  })

  it('sem credenciais digitadas nem salvas recusa', async () => {
    const res = await postTest(json('/api/prodoctor/test', 'POST', { workspaceId: 'w1' }))
    expect(res.status).toBe(400)
  })
})

describe('GET /catalog', () => {
  it('sem credenciais salvas recusa', async () => {
    const res = await getCatalog(json('/api/prodoctor/catalog/w1?kind=locais', 'GET'), params())
    expect(res.status).toBe(400)
  })

  it('kind inválido recusa', async () => {
    setup({ conn: savedRow() })
    const res = await getCatalog(json('/api/prodoctor/catalog/w1?kind=x', 'GET'), params())
    expect(res.status).toBe(400)
  })

  it('convenios filtra pelo local e médico salvos', async () => {
    setup({ conn: savedRow({ local_codigo: 3, usuario_codigo: 7 }) })
    const f = vi.spyOn(global, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ payload: { convenios: [{ codigo: 1, nome: 'Unimed' }] } }), { status: 200 }),
    )
    const res = await getCatalog(json('/api/prodoctor/catalog/w1?kind=convenios', 'GET'), params())
    expect(await res.json()).toEqual({ items: [{ codigo: 1, nome: 'Unimed' }] })
    const sent = JSON.parse((f.mock.calls[0][1] as RequestInit).body as string)
    expect(sent.localProDoctor).toEqual({ codigo: 3 })
    expect(sent.usuario).toEqual({ codigo: 7 })
  })
})

describe('insurer-map', () => {
  const insurers = [{ id: 'i1', name: 'Unimed' }, { id: 'i2', name: 'Bradesco' }]

  it('GET lista todos os convênios da account com o mapeamento', async () => {
    setup({ insurers, map: [{ insurer_id: 'i1', convenio_codigo: 11, convenio_nome: 'UNIMED PRO' }] })
    const res = await getMap(json('/x', 'GET'), params())
    expect(await res.json()).toEqual({
      items: [
        { insurerId: 'i1', insurerName: 'Unimed', convenioCodigo: 11, convenioNome: 'UNIMED PRO' },
        { insurerId: 'i2', insurerName: 'Bradesco', convenioCodigo: null, convenioNome: null },
      ],
    })
  })

  it('PUT substitui o mapeamento', async () => {
    setup({ insurers })
    const res = await putMap(json('/x', 'PUT', {
      items: [
        { insurerId: 'i1', convenioCodigo: 11, convenioNome: 'UNIMED PRO' },
        { insurerId: 'i2', convenioCodigo: null },
      ],
    }), params())
    expect(res.status).toBe(200)
    const [up] = mock.callsTo('prodoctor_insurer_map', 'upsert')
    expect(up.payload).toEqual([{ workspace_id: 'w1', insurer_id: 'i1', convenio_codigo: 11, convenio_nome: 'UNIMED PRO' }])
    const [del] = mock.callsTo('prodoctor_insurer_map', 'delete')
    expect(del.filters).toContainEqual(['eq', 'workspace_id', 'w1'])
    expect(del.filters.some((f) => f[0] === 'not' && f[1] === 'insurer_id')).toBe(true)
  })

  it('PUT com convênio de outra account recusa', async () => {
    setup({ insurers })
    const res = await putMap(json('/x', 'PUT', { items: [{ insurerId: 'zz', convenioCodigo: 1 }] }), params())
    expect(res.status).toBe(400)
    expect(mock.callsTo('prodoctor_insurer_map', 'upsert')).toHaveLength(0)
  })
})

describe('agenda do ProDoctor na /agenda (opção da unidade)', () => {
  // A leitura de agenda_sync_* é uma consulta à parte, que devolve lista.
  function setupAgenda(conn: Record<string, unknown>, agenda: unknown) {
    mock = createSupabaseMock({
      workspaces: { select: { data: WS, error: null } },
      prodoctor_connections: {
        select: (call) =>
          call.filters.some((f) => f[0] === 'select' && String(f[1]).includes('agenda_sync_enabled'))
            ? (agenda as { data: unknown; error: unknown })
            : { data: conn, error: null },
        update: { data: null, error: null },
      },
    })
    g.admin = mock
  }
  const ON = () => savedRow({ enabled: true, local_codigo: 3, usuario_codigo: 7 })

  it('liga com a conexão ligada e completa', async () => {
    setupAgenda(ON(), { data: [{ workspace_id: 'w1', agenda_sync_enabled: false, agenda_synced_at: null }], error: null })
    const res = await putConnection(json('/x', 'PUT', { agendaSyncEnabled: true }), params())
    expect(res.status).toBe(200)
    expect((mock.callsTo('prodoctor_connections', 'update')[0].payload as Record<string, unknown>).agenda_sync_enabled).toBe(true)
  })

  it('recusa ligar com a conexão desligada', async () => {
    setupAgenda(savedRow({ local_codigo: 3, usuario_codigo: 7 }), { data: [{ workspace_id: 'w1', agenda_sync_enabled: false, agenda_synced_at: null }], error: null })
    const res = await putConnection(json('/x', 'PUT', { agendaSyncEnabled: true }), params())
    expect(res.status).toBe(400)
    expect(mock.callsTo('prodoctor_connections', 'update')).toHaveLength(0)
  })

  it('desligar a conexão desliga a opção junto', async () => {
    setupAgenda(ON(), { data: [{ workspace_id: 'w1', agenda_sync_enabled: true, agenda_synced_at: null }], error: null })
    const res = await putConnection(json('/x', 'PUT', { enabled: false }), params())
    expect(res.status).toBe(200)
    const p = mock.callsTo('prodoctor_connections', 'update')[0].payload as Record<string, unknown>
    expect(p).toMatchObject({ enabled: false, agenda_sync_enabled: false })
  })

  it('sem a migration: o card funciona e a opção vem indisponível (null)', async () => {
    mock = createSupabaseMock({
      workspaces: { select: { data: [WS], error: null } },
      prodoctor_connections: {
        select: (call) =>
          call.filters.some((f) => f[0] === 'select' && String(f[1]).includes('agenda_sync_enabled'))
            ? { data: null, error: { code: '42703', message: 'column does not exist' } }
            : { data: [ON()], error: null },
      },
    })
    g.admin = mock
    const body = await (await getConnections(json('/api/prodoctor/connections', 'GET'))).json()
    expect(body.units[0]).toMatchObject({ enabled: true, agendaSyncEnabled: null })
  })

  it('sem a migration: ligar a opção é recusado', async () => {
    setupAgenda(ON(), { data: null, error: { code: '42703', message: 'column does not exist' } })
    const res = await putConnection(json('/x', 'PUT', { agendaSyncEnabled: true }), params())
    expect(res.status).toBe(400)
  })

  it('valor que não é booleano é recusado', async () => {
    setupAgenda(ON(), { data: [], error: null })
    const res = await putConnection(json('/x', 'PUT', { agendaSyncEnabled: 'sim' }), params())
    expect(res.status).toBe(400)
  })
})

describe('teleconsulta (opção da unidade)', () => {
  const PENDING = { data: null, error: { code: '42703', message: 'column does not exist' } }
  function setupTele(conn: Record<string, unknown>, tele: unknown) {
    mock = createSupabaseMock({
      workspaces: { select: { data: WS, error: null } },
      prodoctor_connections: {
        select: (call) => {
          const cols = String(call.filters.find((f) => f[0] === 'select')?.[1])
          if (cols.includes('teleconsulta_enabled')) return tele as { data: unknown; error: unknown }
          if (cols.includes('agenda_sync_enabled')) return PENDING
          return { data: conn, error: null }
        },
        update: { data: null, error: null },
      },
    })
    g.admin = mock
  }
  const ON = () => savedRow({ enabled: true, local_codigo: 3, usuario_codigo: 7 })
  const OFF_ROW = { data: [{ workspace_id: 'w1', teleconsulta_enabled: false }], error: null }
  const payload = () => mock.callsTo('prodoctor_connections', 'update')[0].payload as Record<string, unknown>

  it('liga com a integração ligada', async () => {
    setupTele(ON(), OFF_ROW)
    const res = await putConnection(json('/x', 'PUT', { teleconsultaEnabled: true }), params())
    expect(res.status).toBe(200)
    expect(payload().teleconsulta_enabled).toBe(true)
    expect((await res.json()).teleconsultaEnabled).toBe(false) // relido do banco
  })

  it('recusa ligar com a integração desligada', async () => {
    setupTele(savedRow({ local_codigo: 3, usuario_codigo: 7 }), OFF_ROW)
    const res = await putConnection(json('/x', 'PUT', { teleconsultaEnabled: true }), params())
    expect(res.status).toBe(400)
    expect(mock.callsTo('prodoctor_connections', 'update')).toHaveLength(0)
  })

  it('desligar a conexão desliga a opção junto', async () => {
    setupTele(ON(), { data: [{ workspace_id: 'w1', teleconsulta_enabled: true }], error: null })
    await putConnection(json('/x', 'PUT', { enabled: false }), params())
    expect(payload()).toMatchObject({ enabled: false, teleconsulta_enabled: false })
  })

  it('salvar sem mexer na opção não a altera', async () => {
    setupTele(ON(), OFF_ROW)
    await putConnection(json('/x', 'PUT', { enabled: true }), params())
    expect(payload()).not.toHaveProperty('teleconsulta_enabled')
  })

  it('sem a migration: opção indisponível (null) e ligar é recusado', async () => {
    setupTele(ON(), PENDING)
    const saved = await putConnection(json('/x', 'PUT', { enabled: true }), params())
    expect(saved.status).toBe(200)
    expect((await saved.json()).teleconsultaEnabled).toBeNull()
    const res = await putConnection(json('/x', 'PUT', { teleconsultaEnabled: true }), params())
    expect(res.status).toBe(400)
  })

  it('valor que não é booleano é recusado', async () => {
    setupTele(ON(), OFF_ROW)
    expect((await putConnection(json('/x', 'PUT', { teleconsultaEnabled: 'sim' }), params())).status).toBe(400)
  })
})
