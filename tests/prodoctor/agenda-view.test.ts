import { describe, it, expect } from 'vitest'
import {
  beyondProdoctorRange,
  hideMirroredEvents,
  prodoctorSyncLine,
} from '@/lib/prodoctor/agenda-view'

const event = (over: Record<string, unknown> = {}) => ({
  id: 'e1', workspace_id: 'w1', starts_at: '2030-12-20T17:00:00.000Z', paciente_codigo: 55, paciente_nome: 'Maria', ...over,
})
const mirror = (over: Record<string, unknown> = {}) => ({
  workspace_id: 'w1', scheduled_at: '2030-12-20T14:00:00-03:00', status: 'agendado', prodoctor_paciente_codigo: 55, ...over,
})

describe('hideMirroredEvents', () => {
  it('espelho e evento iguais: aparece só o espelho', () => {
    expect(hideMirroredEvents([event()], [mirror()])).toEqual([])
  })
  it('espelho cancelado não esconde a importada', () => {
    expect(hideMirroredEvents([event()], [mirror({ status: 'cancelado' })])).toHaveLength(1)
  })
  it('outro paciente, outro horário ou outra unidade não escondem', () => {
    expect(hideMirroredEvents([event()], [mirror({ prodoctor_paciente_codigo: 56 })])).toHaveLength(1)
    expect(hideMirroredEvents([event()], [mirror({ scheduled_at: '2030-12-20T15:00:00-03:00' })])).toHaveLength(1)
    expect(hideMirroredEvents([event()], [mirror({ workspace_id: 'w2' })])).toHaveLength(1)
  })
  it('importada sem código nunca é escondida', () => {
    expect(hideMirroredEvents([event({ paciente_codigo: null })], [mirror()])).toHaveLength(1)
  })
})

describe('prodoctorSyncLine', () => {
  const now = new Date('2030-12-20T17:00:00Z') // 14:00 em SP
  it('atualizado há pouco', () => {
    expect(prodoctorSyncLine('2030-12-20T16:50:00Z', now)).toEqual({ stale: false, text: 'ProDoctor atualizado às 13:50' })
  })
  it('mais de 1 hora: desatualizada', () => {
    expect(prodoctorSyncLine('2030-12-20T15:30:00Z', now)).toEqual({
      stale: true,
      text: 'A agenda do ProDoctor está desatualizada desde 12:30. Confira por lá.',
    })
  })
  it('nunca atualizada', () => {
    expect(prodoctorSyncLine(null, now).stale).toBe(true)
  })
})

describe('beyondProdoctorRange', () => {
  const now = new Date('2030-12-01T12:00:00Z')
  it('dentro de 30 dias: sem aviso', () => {
    expect(beyondProdoctorRange(new Date('2030-12-31T23:59:00Z'), now)).toBe(false)
  })
  it('além de 30 dias: avisa', () => {
    expect(beyondProdoctorRange(new Date('2031-01-31T23:59:00Z'), now)).toBe(true)
  })
})
