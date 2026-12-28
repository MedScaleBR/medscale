import { describe, expect, it } from 'vitest'
import { addMonths, describeReturn, dueDateProblem, dueMonthLabel, firstName, isSendingTime, patientKey, sendFrom, type ReturnView } from '@/lib/returns/config'
import { renderReturnMessage, returnTemplateParams } from '@/lib/returns/template'

describe('datas do retorno', () => {
  it('soma meses sem pular o fim do mês', () => {
    expect(addMonths('2026-12-28', 3)).toBe('2027-03-28')
    expect(addMonths('2027-01-31', 1)).toBe('2027-02-28')
    expect(addMonths('2026-12-28', 12)).toBe('2027-12-28')
  })
  it('avisa 15 dias antes; 10 no retorno de 1 mês; menos se for ainda mais perto', () => {
    expect(sendFrom('2026-12-28', '2027-03-28')).toBe('2027-03-13')
    expect(sendFrom('2026-12-28', '2027-01-28')).toBe('2027-01-18')
    expect(sendFrom('2026-12-28', '2027-01-05')).toBe('2027-01-01')
  })
  it('recusa data inválida, perto demais ou longe demais', () => {
    expect(dueDateProblem('2026-12-28', '2027-02-30')).toBeTruthy()
    expect(dueDateProblem('2026-12-28', undefined)).toBeTruthy()
    expect(dueDateProblem('2026-12-28', '2027-01-03')).toBeTruthy()
    expect(dueDateProblem('2026-12-28', '2029-12-28')).toBeTruthy()
    expect(dueDateProblem('2026-12-28', '2027-01-04')).toBeNull()
  })
  it.each([
    ['2026-12-28T12:59:00Z', false], // seg 9h59
    ['2026-12-28T13:00:00Z', true], // seg 10h
    ['2026-12-28T18:59:00Z', true], // seg 15h59
    ['2026-12-28T19:00:00Z', false], // seg 16h
    ['2026-12-27T15:00:00Z', false], // domingo
    ['2026-12-26T15:00:00Z', false], // sábado
  ])('horário de envio %s → %s', (at, ok) => expect(isSendingTime(new Date(at))).toBe(ok))
})

describe('paciente e mensagem', () => {
  it('chave absorve nono dígito, acento e caixa, e separa pessoas do mesmo telefone', () => {
    expect(patientKey('(11) 98888-7777', 'José  Lima')).toBe(patientKey('551188887777', 'JOSE LIMA'))
    expect(patientKey('11988887777', 'José')).not.toBe(patientKey('11988887777', 'Ana'))
  })
  it('monta o texto só com clínica, primeiro nome e mês', () => {
    expect(firstName('MARIA DA SILVA')).toBe('Maria')
    expect(dueMonthLabel('2027-04-01')).toBe('abril de 2027')
    expect(renderReturnMessage(returnTemplateParams('Clínica Centro', 'MARIA DA SILVA', '2027-04-01'))).toBe(
      'Olá! Aqui é da equipe de Clínica Centro. O retorno de Maria está previsto para abril de 2027. Quer que a gente veja um horário?'
    )
  })
})

describe('situação na lista', () => {
  const base: ReturnView = {
    id: 'r', patient_name: 'Maria', patient_phone: '55', due_date: '2027-03-28', send_from: '2027-03-13',
    consent: true, status: 'pending', hold_reason: null, sends: [],
  }
  const label = (r: Partial<ReturnView>, today = '2027-03-01') => describeReturn({ ...base, ...r }, today)
  it.each<[string, Partial<ReturnView>, string | undefined, string]>([
    ['futuro', {}, undefined, 'Aviso a partir de 13/03'],
    ['sem aceite', { consent: false }, undefined, 'Sem aceite'],
    ['agenda fechada', { hold_reason: 'agenda_closed' }, undefined, 'agenda abrir'],
    ['enviado', { sends: [{ attempt: 1, status: 'sent', sent_at: null }] }, undefined, '1º aviso'],
    ['incerto', { sends: [{ attempt: 1, status: 'reserved', sent_at: null }] }, undefined, 'Verificar'],
    ['data chegou', {}, '2027-03-28', 'ligar'],
    ['data chegou, já marcado', { hold_reason: 'has_appointment' }, '2027-03-28', 'Já tem consulta'],
    ['opt-out', { status: 'opted_out' }, undefined, 'não receber'],
  ])('%s', (_n, r, today, text) => expect(label(r, today).label).toContain(text))
})
