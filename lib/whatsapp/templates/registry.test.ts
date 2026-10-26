import { describe, it, expect } from 'vitest'
import {
  TEMPLATES,
  requiredTemplates,
  renderTemplate,
  validateTemplate,
  SOLICITACAO_AGENDAMENTO,
  type TemplateDefinition,
} from './registry'

const base: TemplateDefinition = {
  name: 'teste_ok',
  language: 'pt_BR',
  category: 'UTILITY',
  body: 'Olá, {{1}}! Sua consulta é dia {{2}}.',
  bodyExample: ['Maria', '16/10'],
  label: 'Teste',
  requiredWhen: () => true,
}

describe('registro de templates', () => {
  it.each(TEMPLATES.map((t) => [t.name, t] as const))('%s passa nas regras da Meta', (_, t) => {
    expect(validateTemplate(t)).toEqual([])
  })

  it('nomes são únicos', () => {
    const names = TEMPLATES.map((t) => `${t.name}:${t.language}`)
    expect(new Set(names).size).toBe(names.length)
  })

  it('reprova corpo que termina em variável', () => {
    expect(validateTemplate({ ...base, body: 'Olá, {{1}}! Dia {{2}}' })).toContain('corpo não pode terminar com variável')
  })

  it('reprova corpo que começa com variável', () => {
    expect(validateTemplate({ ...base, body: '{{1}}, sua consulta é dia {{2}}.' })).toContain(
      'corpo não pode começar com variável'
    )
  })

  it('reprova exemplo faltando', () => {
    expect(validateTemplate({ ...base, bodyExample: ['Maria'] })).toEqual([
      'bodyExample tem 1 exemplo(s) para 2 variável(is)',
    ])
  })

  it('reprova variável pulada', () => {
    expect(validateTemplate({ ...base, body: 'Olá, {{1}}! Dia {{3}}.' })).toContain(
      'variáveis têm de ser sequenciais a partir de {{1}}'
    )
  })

  it('reprova nome fora do padrão e footer com variável', () => {
    const problems = validateTemplate({ ...base, name: 'Lembrete-1', footer: 'Até {{1}}' })
    expect(problems).toContain('nome só aceita minúsculas, números e _')
    expect(problems).toContain('footer não aceita variável')
  })
})

describe('requiredTemplates', () => {
  it('agenda pede o lembrete; waitlist pede os dois avisos de vaga', () => {
    expect(requiredTemplates({ modules: ['agenda'], hasOutsourcedWorkspace: false }).map((t) => t.name)).toEqual([
      'appointment_reminder_2',
    ])
    expect(requiredTemplates({ modules: ['waitlist'], hasOutsourcedWorkspace: false }).map((t) => t.name)).toEqual([
      'waitlist_slot_available',
      'waitlist_slot_specific',
    ])
  })

  it('unidade terceirizada pede solicitação e confirmação', () => {
    expect(requiredTemplates({ modules: [], hasOutsourcedWorkspace: true }).map((t) => t.name)).toEqual([
      'solicitacao_agendamento',
      'consulta_confirmada',
    ])
  })

  it('only restringe ao que já é necessário', () => {
    const ctx = { modules: ['agenda'], hasOutsourcedWorkspace: true }
    expect(requiredTemplates(ctx, ['solicitacao_agendamento', 'waitlist_slot_available']).map((t) => t.name)).toEqual([
      'solicitacao_agendamento',
    ])
  })
})

describe('renderTemplate', () => {
  it('preenche as variáveis na ordem', () => {
    expect(
      renderTemplate(SOLICITACAO_AGENDAMENTO, ['16/10', '08:00', 'Maria', 'Unimed', '03/05/1980', '71 99999-0000'])
    ).toBe(
      'Olá, tudo bem?\n\nAgenda por favor o dia 16/10 às 08:00:\n\nNome: Maria\nConvênio: Unimed\nData de Nascimento: 03/05/1980\nContato: 71 99999-0000\n\nAguardamos a confirmação. Obrigado!'
    )
  })
})
