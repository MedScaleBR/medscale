import { describe, it, expect } from 'vitest'
import {
  BASE_KEYWORDS,
  MAX_DOCTOR_KEYWORDS,
  MAX_KEYWORD_LENGTH,
  MAX_KEYWORDS,
  buildTranscriptionKeywords,
  cleanKeyword,
  keywordsFromRecords,
  matchSpecialties,
  parseDoctorKeywords,
} from '@/lib/transcriptions/keywords'

function record(soap: Record<string, Record<string, unknown>>) {
  return { soap: { S: {}, O: {}, A: {}, P: {}, ...soap }, resumo: '', alertas: [] }
}

describe('cleanKeyword', () => {
  it('tira < > e quebras de linha — a OpenAI recusa o pedido inteiro com eles', () => {
    expect(cleanKeyword('  <losartana>\r\n 50  ')).toBe('losartana 50')
  })

  it('descarta vazio, não-texto e termo comprido demais', () => {
    expect(cleanKeyword('   ')).toBeNull()
    expect(cleanKeyword(42)).toBeNull()
    expect(cleanKeyword('a'.repeat(MAX_KEYWORD_LENGTH + 1))).toBeNull()
  })
})

describe('matchSpecialties', () => {
  it('reconhece a especialidade escrita de vários jeitos no perfil', () => {
    expect(matchSpecialties('Cardiologista').map((s) => s.label)).toEqual(['Cardiologia'])
    expect(matchSpecialties('ginecologia e obstetrícia').map((s) => s.label)).toEqual(['Ginecologia e obstetrícia'])
    expect(matchSpecialties('Pediatra').map((s) => s.label)).toEqual(['Pediatria'])
  })

  it('aceita mais de uma especialidade no mesmo campo', () => {
    expect(matchSpecialties('Endocrinologia / Clínica médica').map((s) => s.label)).toEqual(['Endocrinologia'])
    expect(matchSpecialties('Cardio e pneumo').map((s) => s.label)).toEqual(['Cardiologia', 'Pneumologia'])
  })

  it('especialidade vazia ou desconhecida não tem lista própria', () => {
    expect(matchSpecialties(null)).toEqual([])
    expect(matchSpecialties('Medicina do esporte')).toEqual([])
  })
})

describe('keywordsFromRecords', () => {
  it('tira o nome do remédio das linhas de prescrição e de uso contínuo', () => {
    const terms = keywordsFromRecords([
      record({
        S: { medicamentos_em_uso: ['Losartana 50 mg 1x ao dia', 'Rivaroxabana (15 mg) à noite'] },
        P: { prescricao: ['Manter levotiroxina 75 mcg em jejum', 'Pantoprazol, 40 mg'] },
      }),
    ])
    expect(terms).toEqual(['Losartana', 'Rivaroxabana', 'levotiroxina', 'Pantoprazol'])
  })

  it('inclui diagnósticos e exames pedidos', () => {
    const terms = keywordsFromRecords([
      record({
        A: { hipotese_diagnostica: 'Fibrilação atrial; hipotireoidismo', diagnosticos_secundarios: ['Dislipidemia'] },
        O: { exames_solicitados: ['Ecocardiograma transtorácico', 'TSH e T4 livre'] },
      }),
    ])
    expect(terms).toEqual(['Fibrilação atrial', 'hipotireoidismo', 'Dislipidemia', 'Ecocardiograma transtorácico', 'TSH e T4 livre'])
  })

  it('ignora prontuário fora do formato sem quebrar', () => {
    expect(keywordsFromRecords([null, 'texto', { soap: null }, record({ P: { prescricao: 'não é lista' } })])).toEqual([])
    expect(keywordsFromRecords(null as never)).toEqual([])
  })
})

describe('parseDoctorKeywords', () => {
  it('limpa, tira vazios e repetidos (sem diferenciar acento e maiúscula)', () => {
    expect(parseDoctorKeywords(['Ozempic', ' ozempic ', '', 'Tirzepatida', 'tirzepatída'])).toEqual({
      ok: true,
      value: ['Ozempic', 'Tirzepatida'],
    })
  })

  it('aceita lista vazia ou null para apagar tudo', () => {
    expect(parseDoctorKeywords([])).toEqual({ ok: true, value: [] })
    expect(parseDoctorKeywords(null)).toEqual({ ok: true, value: [] })
  })

  it('recusa termo comprido, lista grande demais e formato errado', () => {
    expect(parseDoctorKeywords(['a'.repeat(MAX_KEYWORD_LENGTH + 1)]).ok).toBe(false)
    expect(parseDoctorKeywords(Array.from({ length: MAX_DOCTOR_KEYWORDS + 1 }, (_, i) => `termo ${i}`)).ok).toBe(false)
    expect(parseDoctorKeywords('losartana').ok).toBe(false)
  })
})

describe('buildTranscriptionKeywords', () => {
  it('sem nada do médico nem do paciente usa a lista geral', () => {
    expect(buildTranscriptionKeywords({})).toEqual(BASE_KEYWORDS)
  })

  it('histórico do paciente vem primeiro, depois termos do médico, especialidade e lista geral', () => {
    // A ordem importa: com o histórico antes, a OpenAI acertou "rivaroxabana"
    // que, só com a lista geral, ela trocava por "varfarina" em áudio ruim.
    const terms = buildTranscriptionKeywords({
      patientRecords: [record({ S: { medicamentos_em_uso: ['Rivaroxabana 15 mg'] } })],
      doctorTerms: ['Tirzepatida'],
      specialty: 'Cardiologia',
    })
    expect(terms.slice(0, 2)).toEqual(['Rivaroxabana', 'Tirzepatida'])
    const firstCardio = terms.indexOf(matchSpecialties('Cardiologia')[0].terms[0])
    const firstBase = terms.indexOf(BASE_KEYWORDS[0])
    expect(firstCardio).toBeGreaterThan(1)
    expect(firstBase).toBeGreaterThan(firstCardio)
  })

  it('não repete termo que aparece em mais de uma fonte', () => {
    const terms = buildTranscriptionKeywords({ doctorTerms: ['losartana', 'Losartana'] })
    expect(terms.filter((t) => t.toLowerCase() === 'losartana')).toHaveLength(1)
    expect(terms[0]).toBe('losartana')
  })

  it('termo do médico salvo com caractere proibido não derruba a transcrição', () => {
    expect(buildTranscriptionKeywords({ doctorTerms: ['<abc>'] })[0]).toBe('abc')
  })

  it(`corta em ${MAX_KEYWORDS} termos, mantendo os mais específicos`, () => {
    const doctorTerms = Array.from({ length: MAX_KEYWORDS + 50 }, (_, i) => `termo ${i}`)
    const terms = buildTranscriptionKeywords({ doctorTerms })
    expect(terms).toHaveLength(MAX_KEYWORDS)
    expect(terms[0]).toBe('termo 0')
  })

  it('lista geral e listas de especialidade já respeitam o formato aceito pela OpenAI', () => {
    const all = [...BASE_KEYWORDS, ...matchSpecialties('cardio pneumo pediatria').flatMap((s) => s.terms)]
    for (const term of all) expect(cleanKeyword(term)).toBe(term)
  })
})
