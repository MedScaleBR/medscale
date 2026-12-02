import { describe, it, expect } from 'vitest'
import { DELETED_AUDIO_PATH, transcriptionAudioPaths } from '@/lib/transcriptions/audio-parts'

describe('transcriptionAudioPaths', () => {
  it('usa audio_parts quando a gravação veio em partes', () => {
    expect(
      transcriptionAudioPaths({ audio_path: 'w1/a/1.webm', audio_parts: ['w1/a/1.webm', 'w1/a/2.webm'] })
    ).toEqual(['w1/a/1.webm', 'w1/a/2.webm'])
  })

  it('cai em audio_path nas linhas antigas, sem partes', () => {
    expect(transcriptionAudioPaths({ audio_path: 'w1/a/1.webm', audio_parts: null })).toEqual(['w1/a/1.webm'])
    expect(transcriptionAudioPaths({ audio_path: 'w1/a/1.webm' })).toEqual(['w1/a/1.webm'])
    expect(transcriptionAudioPaths({ audio_path: 'w1/a/1.webm', audio_parts: [] })).toEqual(['w1/a/1.webm'])
  })

  it('devolve vazio depois que a retenção apagou o áudio', () => {
    expect(transcriptionAudioPaths({ audio_path: DELETED_AUDIO_PATH, audio_parts: null })).toEqual([])
    expect(transcriptionAudioPaths({ audio_path: null })).toEqual([])
  })
})
