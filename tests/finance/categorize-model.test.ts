import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { FinanceCategoryTree } from '@/lib/finance/categories'

const g = vi.hoisted(() => ({ create: vi.fn() }))
vi.mock('@anthropic-ai/sdk', () => ({
  default: class {
    messages = { create: (...args: unknown[]) => g.create(...args) }
  },
}))
vi.mock('@/lib/costs/record', () => ({ recordClaudeCost: vi.fn(async () => {}) }))

import { categorizeEntry } from '@/lib/finance/categorize'

const TREE: FinanceCategoryTree = {
  pf: [
    { id: 'fil', name: 'Filhos', direction: 'out', sortOrder: 0, isArchived: false, isEssential: true, children: [
      { id: 'esc', name: 'Escola', direction: 'out', sortOrder: 0, isArchived: false, isEssential: true, children: [] },
    ] },
  ],
  pj: [],
}
const CTX = { accountId: 'acc1', workspaceId: null }

describe('categorizeEntry — claude-sonnet-5-5', () => {
  beforeEach(() => g.create.mockReset())

  it('usa o modelo novo, esforço baixo e folga de tokens para o raciocínio', async () => {
    g.create.mockResolvedValue({ content: [{ type: 'text', text: 'Filhos > Escola' }], usage: {} })
    await categorizeEntry('mensalidade', 'pf', 'out', TREE, CTX)
    const call = g.create.mock.calls[0][0]
    expect(call.model).toBe('claude-sonnet-5-5')
    expect(call.output_config).toEqual({ effort: 'low' })
    expect(call.max_tokens).toBe(1024)
  })

  it('lê o texto mesmo com bloco thinking antes', async () => {
    g.create.mockResolvedValue({
      content: [
        { type: 'thinking', thinking: 'escola', signature: 's' },
        { type: 'text', text: 'Filhos > Escola' },
      ],
      usage: {},
    })
    expect(await categorizeEntry('mensalidade', 'pf', 'out', TREE, CTX)).toEqual({
      categoryName: 'Filhos',
      subcategoryName: 'Escola',
    })
  })

  it('sem bloco de texto devolve categoria nula', async () => {
    g.create.mockResolvedValue({ content: [{ type: 'thinking', thinking: 'x', signature: 's' }], usage: {} })
    expect(await categorizeEntry('x', 'pf', 'out', TREE, CTX)).toEqual({ categoryName: null, subcategoryName: null })
  })
})
