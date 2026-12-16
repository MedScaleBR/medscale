import { describe, it, expect } from 'vitest'
import { hasTranscriptLoop, hasLowSpeechDensity } from '@/lib/transcriptions/transcript-quality'

const BLOCO =
  'Então o senhor toma o remédio de manhã em jejum, espera meia hora e só depois toma o café. ' +
  'Se sentir tontura, senta e mede a pressão. Combinado?'

describe('hasTranscriptLoop', () => {
  it('pega o mesmo bloco de frases repetido 3 vezes (caso real de 17/11)', () => {
    expect(hasTranscriptLoop(`Bom dia. ${BLOCO} ${BLOCO} ${BLOCO} Até logo.`)).toBe(true)
  })

  it('pega o bloco repetido mesmo com outra fala no meio e pontuação ou caixa diferentes', () => {
    const variante = BLOCO.toUpperCase().replace(/,/g, '')
    expect(hasTranscriptLoop(`${BLOCO} Tudo bem. ${variante} Certo, doutor. ${BLOCO}`)).toBe(true)
  })

  it('pega uma frase curta repetida sem parar', () => {
    expect(hasTranscriptLoop('Pode respirar fundo. '.repeat(12))).toBe(true)
  })

  it('não acusa o médico que repete a orientação uma vez', () => {
    expect(hasTranscriptLoop(`${BLOCO} Não entendi, doutor. ${BLOCO}`)).toBe(false)
  })

  it('não acusa respostas curtas repetidas em perguntas diferentes', () => {
    const anamnese = ['febre', 'tosse', 'enjoo', 'tontura', 'falta de ar', 'dor no peito']
      .map((s) => `O senhor teve ${s}? Não, doutor.`)
      .join(' ')
    expect(hasTranscriptLoop(anamnese)).toBe(false)
  })

  it('texto vazio ou curto: sem loop', () => {
    expect(hasTranscriptLoop('')).toBe(false)
    expect(hasTranscriptLoop('Bom dia.')).toBe(false)
  })
})

describe('hasLowSpeechDensity', () => {
  const palavras = (n: number) => Array.from({ length: n }, (_, i) => `palavra${i}`).join(' ')

  it('acusa gravação longa com pouca fala (5 min de conversa em 15 min de áudio)', () => {
    expect(hasLowSpeechDensity(palavras(560), 900)).toBe(true)
  })

  it('não acusa consulta em ritmo normal', () => {
    expect(hasLowSpeechDensity(palavras(1500), 900)).toBe(false)
  })

  it('não avalia gravação curta nem duração desconhecida', () => {
    expect(hasLowSpeechDensity(palavras(5), 60)).toBe(false)
    expect(hasLowSpeechDensity(palavras(5), null)).toBe(false)
    expect(hasLowSpeechDensity(palavras(5), 0)).toBe(false)
  })
})
