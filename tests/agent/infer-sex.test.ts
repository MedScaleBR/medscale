import { describe, it, expect, vi, beforeEach } from 'vitest'

const create = vi.hoisted(() => vi.fn())
vi.mock('@anthropic-ai/sdk', () => ({ default: class { messages = { create } } }))
vi.mock('@/lib/costs/record', () => ({ recordClaudeCost: vi.fn(async () => undefined) }))

import { inferSexFromName } from '@/lib/llm/infer-sex'

const CTX = { accountId: 'a1', workspaceId: 'w1' }
const text = (t: string) => ({ content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: t }], usage: {} })

beforeEach(() => {
  create.mockReset()
})

describe('inferSexFromName', () => {
  it('manda só o primeiro nome e aceita a palavra', async () => {
    create.mockResolvedValue(text('Feminino.'))
    expect(await inferSexFromName('  Maria Souza Lima ', CTX)).toBe('feminino')
    expect(create.mock.calls[0][0].messages).toEqual([{ role: 'user', content: 'Maria' }])
  })

  it('resposta fora do padrão ou erro: tenta de novo', async () => {
    create.mockResolvedValueOnce(text('Não sei dizer')).mockResolvedValueOnce(text('masculino'))
    expect(await inferSexFromName('Darci', CTX)).toBe('masculino')
    create.mockReset()
    create.mockRejectedValueOnce(new Error('529')).mockResolvedValueOnce(text('masculino'))
    expect(await inferSexFromName('Pedro', CTX)).toBe('masculino')
  })

  it('duas falhas: null, sem lançar e sem logar o nome', async () => {
    const log = vi.mocked(console.error)
    create.mockImplementation(async () => { throw new Error('fora do ar') })
    expect(await inferSexFromName('Pedro', CTX)).toBeNull()
    expect(create).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(log.mock.calls)).not.toContain('Pedro')
  })
})
