import { describe, it, expect } from 'vitest'
import { claimsNewBooking } from '@/lib/bot/booking-claim'

const APPT = [{ label: 'quinta-feira, 14 de janeiro de 2027 às 14:00 — status: agendada' }]

describe('claimsNewBooking', () => {
  it.each([
    'Prontinho! Sua consulta está agendada para sexta-feira, 8 de janeiro, às 8h.',
    'Agendado! Te espero sexta às 8h.',
    'Marquei para você na sexta, às 8h.',
    'Seu horário ficou reservado para 08/01 às 8h.',
    'Consulta confirmada para sexta às 8h!',
  ])('acusa: %s', (t) => expect(claimsNewBooking(t, [])).toBe(true))

  it.each([
    'Posso agendar sua consulta para sexta-feira, dia 8 de janeiro, às 8h?',
    'Quer que eu deixe agendado para sexta às 8h?',
    'Sua consulta ainda não está agendada.',
    'Assim que a consulta estiver marcada, você recebe um lembrete.',
    'Para deixar sua consulta agendada, me envia seu nome completo.',
    'Não encontrei consulta agendada no seu nome.',
    'Esse horário já está reservado para outro paciente.',
    'Sua consulta foi cancelada.',
  ])('não acusa: %s', (t) => expect(claimsNewBooking(t, [])).toBe(false))

  it.each([
    'Prontinho, Maria! Sua consulta com o Dr. João ficou agendada para sexta, 8 de janeiro, às 8h.',
    'Consulta agendada para sexta às 8h, não esqueça de levar carteirinha.',
    'Sua consulta está agendada para sexta às 8h, lembre-se de chegar antes.',
    'Consulta marcada para sexta às 8h, quando chegar procure a recepção.',
    'Agendado para sexta às 8h, posso ajudar em mais algo.',
  ])('acusa apesar de abreviação ou cláusula posterior: %s', (t) => expect(claimsNewBooking(t, [])).toBe(true))

  it.each([
    'Está agendado! Sexta às 8h.',
    'Fica agendado então: sexta, 8h.',
    'Deixei agendado para sexta às 8h.',
    'Agendamento feito para sexta às 8h.',
    'Remarquei sua consulta para sexta às 8h.',
    'Sua consulta foi remarcada para sexta às 8h.',
    'Agendado para sexta às 8h, posso ajudar em mais algo.',
  ])('acusa outras formas de confirmação: %s', (t) => expect(claimsNewBooking(t, [])).toBe(true))

  it.each([
    'O agendamento ainda não foi feito.',
    'Não deixei agendado, preciso do seu nome.',
    'Será que fica agendado para sexta às 8h?',
    'Agendado para sexta às 8h, posso ajudar em mais algo?',
    'Fica agendado para sexta, às 8h?',
    'Confirma que fica agendado para sexta, dia 8, às 8h?',
    'Então fica agendado para sexta, às 8h, certo?',
    'Consulta marcada para sexta, às 8h, pode ser?',
    'Posso confirmar? Fica agendado para sexta, às 8h, com a Dra. Ana?',
    'Fica marcado sexta, 8 de janeiro, às 8h? Posso confirmar?',
    'Ficou agendado para você sexta, às 8h, ou prefere outro horário?',
  ])('não acusa: %s', (t) => expect(claimsNewBooking(t, [])).toBe(false))

  it('consulta existente', () => {
    expect(claimsNewBooking('Sua consulta está marcada para 14 de janeiro de 2027, às 14h.', APPT)).toBe(false)
    expect(claimsNewBooking('Sim, sua consulta está confirmada.', APPT)).toBe(false)
    expect(claimsNewBooking('Pronto, sua consulta está agendada para 20 de janeiro às 9h.', APPT)).toBe(true)
  })

  it('consulta existente: aceita 14/01, 14/1 e "dia 14 de janeiro"', () => {
    for (const t of [
      'Sua consulta está marcada para 14/01 às 14h.',
      'Sua consulta está marcada para 14/1 às 14h.',
      'Sua consulta está agendada para o dia 14 de janeiro.',
    ]) expect(claimsNewBooking(t, APPT)).toBe(false)
  })

  it('usa o rótulo real de unidade com vários locais e aguardando confirmação', () => {
    const real = [{ label: 'terça-feira, 5 de janeiro de 2027 às 09:00 — Unidade Centro — AGUARDANDO CONFIRMAÇÃO DA CLÍNICA' }]
    expect(claimsNewBooking('Sua consulta está marcada para 05/01 às 9h.', real)).toBe(false)
    expect(claimsNewBooking('Pronto, consulta agendada para 6 de janeiro às 9h.', real)).toBe(true)
  })
})
