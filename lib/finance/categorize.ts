import Anthropic from '@anthropic-ai/sdk'
import type { FinanceEntryType } from './types'
import type { FinanceCategoryTree } from './categories'
import { recordClaudeCost, type CostContext } from '@/lib/costs/record'

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY })

const MODEL = 'claude-sonnet-5-5'

// Opções que o modelo pode escolher, a partir da árvore da conta (só
// não-arquivadas, e só as da direção pedida). Cada linha é "Raiz" ou
// "Raiz > Subcategoria".
export function buildCategorizePrompt(
  type: FinanceEntryType,
  direction: 'in' | 'out',
  tree: FinanceCategoryTree
): string {
  const roots = (type === 'pf' ? tree.pf : tree.pj).filter(
    (c) => !c.isArchived && c.direction === direction
  )
  const lines: string[] = []
  for (const root of roots) {
    lines.push(root.name)
    for (const sub of root.children.filter((s) => !s.isArchived)) {
      lines.push(`${root.name} > ${sub.name}`)
    }
  }
  return lines.join('\n')
}

// Categorização automática via Claude quando o lançamento tem descrição mas o
// caminho de linguagem natural não deduziu categoria. Devolve os NOMES; quem
// resolve para id (e valida) é o agente, via resolveCategoryPair.
export async function categorizeEntry(
  description: string,
  type: FinanceEntryType,
  direction: 'in' | 'out',
  tree: FinanceCategoryTree,
  costCtx: CostContext
): Promise<{ categoryName: string | null; subcategoryName: string | null }> {
  const options = buildCategorizePrompt(type, direction, tree)
  if (!options) return { categoryName: null, subcategoryName: null }

  const message = await anthropic.messages.create({
    model: MODEL,
    // O raciocínio interno do modelo conta dentro de max_tokens; folga para ele
    // não consumir a linha da resposta (o tamanho sai do prompt, não do limite).
    max_tokens: 1024,
    output_config: { effort: 'low' },
    system:
      `Você categoriza lançamentos financeiros. Responda APENAS com uma linha EXATA da lista, ` +
      `sem pontuação extra. Se for uma subcategoria, use o formato "Categoria > Subcategoria".\n` +
      `Opções:\n${options}`,
    messages: [{ role: 'user', content: description }],
  })

  await recordClaudeCost({
    ctx: costCtx,
    provider: 'claude_financeiro',
    model: MODEL,
    usage: message.usage,
    stage: 'categorize',
  })

  // Pode haver um bloco `thinking` antes do texto — não dá para ler content[0].
  const textBlock = message.content.find((b) => b.type === 'text')
  const raw = textBlock?.type === 'text' ? textBlock.text.trim() : ''
  const [cat, sub] = raw.split('>').map((s) => s.trim())
  const valid = new Set(options.split('\n'))
  if (!valid.has(raw)) {
    // modelo saiu do script — tenta só a raiz
    const rootOnly = (type === 'pf' ? tree.pf : tree.pj).find(
      (c) => !c.isArchived && c.direction === direction && c.name.toLowerCase() === (cat ?? '').toLowerCase()
    )
    return { categoryName: rootOnly?.name ?? null, subcategoryName: null }
  }
  return { categoryName: cat ?? null, subcategoryName: sub ?? null }
}
