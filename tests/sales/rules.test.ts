import { describe, it, expect } from 'vitest'
import {
  isWindowOpen,
  windowRemainingMs,
  validateOutboundMedia,
  normalizeInboundMime,
  extensionForMime,
  messagePreview,
  normalizeLeadPhone,
  leadPhoneVariants,
  mergeById,
  leadDisplayName,
  matchesLeadSearch,
  isCompleteLeadRow,
} from '@/lib/sales/rules'

const now = new Date('2026-11-28T12:00:00Z')

describe('janela de 24h', () => {
  it('fechada sem mensagem do lead', () => {
    expect(isWindowOpen(null, now)).toBe(false)
  })
  it('aberta até 24h depois da última mensagem do lead', () => {
    expect(isWindowOpen('2026-11-27T12:00:01Z', now)).toBe(true)
    expect(isWindowOpen('2026-11-27T12:00:00Z', now)).toBe(false)
  })
  it('tempo restante nunca é negativo', () => {
    expect(windowRemainingMs('2026-11-28T11:00:00Z', now)).toBe(23 * 3600_000)
    expect(windowRemainingMs('2026-11-20T11:00:00Z', now)).toBe(0)
  })
})

describe('mídia', () => {
  it('aceita formatos da Meta dentro do limite', () => {
    expect(validateOutboundMedia('image/jpeg', 1000)).toEqual({ ok: true, kind: 'image' })
    expect(validateOutboundMedia('audio/mp4;codecs=mp4a.40.2', 1000)).toEqual({ ok: true, kind: 'audio' })
    expect(validateOutboundMedia('application/pdf', 99 * 1024 * 1024)).toEqual({ ok: true, kind: 'document' })
  })
  it('recusa formato que a Meta não aceita', () => {
    expect(validateOutboundMedia('audio/webm', 10)).toMatchObject({ ok: false })
  })
  it('recusa acima do limite', () => {
    expect(validateOutboundMedia('image/png', 5 * 1024 * 1024 + 1)).toMatchObject({ ok: false })
    expect(validateOutboundMedia('video/mp4', 16 * 1024 * 1024 + 1)).toMatchObject({ ok: false })
  })
  it('normaliza mime recebido e aceita figurinha webp', () => {
    expect(normalizeInboundMime('audio/ogg; codecs=opus')).toBe('audio/ogg')
    expect(normalizeInboundMime('image/webp')).toBe('image/webp')
    expect(normalizeInboundMime('application/zip')).toBeNull()
  })
  it('extensão por mime', () => {
    expect(extensionForMime('audio/ogg')).toBe('ogg')
    expect(extensionForMime('application/x-desconhecido')).toBe('bin')
  })
})

describe('prévia', () => {
  it('texto vira o próprio texto, cortado', () => {
    expect(messagePreview('text', 'oi')).toBe('oi')
    expect(messagePreview('text', 'a'.repeat(200))).toHaveLength(120)
  })
  it('mídia vira rótulo, com legenda quando houver', () => {
    expect(messagePreview('audio', null)).toBe('[áudio]')
    expect(messagePreview('image', 'proposta')).toBe('[imagem] proposta')
  })
})

describe('telefone e nome', () => {
  it('normaliza telefone brasileiro com ou sem DDI', () => {
    expect(normalizeLeadPhone('(71) 99999-0000')).toBe('5571999990000')
    expect(normalizeLeadPhone('+55 71 99999-0000')).toBe('5571999990000')
  })
  it('aceita número estrangeiro com + e DDI', () => {
    expect(normalizeLeadPhone('+1 415 555 0123')).toBe('14155550123')
  })
  it('variantes do celular brasileiro com e sem o 9', () => {
    expect(leadPhoneVariants('5571999990000')).toEqual(['5571999990000', '557199990000'])
    expect(leadPhoneVariants('557199990000')).toEqual(['5571999990000', '557199990000'])
    expect(leadPhoneVariants('5571399990000')).toEqual(['5571399990000'])
    expect(leadPhoneVariants('14155550123')).toEqual(['14155550123'])
  })
  it('recusa lixo', () => {
    expect(normalizeLeadPhone('abc')).toBeNull()
    expect(normalizeLeadPhone('123')).toBeNull()
  })
  it('nome de exibição: editado > perfil > telefone', () => {
    expect(leadDisplayName({ display_name: 'Dr. Ana', profile_name: 'Ana', phone: '5571999990000' })).toBe('Dr. Ana')
    expect(leadDisplayName({ display_name: null, profile_name: 'Ana', phone: '5571999990000' })).toBe('Ana')
    expect(leadDisplayName({ display_name: null, profile_name: null, phone: '5571999990000' })).toBe('(71) 99999-0000')
  })
  it('busca por nome ou pelos 8 dígitos finais', () => {
    const lead = { display_name: null, profile_name: 'Ana Souza', phone: '5571999990000' }
    expect(matchesLeadSearch(lead, 'souza')).toBe(true)
    expect(matchesLeadSearch(lead, '9999-0000')).toBe(true)
    expect(matchesLeadSearch(lead, '(71) 9 9999-0000')).toBe(true)
    expect(matchesLeadSearch(lead, 'joão')).toBe(false)
    expect(matchesLeadSearch(lead, '')).toBe(true)
  })
  it('lead sem telefone (evento incompleto do realtime) não quebra nome nem busca', () => {
    const broken = { display_name: null, profile_name: null } as unknown as Parameters<typeof leadDisplayName>[0]
    expect(leadDisplayName(broken)).toBe('')
    expect(matchesLeadSearch(broken, '9999-0000')).toBe(false)
  })
  it('só aceita linha de lead com id e telefone', () => {
    expect(isCompleteLeadRow({ id: 'l1', phone: '5571999990000' })).toBe(true)
    expect(isCompleteLeadRow({})).toBe(false)
    expect(isCompleteLeadRow({ id: 'l1' })).toBe(false)
    expect(isCompleteLeadRow({ phone: '5571999990000' })).toBe(false)
    expect(isCompleteLeadRow(null)).toBe(false)
  })
})

describe('mergeById', () => {
  it('a versão recarregada vence, mantém as que só existem na tela e ordena por created_at', () => {
    const tela = [
      { id: 'a', created_at: '2026-11-28T10:00:00Z', status: 'enviando' },
      { id: 'c', created_at: '2026-11-28T12:00:00Z', status: 'enviada' },
    ]
    const banco = [
      { id: 'a', created_at: '2026-11-28T10:00:00Z', status: 'lida' },
      { id: 'b', created_at: '2026-11-28T11:00:00Z', status: 'recebida' },
    ]
    expect(mergeById(tela, banco)).toEqual([
      { id: 'a', created_at: '2026-11-28T10:00:00Z', status: 'lida' },
      { id: 'b', created_at: '2026-11-28T11:00:00Z', status: 'recebida' },
      { id: 'c', created_at: '2026-11-28T12:00:00Z', status: 'enviada' },
    ])
  })
})
