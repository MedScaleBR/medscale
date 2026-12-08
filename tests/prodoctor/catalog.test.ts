import { describe, it, expect, vi, afterEach } from 'vitest'
import { listLocais, listConvenios } from '@/lib/prodoctor/catalog'

const creds = { apiKey: 'k', apiPassword: 'p' }

function ok(payload: unknown) {
  return vi.spyOn(global, 'fetch').mockResolvedValue(new Response(JSON.stringify({ payload }), { status: 200 }))
}

afterEach(() => vi.restoreAllMocks())

describe('catálogo', () => {
  it('listLocais ordena por nome', async () => {
    ok({ locaisProDoctor: [{ codigo: 2, nome: 'Zeta' }, { codigo: 1, nome: 'Alfa' }] })
    expect(await listLocais(creds)).toEqual([{ codigo: 1, nome: 'Alfa' }, { codigo: 2, nome: 'Zeta' }])
  })

  it('listConvenios envia filtro de local e médico', async () => {
    const spy = ok({ convenios: [{ codigo: 1, nome: 'Unimed' }] })
    const r = await listConvenios(creds, { localCodigo: 3, usuarioCodigo: 7 })
    const body = JSON.parse(String((spy.mock.calls[0][1] as RequestInit).body))
    expect(body.localProDoctor).toEqual({ codigo: 3 })
    expect(body.usuario).toEqual({ codigo: 7 })
    expect(r).toEqual([{ codigo: 1, nome: 'Unimed' }])
  })
})
