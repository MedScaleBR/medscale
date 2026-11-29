import { describe, it, expect, beforeEach, vi } from 'vitest'

const g = vi.hoisted(() => ({ calls: [] as Array<{ path: string; opts: Record<string, unknown> }>, existing: [] as string[] }))

vi.mock('@/lib/meta/graph', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/meta/graph')>()
  return {
    ...actual,
    graphFetch: async (path: string, opts: Record<string, unknown> = {}) => {
      g.calls.push({ path, opts })
      if (!opts.method) return { data: g.existing.map((n) => ({ name: n, language: 'pt_BR' })) }
      return { id: 'tpl' }
    },
  }
})

import { ensureWhatsAppTemplates } from '@/lib/meta/whatsapp-templates'
import { SALES_TEMPLATES, toPanelTemplate, renderTemplate } from '@/lib/sales/templates'

beforeEach(() => {
  g.calls = []
  g.existing = []
})

describe('templates iniciais', () => {
  it('são três, com exemplo para cada variável do corpo', () => {
    expect(SALES_TEMPLATES.map((t) => t.name)).toEqual([
      'medscale_primeiro_contato',
      'medscale_retomar_conversa',
      'medscale_confirmar_demo',
    ])
    for (const t of SALES_TEMPLATES) {
      const vars = new Set(t.body.match(/\{\{\d+\}\}/g))
      expect(t.example).toHaveLength(vars.size)
    }
  })

  it('ensureWhatsAppTemplates cria só os que faltam da lista recebida', async () => {
    g.existing = ['medscale_retomar_conversa']
    const result = await ensureWhatsAppTemplates('waba', 'tok', SALES_TEMPLATES)
    expect(result.existing).toEqual(['medscale_retomar_conversa'])
    expect(result.created).toEqual(['medscale_primeiro_contato', 'medscale_confirmar_demo'])
    const posted = g.calls.filter((c) => c.opts.method === 'POST').map((c) => (c.opts.body as { category: string }).category)
    expect(posted).toEqual(['MARKETING', 'UTILITY'])
  })
})

describe('templates no painel', () => {
  const body = { type: 'BODY', text: 'Olá, {{1}}! Demo em {{2}} às {{3}}.' }

  it('conta variáveis e marca como suportado', () => {
    const t = toPanelTemplate({ name: 'x', language: 'pt_BR', status: 'APPROVED', category: 'UTILITY', components: [body] })
    expect(t).toMatchObject({ variableCount: 3, supported: true, reason: null, body: body.text })
  })

  it('não suporta cabeçalho de mídia', () => {
    const t = toPanelTemplate({
      name: 'x', language: 'pt_BR', status: 'APPROVED', category: 'MARKETING',
      components: [{ type: 'HEADER', format: 'IMAGE' }, body],
    })
    expect(t.supported).toBe(false)
  })

  it('não suporta botão de URL com variável nem variável nomeada', () => {
    const withUrl = toPanelTemplate({
      name: 'x', language: 'pt_BR', status: 'APPROVED', category: 'MARKETING',
      components: [body, { type: 'BUTTONS', buttons: [{ type: 'URL', url: 'https://x.com/{{1}}' }] }],
    })
    expect(withUrl.supported).toBe(false)
    const named = toPanelTemplate({
      name: 'x', language: 'pt_BR', status: 'APPROVED', category: 'MARKETING',
      components: [{ type: 'BODY', text: 'Oi {{nome}}' }],
    })
    expect(named.supported).toBe(false)
  })

  it('aceita cabeçalho de texto fixo e botão de resposta rápida', () => {
    const t = toPanelTemplate({
      name: 'x', language: 'pt_BR', status: 'APPROVED', category: 'MARKETING',
      components: [{ type: 'HEADER', format: 'TEXT', text: 'MedScale' }, body, { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Quero' }] }],
    })
    expect(t.supported).toBe(true)
  })

  it('renderiza as variáveis', () => {
    expect(renderTemplate('Olá, {{1}}! {{2}} e {{1}}', ['Ana', 'B'])).toBe('Olá, Ana! B e Ana')
  })
})

describe('regex de variáveis sem estado', () => {
  it('uma chamada com variável no cabeçalho não afeta a contagem da seguinte', () => {
    const unsupported = toPanelTemplate({
      name: 'x', language: 'pt_BR', status: 'APPROVED', category: 'MARKETING',
      components: [{ type: 'HEADER', format: 'TEXT', text: 'Oi {{1}}' }, { type: 'BODY', text: 'Olá {{1}}' }],
    })
    expect(unsupported.supported).toBe(false)
    const next = toPanelTemplate({
      name: 'y', language: 'pt_BR', status: 'APPROVED', category: 'UTILITY',
      components: [{ type: 'BODY', text: 'Olá {{1}} {{2}}' }],
    })
    expect(next.variableCount).toBe(2)
    expect(next.supported).toBe(true)
  })
})

describe('regex de variáveis sem estado: contagem após cabeçalho', () => {
  it('o cabeçalho com variável não pode fazer a próxima contagem perder a primeira variável', () => {
    toPanelTemplate({
      name: 'x', language: 'pt_BR', status: 'APPROVED', category: 'MARKETING',
      components: [{ type: 'HEADER', format: 'TEXT', text: 'Oi {{1}}' }, { type: 'BODY', text: 'Olá {{1}}' }],
    })
    const single = toPanelTemplate({
      name: 'y', language: 'pt_BR', status: 'APPROVED', category: 'UTILITY',
      components: [{ type: 'BODY', text: 'Oi {{1}}' }],
    })
    expect(single.variableCount).toBe(1)
  })
})
