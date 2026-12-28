import { describe, expect, it } from 'vitest'
import { modalityLabel, loadModalities, withModality } from '@/lib/appointment-modality'
import { createSupabaseMock } from '../helpers/supabase-mock'

const load = (r: { data: unknown; error?: unknown }, ids: string[]) => {
  const m = createSupabaseMock({ appointments: { select: r } })
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return loadModalities(m.client as any, ids).then((map) => ({ map, m }))
}

describe('modalidade no painel', () => {
  it('rótulos; sem modalidade não há rótulo', () => {
    expect(modalityLabel('teleconsulta')).toBe('Teleconsulta')
    expect(modalityLabel('presencial')).toBe('Presencial')
    expect(modalityLabel(null)).toBeNull()
    expect(modalityLabel(undefined)).toBeNull()
  })

  it('junta a modalidade ao texto só quando existe', () => {
    expect(withModality('Consulta', 'teleconsulta')).toBe('Consulta · Teleconsulta')
    expect(withModality('Consulta', null)).toBe('Consulta')
  })

  it('lê por id; erro (migration pendente) vira vazio e lista vazia não consulta', async () => {
    const okRes = await load({ data: [{ id: 'a', modality: 'teleconsulta' }, { id: 'b', modality: null }] }, ['a', 'b'])
    expect([...okRes.map]).toEqual([['a', 'teleconsulta']])
    expect((await load({ data: null, error: { code: '42703' } }, ['a'])).map.size).toBe(0)
    const empty = await load({ data: [] }, [])
    expect(empty.m.calls).toHaveLength(0)
  })
})
