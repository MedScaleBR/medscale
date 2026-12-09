import { describe, it, expect, beforeEach } from 'vitest'
import { createSupabaseMock } from '../helpers/supabase-mock'
import { encryptToken } from '@/lib/crypto'
import {
  loadProdoctorConnection,
  recordProdoctorResult,
  loadProdoctorInsurerMap,
} from '@/lib/prodoctor/connection'
import { ProdoctorAuthError } from '@/lib/prodoctor/client'

beforeEach(() => {
  process.env.TOKEN_ENCRYPTION_KEY = 'a'.repeat(64)
})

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

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const asAdmin = (m: ReturnType<typeof createSupabaseMock>) => m.client as any

describe('loadProdoctorConnection', () => {
  it('devolve credenciais decriptadas', async () => {
    const m = createSupabaseMock({ prodoctor_connections: { select: { data: linha() } } })
    const c = await loadProdoctorConnection(asAdmin(m), 'w1')
    expect(c).toEqual({
      workspaceId: 'w1', enabled: true, apiKey: 'k', apiPassword: 'p',
      localCodigo: 3, usuarioCodigo: 7, particularConvenioCodigo: 9,
    })
  })

  it('devolve null desligada', async () => {
    const m = createSupabaseMock({ prodoctor_connections: { select: { data: linha({ enabled: false }) } } })
    expect(await loadProdoctorConnection(asAdmin(m), 'w1')).toBeNull()
  })

  it('devolve null sem médico', async () => {
    const m = createSupabaseMock({ prodoctor_connections: { select: { data: linha({ usuario_codigo: null }) } } })
    expect(await loadProdoctorConnection(asAdmin(m), 'w1')).toBeNull()
  })

  it('devolve null com erro de tabela', async () => {
    const m = createSupabaseMock({ prodoctor_connections: { select: { data: null, error: { message: 'relation does not exist' } } } })
    expect(await loadProdoctorConnection(asAdmin(m), 'w1')).toBeNull()
  })

  it('devolve null quando a decriptação falha', async () => {
    const m = createSupabaseMock({ prodoctor_connections: { select: { data: linha({ api_key_enc: 'lixo-ilegivel' }) } } })
    await expect(loadProdoctorConnection(asAdmin(m), 'w1')).resolves.toBeNull()
  })
})

describe('recordProdoctorResult', () => {
  it('grava last_ok_at em sucesso', async () => {
    const m = createSupabaseMock({})
    await recordProdoctorResult(asAdmin(m), 'w1', null)
    const [call] = m.callsTo('prodoctor_connections', 'update')
    expect(call.payload).toHaveProperty('last_ok_at')
  })

  it('sucesso limpa o último erro (card volta ao normal)', async () => {
    const m = createSupabaseMock({})
    await recordProdoctorResult(asAdmin(m), 'w1', null)
    const [call] = m.callsTo('prodoctor_connections', 'update')
    expect(call.payload).toMatchObject({ last_error: null, last_error_at: null })
  })

  it('grava last_error sem lançar', async () => {
    const m = createSupabaseMock({ prodoctor_connections: { update: { error: { message: 'boom' } } } })
    await expect(recordProdoctorResult(asAdmin(m), 'w1', new ProdoctorAuthError('x', 401))).resolves.toBeUndefined()
    const [call] = m.callsTo('prodoctor_connections', 'update')
    expect(call.payload).toHaveProperty('last_error')
    expect(call.payload).toHaveProperty('last_error_at')
  })
})

describe('loadProdoctorInsurerMap', () => {
  it('monta o mapa insurer_id → convenio_codigo', async () => {
    const m = createSupabaseMock({
      prodoctor_insurer_map: { select: { data: [{ insurer_id: 'i1', convenio_codigo: 5 }] } },
    })
    const map = await loadProdoctorInsurerMap(asAdmin(m), 'w1')
    expect(map.get('i1')).toBe(5)
  })
})
