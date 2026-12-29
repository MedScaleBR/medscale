import { describe, expect, it } from 'vitest'
import { buildSystemPromptParts } from '@/lib/bot/prompt-builder'
import { parseMarkers } from '@/lib/bot/parse-markers'
import { parseModality } from '@/lib/appointment-modality'
import { describeEffect } from '@/lib/bot/simulator-format'
import { DEFAULT_BOT_CONFIG, UNIT } from '../helpers/agent-harness'
import type { IntakeField } from '@/types/database'

const fields: IntakeField[] = ['full_name', 'birth_date', 'sex', 'insurance']
const base = { ...UNIT, prodoctorEnabled: true, botSettings: { schedulingMode: 'internal' as const, intakeFields: fields, botInstructions: null } }
type Unit = Parameters<typeof buildSystemPromptParts>[0]['units'][number]

const build = (units: Unit[]) => buildSystemPromptParts({
  accountName: 'Clínica', config: DEFAULT_BOT_CONFIG, units, freeSlotsByUnit: {}, procedureCatalogByUnit: {},
  insurancePlans: [], isFirstMessage: false, upcomingAppointments: [], now: new Date('2026-12-08T12:00:00-03:00'),
})

describe('prompt: presencial ou teleconsulta', () => {
  it('opção desligada não muda uma vírgula do prompt', () => {
    expect(build([{ ...base, teleconsultaEnabled: false }])).toEqual(build([base]))
    expect(build([base]).stable).not.toMatch(/teleconsulta|MODALIDADE/i)
  })

  it('opção ligada: pergunta uma vez, e-mail só na teleconsulta, sem endereço', () => {
    const { stable, dynamic } = build([{ ...base, teleconsultaEnabled: true }])
    expect(stable).toContain('MODALIDADE: TELECONSULTA')
    expect(stable).toContain('uma única vez')
    expect(stable).toContain('Só na teleconsulta, peça também o e-mail')
    expect(stable).toContain('nunca envie o endereço')
    expect(stable).toContain('EMAIL: <e-mail>')
    expect(dynamic).not.toContain('MODALIDADE')
  })

  it('a modalidade só é perguntada depois que o paciente aceita o horário', () => {
    const { stable } = build([{ ...base, teleconsultaEnabled: true }])
    expect(stable).toContain('## Como oferecer horários')
    expect(stable).toContain('Depois que o paciente aceitar um horário, pergunte uma única vez se a consulta vai ser presencial ou por teleconsulta')
    expect(stable).not.toContain('Quando o paciente quiser agendar, pergunte')
  })

  it('com várias unidades, cita só a que atende teleconsulta', () => {
    const { stable } = build([
      { ...base, name: 'Moema', teleconsultaEnabled: true },
      { ...base, id: 'w2', name: 'Santos' },
    ])
    const section = stable.split('## Presencial ou teleconsulta')[1].split('\n## ')[0]
    expect(section).toContain('Moema')
    expect(section).not.toContain('Santos')
  })

  it('sem ProDoctor valendo na unidade, a opção não aparece', () => {
    expect(build([{ ...base, prodoctorEnabled: false, teleconsultaEnabled: true }]).stable).not.toContain('MODALIDADE')
  })
})

describe('marcador MODALIDADE', () => {
  it('é lido e nunca chega ao paciente', () => {
    const m = parseMarkers('Certo!\nMODALIDADE: teleconsulta')
    expect(m.modality).toBe('teleconsulta')
    expect(m.messageForPatient).toBe('Certo!')
    expect(parseMarkers('Certo!').modality).toBeNull()
  })

  it('valor desconhecido não vira modalidade', () => {
    expect(parseModality('TELECONSULTA')).toBe('teleconsulta')
    expect(parseModality('Presencial.')).toBe('presencial')
    expect(parseModality('PRESENCIAL|TELECONSULTA')).toBeNull()
    expect(parseModality(null)).toBeNull()
  })
})

describe('simulador', () => {
  const book = { kind: 'book' as const, workspace_id: 'w1', unit_name: 'Moema', start: '2026-12-16T12:00:00Z', duration_min: 30, procedure: null, insurer: null, reason: null }
  it('mostra a modalidade só quando há', () => {
    expect(describeEffect({ ...book, modality: 'teleconsulta' })).toContain('teleconsulta')
    expect(describeEffect(book)).not.toMatch(/teleconsulta|presencial/)
    expect(describeEffect({ kind: 'blocked', reason: 'modality_required' })).toContain('presencial ou teleconsulta')
  })
})
