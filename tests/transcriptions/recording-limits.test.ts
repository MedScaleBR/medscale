import { describe, it, expect } from 'vitest'
import {
  MAX_AUDIO_PARTS,
  MAX_RECORDING_SECONDS,
  MAX_SEGMENT_SECONDS,
  WARNING_BEFORE_SECONDS,
  getRecordingLimitState,
  shouldStartNewSegment,
} from '@/lib/transcriptions/recording-limits'
import { pickConsultationModel } from '@/lib/transcriptions/whisper'

const min = (m: number, s = 0) => m * 60 + s

describe('getRecordingLimitState', () => {
  it('90 min de teto e aviso 2 min antes', () => {
    expect(MAX_RECORDING_SECONDS).toBe(90 * 60)
    expect(WARNING_BEFORE_SECONDS).toBe(2 * 60)
  })

  it('início da gravação: sem parar, sem aviso', () => {
    const state = getRecordingLimitState(0)
    expect(state).toEqual({ shouldStop: false, showWarning: false, secondsUntilStop: 5400 })
  })

  it('passa dos antigos 30 min sem parar nem avisar', () => {
    const state = getRecordingLimitState(min(30))
    expect(state.shouldStop).toBe(false)
    expect(state.showWarning).toBe(false)
  })

  it('antes da janela de aviso (87:59): sem aviso', () => {
    const state = getRecordingLimitState(min(87, 59))
    expect(state.shouldStop).toBe(false)
    expect(state.showWarning).toBe(false)
    expect(state.secondsUntilStop).toBe(121)
  })

  it('entrando na janela de aviso (exatamente 88:00): mostra aviso', () => {
    const state = getRecordingLimitState(min(88))
    expect(state.shouldStop).toBe(false)
    expect(state.showWarning).toBe(true)
    expect(state.secondsUntilStop).toBe(120)
  })

  it('dentro da janela de aviso (89:30): mostra aviso com contagem regressiva', () => {
    const state = getRecordingLimitState(min(89, 30))
    expect(state.shouldStop).toBe(false)
    expect(state.showWarning).toBe(true)
    expect(state.secondsUntilStop).toBe(30)
  })

  it('exatamente no teto (90:00): para e não mostra mais aviso', () => {
    const state = getRecordingLimitState(min(90))
    expect(state.shouldStop).toBe(true)
    expect(state.showWarning).toBe(false)
    expect(state.secondsUntilStop).toBe(0)
  })

  it('depois do teto (95:00): continua sinalizando parada', () => {
    const state = getRecordingLimitState(min(95))
    expect(state.shouldStop).toBe(true)
    expect(state.showWarning).toBe(false)
    expect(state.secondsUntilStop).toBe(0)
  })
})

describe('shouldStartNewSegment', () => {
  it('fecha a parte a cada 20 min', () => {
    expect(MAX_SEGMENT_SECONDS).toBe(20 * 60)
    expect(shouldStartNewSegment(min(19, 59), 0)).toBe(false)
    expect(shouldStartNewSegment(min(20), 0)).toBe(true)
    expect(shouldStartNewSegment(min(39, 59), min(20))).toBe(false)
    expect(shouldStartNewSegment(min(40), min(20))).toBe(true)
  })

  it('mede a partir do início da parte atual, mesmo com o tick atrasado', () => {
    expect(shouldStartNewSegment(min(40), min(20, 1))).toBe(false)
    expect(shouldStartNewSegment(min(40, 1), min(20, 1))).toBe(true)
  })

  it('não abre parte nova no teto: ali a gravação inteira para', () => {
    expect(shouldStartNewSegment(min(90), min(80))).toBe(false)
  })

  it('a gravação mais longa cabe no teto de partes da API', () => {
    let start = 0
    let parts = 1
    for (let s = 1; s <= MAX_RECORDING_SECONDS; s++) {
      if (shouldStartNewSegment(s, start)) {
        start = s
        parts++
      }
    }
    expect(parts).toBe(5)
    expect(parts).toBeLessThanOrEqual(MAX_AUDIO_PARTS)
  })

  it('toda parte cabe no modelo rápido de transcrição', () => {
    expect(pickConsultationModel(MAX_SEGMENT_SECONDS)).toBe('gpt-4o-mini-transcribe')
  })
})
