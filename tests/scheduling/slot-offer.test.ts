import { describe, it, expect } from 'vitest'
import { periodOf, pickOffers, compactTimes, formatOffers } from '@/lib/scheduling/slot-offer'

describe('periodOf', () => {
  it.each([
    ['07:00', 'manha', 'inicio'], ['09:29', 'manha', 'inicio'], ['09:30', 'manha', 'meio'],
    ['10:59', 'manha', 'meio'], ['11:00', 'manha', 'fim'], ['11:59', 'manha', 'fim'],
    ['12:00', 'tarde', 'inicio'], ['14:29', 'tarde', 'inicio'], ['14:30', 'tarde', 'meio'],
    ['16:29', 'tarde', 'meio'], ['16:30', 'tarde', 'fim'], ['17:59', 'tarde', 'fim'], ['18:00', 'noite', null],
  ])('%s', (t, shift, part) => expect(periodOf(t)).toEqual({ shift, part }))
})

describe('pickOffers', () => {
  it('2ª é o adjacente do mesmo turno', () =>
    expect(pickOffers(['08:00', '08:30', '09:00', '09:30', '10:30'], ['09:30', '10:30'])).toEqual({ first: '08:00', second: '09:30' }))
  it('adjacente só em outro turno: usa o segundo livre', () =>
    expect(pickOffers(['08:00', '08:30', '16:00'], ['16:00'])).toEqual({ first: '08:00', second: '08:30' }))
  it('a 1ª ser adjacente não repete na 2ª', () =>
    expect(pickOffers(['08:00', '08:30'], ['08:00'])).toEqual({ first: '08:00', second: '08:30' }))
  it('sem adjacência (ProDoctor)', () =>
    expect(pickOffers(['14:00', '14:20'])).toEqual({ first: '14:00', second: '14:20' }))
  it('um horário só, e nenhum', () => {
    expect(pickOffers(['19:00'])).toEqual({ first: '19:00', second: null })
    expect(pickOffers([])).toEqual({ first: null, second: null })
  })
})

describe('compactTimes', () => {
  it('4 ou mais em sequência regular viram faixa', () =>
    expect(compactTimes(['08:00', '08:30', '09:00', '09:30'])).toBe('08:00 a 09:30 (de 30 em 30 min)'))
  it('até 3 ficam por extenso', () => expect(compactTimes(['08:00', '08:30', '09:00'])).toBe('08:00, 08:30, 09:00'))
  it('buraco quebra a faixa', () =>
    expect(compactTimes(['08:00', '08:30', '09:00', '09:30', '11:00'])).toBe('08:00 a 09:30 (de 30 em 30 min), 11:00'))
})

describe('formatOffers', () => {
  it('dia detalhado', () => {
    const text = formatOffers({ '2027-01-08': ['08:00', '09:30', '11:00', '14:00', '17:00'] }, { '2027-01-08': ['09:30'] })
    expect(text).toBe(
      '  • sexta-feira, 8 de janeiro (2027-01-08) — 1ª oferta: 08:00 | 2ª oferta: 09:30\n' +
      '    Manhã: início 08:00 | meio 09:30 | fim 11:00\n' +
      '    Tarde: início 14:00 | meio sem vaga | fim 17:00')
  })
  it('dia detalhado lista todos os horários livres de cada período', () => {
    const text = formatOffers({ '2027-01-08': ['08:00', '08:30', '09:00', '10:00', '10:30', '11:00', '11:30'] })
    expect(text).toContain('Manhã: início 08:00, 08:30, 09:00 | meio 10:00, 10:30 | fim 11:00, 11:30')
    const range = formatOffers({ '2027-01-08': ['07:00', '07:30', '08:00', '08:30'] })
    expect(range).toContain('início 07:00 a 08:30 (de 30 em 30 min)')
  })
  it('turno sem nenhum horário não aparece', () => {
    const text = formatOffers({ '2027-01-08': ['19:00'] })
    expect(text).toContain('1ª oferta: 19:00 | 2ª oferta: não há')
    expect(text).toContain('Noite: 19:00')
    expect(text).not.toMatch(/Manhã|Tarde/)
  })
  it('depois dos dias detalhados, uma linha por turno sem os períodos', () => {
    const text = formatOffers({ '2027-01-08': ['08:00'], '2027-01-11': ['08:00', '14:00'] }, {}, 1)
    expect(text).toContain('segunda-feira, 11 de janeiro (2027-01-11) — 1ª oferta: 08:00 | 2ª oferta: 14:00 — Manhã: 08:00; Tarde: 14:00')
  })
  it('vazio', () => expect(formatOffers({})).toBe('Sem horários disponíveis nos próximos dias.'))
})
