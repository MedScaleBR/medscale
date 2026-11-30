import { describe, it, expect } from 'vitest'
import { isInsideServiceWindow, lastPatientMessageAt } from '@/lib/bot/service-window'

const now = new Date('2026-11-30T10:25:00Z')

describe('isInsideServiceWindow', () => {
  it('dentro de 24h da última mensagem do paciente', () => {
    expect(isInsideServiceWindow('2026-11-29T11:00:00Z', now)).toBe(true)
  })

  it('fora de 24h (caso real: paciente escreveu há 58h)', () => {
    expect(isInsideServiceWindow('2026-11-27T23:37:02Z', now)).toBe(false)
  })

  it('paciente nunca escreveu: fora da janela', () => {
    expect(isInsideServiceWindow(null, now)).toBe(false)
  })
})

describe('lastPatientMessageAt', () => {
  it('pega a mensagem mais recente do paciente, ignorando as da clínica', () => {
    expect(
      lastPatientMessageAt([
        { role: 'user', sent_at: '2026-11-27T21:31:37Z' },
        { role: 'user', sent_at: '2026-11-27T23:37:02Z' },
        { role: 'assistant', sent_at: '2026-11-30T10:25:15Z' },
      ]),
    ).toBe('2026-11-27T23:37:02Z')
  })
})
