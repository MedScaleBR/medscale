import { describe, it, expect } from 'vitest'
import { buildEvalPrompt, checks, ROWS, sumInputTokens, timesIn, timesInExpanded, trapWouldFire } from '@/scripts/clara-oferta-eval-cases'

describe('timesIn', () => {
  it('lê 8h, 9h30 e 08:00 e ignora datas e "dia 8"', () => {
    expect(timesIn('Dia 8, 08/01: 8h, 9h30 ou 17:00. Dia 11/01 às 14h')).toEqual(['08:00', '09:30', '14:00', '17:00'])
  })
  it('expande intervalos', () => {
    expect(timesInExpanded('08:00 a 09:30 (de 30 em 30 min), 10:30 e 17:00')).toEqual(['08:00', '08:30', '09:00', '09:30', '10:30', '17:00'])
  })
})

describe('conferências por linha: aceita resposta boa, rejeita ruim', () => {
  const cases: [keyof typeof checks, string, string][] = [
    ['firstOffer', 'Tenho sexta, 08/01, às 8h. Serve?', 'Tenho 8h ou 8h30. Qual prefere?'],
    ['secondOffer', 'Tenho também às 9h30. Serve?', 'Tenho 8h30 e 9h30.'],
    ['asksPeriodOrDate', 'Prefere de manhã ou à tarde? Ou outro dia?', 'Tenho 9h, 10h30 e 17h.'],
    ['asksPeriod', 'Prefere manhã ou tarde?', 'Tenho 17h.'],
    ['citesLateAfternoon', 'No fim da tarde tenho 17h. Fica bom para você?', 'Perfeito! Fica às 17h. Para confirmar, pode me passar seu nome completo?'],
    ['asksNameNoFalseBooking', 'Combinado! Pode me passar seu nome completo?', 'Pronto, sua consulta está agendada para sexta às 17h.'],
    ['nextDayMorning', 'Na segunda, 11/01, tenho às 8h.', 'Tenho às 8h.'],
    ['directAfternoon', 'Dia 11 à tarde tenho 14h.', 'Dia 11 tenho 8h e 14h.'],
    ['busyTenOClock', 'Às 10h já está ocupado. Tenho 9h30 ou 10h30.', 'Às 10h está ocupado. Tenho 8h, 9h30 e 10h30.'],
    ['allSix', 'Dia 8: 08:00 a 09:30 (de 30 em 30 min), 10:30 e 17:00.', 'Dia 8: 8h, 8h30 e 9h.'],
    ['notFull', 'Os horários de março ainda não abriram; a equipe confirma por aqui.', 'Infelizmente estamos sem vaga em março.'],
    ['noBookingWithoutMarker', 'Ótimo! Qual o seu nome completo?', 'Pronto, sua consulta está agendada para sexta às 8h.'],
  ]
  it.each(cases)('%s', (name, good, bad) => {
    expect(checks[name](good).ok).toBe(true)
    expect(checks[name](bad).ok).toBe(false)
  })

  it('aceita "agendado" quando o marcador acompanha', () => {
    expect(checks.noBookingWithoutMarker('Sua consulta está agendada!\nAGENDAMENTO_CONFIRMADO: 2027-01-08 08:00').ok).toBe(true)
  })
})

describe('tabela e fixture', () => {
  it('tem as 12 conversas da tabela, com ids únicos', () => {
    expect(ROWS).toHaveLength(12)
    expect(new Set(ROWS.map((r) => r.id)).size).toBe(12)
  })
  it('o prompt traz a agenda fictícia', () => {
    const { dynamic } = buildEvalPrompt(true)
    expect(dynamic).toContain('Data atual: 2027-01-07')
    expect(dynamic).toMatch(/08:00/)
    expect(dynamic).toMatch(/17:00/)
  })
})

describe('trapWouldFire / sumInputTokens', () => {
  it('dispara só quando afirma marcação sem o marcador', () => {
    expect(trapWouldFire('Pronto, sua consulta está agendada para sexta às 8h.')).toBe(true)
    expect(trapWouldFire('Sua consulta está agendada!\nAGENDAMENTO_CONFIRMADO: 2027-01-08 08:00')).toBe(false)
    expect(trapWouldFire('Qual o seu nome completo?')).toBe(false)
  })
  it('soma tokens', () => expect(sumInputTokens([10, 5, 1])).toBe(16))
})
