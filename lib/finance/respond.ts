import Anthropic from '@anthropic-ai/sdk'
import type { FinanceEntry, FinanceEntryType, ReserveMovementType } from './types'
import type { InvestmentProjection } from './investments'
import type { RevenuePaymentMethod } from '@/types/database'
import { PAYMENT_METHOD_LABELS } from '@/lib/revenue/cycle'
import type { AppointmentPaymentMatch } from './appointment-payment'
import { recordClaudeCost, type CostContext } from '@/lib/costs/record'

const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY })

const MODEL = 'claude-sonnet-5-5'

const SYSTEM = `Você é um assistente financeiro pessoal para médicos, integrado via WhatsApp.
Tom: direto, amigável, profissional. Sem markdown. Máximo 1 emoji por mensagem.
Use "R$ X.XXX,XX" como formato de valor (padrão brasileiro).

Você separa todo gasto em dois tipos: PF (pessoal do médico) e PJ (da clínica).
Essa separação é o principal valor do produto — médicos costumam misturar as duas
coisas e perdem a noção de quanto de fato sobra para eles. Deixe esse papel claro
sempre que estiver se apresentando ou explicando o que você faz.

Você entende o médico falando do jeito dele: texto livre, com rodeio, e até
vários gastos numa mensagem só. Responda direto, sem reclamar do formato.`

// A instrução de confirmar valor + total só faz sentido ao registrar ou
// consultar; numa saudação ela faria o modelo inventar um "registro".
const SYSTEM_COM_TOTAL = `${SYSTEM}

Sempre confirme o que foi registrado e mostre o total do mês na mesma resposta.`

// O claude-sonnet-5-5 pensa por padrão e o bloco `thinking` vem antes do texto;
// o raciocínio conta dentro de max_tokens, por isso os limites abaixo têm folga.
function firstText(content: Array<{ type: string; text?: string }>): string | null {
  const block = content.find((b) => b.type === 'text')
  return block && typeof block.text === 'string' ? block.text : null
}

export async function buildConfirmationMessage(
  entry: FinanceEntry,
  monthTotal: number,
  costCtx: CostContext
): Promise<string> {
  const typeLabel = entry.type === 'pf' ? 'Pessoal (PF)' : 'Clínica (PJ)'
  const direcaoLabel = entry.direction === 'in' ? 'Receita' : 'Despesa'
  const desc = entry.description ?? 'Sem descrição'
  const cat = entry.category ?? 'Outros'
  const valor = formatBRL(entry.amount)
  const total = formatBRL(monthTotal)
  const mes = new Date().toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' })

  const prompt = `Confirme este registro de forma curta:
Tipo: ${typeLabel}
Direção: ${direcaoLabel}
Descrição: ${desc}
Categoria: ${cat}
Valor: ${valor}
Total de ${direcaoLabel.toLowerCase()} em ${typeLabel} em ${mes}: ${total}`

  const msg = await anthropic.messages.create({
    model: MODEL,
    max_tokens: 1024,
    output_config: { effort: 'low' },
    system: SYSTEM_COM_TOTAL,
    messages: [{ role: 'user', content: prompt }],
  })

  // O lançamento já existe aqui, então dá para amarrar o custo à unidade dele —
  // é a atribuição mais precisa que o agente financeiro consegue.
  await recordClaudeCost({
    ctx: { accountId: costCtx.accountId, workspaceId: entry.workspace_id ?? costCtx.workspaceId ?? null },
    provider: 'claude_financeiro',
    model: MODEL,
    usage: msg.usage,
    stage: 'respond',
  })

  const text = firstText(msg.content)
  return text !== null ? toWhatsApp(text) : `✅ ${desc} ${valor} registrado.`
}

export interface QueryFilters {
  type: FinanceEntryType | null
  // Entrada (receita) ou saída (despesa) — sem menção clara na mensagem,
  // o agente resolve 'out' (comportamento histórico de "quanto gastei").
  direction: 'in' | 'out'
  // Nome da categoria resolvida, usado só no texto da resposta
  // (describeScope / groupByCategory).
  category: string | null
  // Filtro real contra finance_entries.category_id / subcategory_id.
  categoryId: string | null
  subcategoryId: string | null
  month: string | null
  // Unidade pela qual filtrar; null = consolidado (todas).
  workspaceId: string | null
  // Nome da unidade filtrada, para o texto da resposta.
  unitLabel: string | null
}

// Resposta de consulta. Cobre desde "/resumo pf" (sem filtros) até
// "me liste meus gastos em assinatura nesse mês" (categoria + período).
// `unitNames` mapeia workspace_id -> nome, para a quebra por unidade no
// modo consolidado.
export async function buildQueryMessage(
  entries: FinanceEntry[],
  filters: QueryFilters,
  costCtx: CostContext,
  unitNames: Record<string, string> = {}
): Promise<string> {
  const escopo = describeScope(filters)

  // Sem resultado não há nada para o modelo redigir — resposta determinística
  // economiza uma chamada e evita que ele invente números.
  if (entries.length === 0) {
    return `Não encontrei ${escopo}.`
  }

  const total = entries.reduce((s, e) => s + e.amount, 0)

  // Com filtro de categoria o médico quer ver os lançamentos em si
  // ("me liste"); sem filtro, o agrupamento por categoria é mais útil.
  const detalhe = filters.category ? listEntries(entries) : groupByCategory(entries)

  // Modo consolidado com lançamentos de mais de uma unidade: mostra a quebra.
  const distinctUnits = new Set(entries.map((e) => e.workspace_id ?? '__none__'))
  const porUnidade =
    !filters.workspaceId && distinctUnits.size > 1 ? `\n${groupByUnit(entries, unitNames)}` : ''

  const prompt = `Responda a uma consulta financeira de forma curta, para WhatsApp:
Consulta: ${escopo}
${detalhe}${porUnidade}
Total: ${formatBRL(total)}
Quantidade de lançamentos: ${entries.length}`

  const msg = await anthropic.messages.create({
    model: MODEL,
    max_tokens: 2048,
    output_config: { effort: 'low' },
    system: SYSTEM_COM_TOTAL,
    messages: [{ role: 'user', content: prompt }],
  })

  // Consulta recortada por unidade é custo daquela unidade; consulta
  // consolidada não é de nenhuma, e fica no balde da conta.
  await recordClaudeCost({
    ctx: { accountId: costCtx.accountId, workspaceId: filters.workspaceId ?? costCtx.workspaceId ?? null },
    provider: 'claude_financeiro',
    model: MODEL,
    usage: msg.usage,
    stage: 'respond',
  })

  const text = firstText(msg.content)
  return text !== null ? toWhatsApp(text) : `${escopo}: ${formatBRL(total)}`
}

export function buildUndoMessage(entry: FinanceEntry): string {
  const desc = entry.description ?? 'lançamento sem descrição'
  return `Pronto, apaguei: ${desc} — ${formatBRL(entry.amount)} (${entry.type === 'pf' ? 'PF' : 'PJ'}).`
}

export function buildNothingToUndoMessage(): string {
  return `Não há nenhum lançamento recente para apagar.`
}

export async function buildSmalltalkMessage(raw: string, costCtx: CostContext): Promise<string> {
  const msg = await anthropic.messages.create({
    model: MODEL,
    max_tokens: 1024,
    output_config: { effort: 'low' },
    system: `${SYSTEM}

Responda à saudação de forma breve e calorosa. A separação PF/PJ é o que o médico
mais precisa entender de cara, então deixe explícito que você registra os gastos
pessoais dele separados dos gastos da clínica, com um exemplo curto de cada um
(ex: "gastei 35 na Netflix" e "paguei 3500 de aluguel do consultório").
Feche mencionando que ele também pode perguntar quanto gastou.
No máximo 5 linhas curtas.`,
    messages: [{ role: 'user', content: raw }],
  })

  await recordClaudeCost({
    ctx: costCtx,
    provider: 'claude_financeiro',
    model: MODEL,
    usage: msg.usage,
    stage: 'respond',
  })

  const text = firstText(msg.content)
  return text !== null
    ? toWhatsApp(text)
    : `Olá! Eu registro seus gastos separando o que é pessoal (PF) do que é da clínica (PJ). É só me dizer, por exemplo, "gastei 35 na Netflix" ou "paguei 3500 de aluguel do consultório". 😊`
}

export function buildHelpMessage(): string {
  return `Olá! Sou seu assistente financeiro. Pode falar comigo normalmente, do seu jeito:

➕ Registrar um gasto:
"gastei 35 na Netflix"
"paguei 3500 de aluguel do consultório"

💰 Registrar uma receita:
"recebi 3000 de aluguel"
"entrou um pix de 500 de dividendos"

📊 Consultar:
"quanto gastei esse mês?"
"quanto recebi esse mês?"
"me liste meus gastos em assinaturas"
"quanto a clínica gastou em março?"
"quanto a unidade Moema gastou esse mês?"

↩️ Errei um lançamento:
"apaga o último"

Se preferir atalhos, também funcionam:
/pf Netflix 35
/pf+ Aluguel recebido 3000
/pj Aluguel 3500
/pj+ 3000
/resumo pf
/resumo pf+
/desfazer

Gastos e receitas são registrados na data de hoje. Dúvidas? Fale com o suporte MedScale.`
}

export function buildUnknownMessage(): string {
  return `Não peguei essa. Me diz o gasto com o valor e onde foi — por exemplo "35 no almoço" ou "2600 de aluguel" — ou pergunte "quanto gastei esse mês".`
}

// Consulta que nomeia uma categoria fora da árvore da conta. Sem isto, a
// consulta rodaria sem filtro e devolveria o total do mês inteiro como se
// tivesse respondido à pergunta.
export function buildCategoryNotFoundMessage(name: string): string {
  return `Não encontrei a categoria "${name}" nas suas finanças. Você pode ver e criar categorias no painel financeiro.`
}

export function buildUnregisteredMessage(): string {
  return `Número não encontrado na MedScale. Certifique-se de que sua conta está ativa e tente novamente.`
}

// ── Ciclo de receita: confirmação de pagamento de consulta ─────────────────

export function buildRevenueCycleInactiveMessage(): string {
  return `O ciclo de receita não está ativo na sua conta. Entre em contato com o suporte MedScale.`
}

// ── Lançamento PJ: qual unidade? ──────────────────────────────────────────

export function buildChooseWorkspaceMessage(
  units: { name: string }[],
  direction: 'in' | 'out',
  entryDescription: string | null,
  amount: number
): string {
  const desc = entryDescription ?? 'lançamento'
  const rotulo = direction === 'in' ? 'Essa receita da clínica' : 'Esse gasto da clínica'
  const list = units.map((u, i) => `${i + 1}. ${u.name}`).join('\n')
  return (
    `${rotulo} (${desc} — ${formatBRL(amount)}) é de qual unidade?\n${list}\n\n` +
    `Responda com o nome ou o número da unidade.`
  )
}

export function buildWorkspaceNotMatchedMessage(units: { name: string }[]): string {
  const list = units.map((u, i) => `${i + 1}. ${u.name}`).join('\n')
  return `Não reconheci essa unidade. Escolha uma:\n${list}`
}

// ── Lançamento incompleto: PF ou PJ? Quanto foi? ──────────────────────────

// Uma resposta negada abre com "não" e cita justamente o balde que NÃO é:
// "não é da clínica" tem "clinica" no texto e casaria com pj. Como a
// alternância não entende negação, o texto que começa em "não" não decide
// nada — devolve null e o agente pergunta de novo.
//
// A vírgula é a exceção: "não, é da clínica" nega uma pergunta anterior e
// então afirma o balde. Aí o resto da frase vale.
const NEGATED_ANSWER_RE = /^nao(?!,)/

// Casa a resposta do owner à pergunta "PF ou PJ?". pj é checado primeiro para
// "minha clínica" não cair em pf pelo "minha".
//
// "particular" fica de fora de propósito: neste domínio "consulta particular"
// é receita da clínica (PJ), então a palavra sozinha apontaria para o balde
// errado. Sem ela, "particular" repergunta em vez de chutar.
export function parseEntryType(text: string): 'pf' | 'pj' | null {
  const t = text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim()
  if (NEGATED_ANSWER_RE.test(t)) return null
  if (/\b(pj|clinica|empresa|cnpj|consultorio|escritorio|juridica)\b/.test(t)) return 'pj'
  if (/\b(pf|pessoal|pessoa fisica|fisica|meu|minha)\b/.test(t)) return 'pf'
  return null
}

// Resposta do owner à pergunta "quanto foi?". Só o número (com "R$"/"reais"
// opcionais) conta — qualquer outra coisa devolve null para o agente perguntar
// de novo, em vez de gravar um valor adivinhado.
//
// Ancorado nas duas pontas: sem o `^`, "foi tipo 40" casaria pelo final e o
// ponto de milhar de "1.200" seria lido como decimal (200). A primeira
// alternativa é o formato pt-BR agrupado (1.200 / 3.450,90); a segunda é o
// número simples, onde um ponto só pode ser decimal (12.50), porque grupo de
// milhar tem sempre 3 dígitos.
const AMOUNT_RE = /^r?\$?(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)(?:reais?)?$/
const GROUPED_RE = /^\d{1,3}(?:\.\d{3})+$/

export function parseAmount(text: string): number | null {
  const m = text.replace(/\s/g, '').toLowerCase().match(AMOUNT_RE)
  if (!m) return null

  // "1.200,50" -> "1200.50"; "1.200" -> "1200"; "12.50" fica como está.
  const raw = m[1]
  const normalized = raw.includes(',')
    ? raw.replace(/\./g, '').replace(',', '.')
    : GROUPED_RE.test(raw)
      ? raw.replace(/\./g, '')
      : raw

  const n = parseFloat(normalized)
  return isFinite(n) && n > 0 ? n : null
}

// A direção é obrigatória porque as duas perguntas do lançamento incompleto
// (tipo e valor) são feitas antes de qualquer coisa olhar para ela: sem isso o
// agente chamaria de "gasto" um "recebi 500 de consulta particular".
export function buildChooseTypeMessage(
  description: string | null,
  amount: number | null,
  direction: 'in' | 'out'
): string {
  const valor = amount != null ? ` (${formatBRL(amount)})` : ''
  const alvo =
    direction === 'in'
      ? description
        ? `A receita de ${description}`
        : 'A receita desse lançamento'
      : `O gasto com ${description ?? 'esse lançamento'}`
  return `${alvo}${valor} é pessoal (PF) ou da clínica (PJ)?`
}

export function buildAskAmountMessage(description: string | null, direction: 'in' | 'out'): string {
  const pergunta =
    direction === 'in'
      ? description
        ? `Quanto você recebeu de ${description}?`
        : 'Quanto você recebeu?'
      : description
        ? `Quanto foi o gasto com ${description}?`
        : 'Quanto foi esse gasto?'
  return `${pergunta} Me manda só o valor, ex: 35.`
}

// Total do mês de um bucket (tipo + direção) depois de gravar um lote.
export type BatchTotal = { type: FinanceEntryType; direction: 'in' | 'out'; total: number }

// Confirmação determinística de vários lançamentos de uma vez. Ao contrário de
// buildConfirmationMessage (1 lançamento, redigida pelo modelo), aqui a lista
// precisa ser fiel item a item — o médico confere o que entrou.
export function buildBatchConfirmationMessage(entries: FinanceEntry[], totals: BatchTotal[]): string {
  const linhas = entries.map((e) => {
    const t = e.type === 'pf' ? 'PF' : 'PJ'
    const d = e.direction === 'in' ? 'receita' : 'despesa'
    return `• ${e.description ?? 'Sem descrição'} — ${formatBRL(e.amount)} (${t}, ${d})`
  })
  const totaisLinhas = totals.map((tt) => {
    const t = tt.type === 'pf' ? 'PF' : 'PJ'
    const d = tt.direction === 'in' ? 'Receitas' : 'Despesas'
    return `${d} ${t} em ${monthLabel(null)}: ${formatBRL(tt.total)}`
  })
  return `Registrei ${entries.length} lançamentos:\n${linhas.join('\n')}\n${totaisLinhas.join('\n')}`
}

function describeMatch(m: AppointmentPaymentMatch): string {
  const parts = [m.patientName]
  if (m.time) parts.push(`às ${m.time}`)
  if (m.procedureName) parts.push(m.procedureName)
  parts.push(formatBRL(m.amount))
  return parts.join(' · ')
}

export function buildPaymentMatchNotFoundMessage(patient: string | null): string {
  const who = patient ? ` de ${patient}` : ''
  return `Não encontrei nenhuma consulta de hoje${who} aguardando pagamento. Confere o nome com a agenda e me chama de novo?`
}

export function buildPaymentMatchAmbiguousMessage(matches: AppointmentPaymentMatch[]): string {
  const list = matches.map((m, i) => `${i + 1}. ${describeMatch(m)}`).join('\n')
  return `Achei mais de uma consulta que pode ser:\n${list}\n\nMe diz o horário ou o nome completo pra eu confirmar a certa.`
}

export function buildPaymentConfirmPromptMessage(
  match: AppointmentPaymentMatch,
  method: RevenuePaymentMethod | null
): string {
  const via = method ? ` (${PAYMENT_METHOD_LABELS[method]})` : ''
  const ask = method
    ? `Confirmo o recebimento${via}?`
    : `Confirmo o recebimento? Se puder, me diz também a forma de pagamento.`
  return `Encontrei: ${describeMatch(match)}.\n${ask} Responda "sim" pra confirmar.`
}

export function buildPaymentConfirmedMessage(
  match: AppointmentPaymentMatch,
  method: RevenuePaymentMethod,
  today: { received: number; realized: number }
): string {
  return (
    `✅ Confirmado. ${match.patientName} · ${match.procedureName ?? 'Consulta'} · ${formatBRL(match.amount)} · ${PAYMENT_METHOD_LABELS[method]}\n` +
    `Receita de hoje: ${formatBRL(today.received)} recebidos de ${formatBRL(today.realized)} realizados.`
  )
}

export function buildPaymentConfirmCancelledMessage(): string {
  return `Ok, não confirmei nada. Se precisar, é só me chamar de novo.`
}

export function buildPaymentMethodNeededMessage(): string {
  return `Qual foi a forma de pagamento? (Pix, cartão de crédito, cartão de débito, dinheiro, transferência ou outro)`
}

export function buildUnsupportedTypeMessage(): string {
  return `Por favor, envie apenas mensagens de texto. Digite /ajuda para ver os comandos.`
}

// ── Patrimônio: reservas, investimentos, projeções e metas ────────────────
// Tudo determinístico, sem chamada ao modelo: são confirmações de número, onde
// uma redação criativa só arriscaria mudar o valor que o médico acabou de
// mandar — e manteria o custo por mensagem subindo à toa.

export function buildReserveMovementMessage(
  reserveName: string,
  type: ReserveMovementType,
  amount: number,
  balance: number
): string {
  const verbo = type === 'deposit' ? 'Guardei' : 'Tirei'
  const preposicao = type === 'deposit' ? 'na' : 'da'
  return `✅ ${verbo} ${formatBRL(amount)} ${preposicao} reserva ${reserveName}.\nSaldo agora: ${formatBRL(balance)}.`
}

// Nome falado que não casa com nenhuma caixinha. Nunca cria por conta própria:
// uma reserva inventada por erro de digitação some do radar do médico e leva o
// dinheiro junto.
export function buildReserveNotFoundMessage(spoken: string, reserves: { name: string }[]): string {
  const existentes = reserves.length
    ? `\nSuas reservas hoje: ${reserves.map((r) => r.name).join(', ')}.`
    : ''
  return `Não achei nenhuma reserva chamada "${spoken}".${existentes}\nQuer que eu crie essa reserva agora? Responda "sim" pra criar.`
}

export function buildReserveAmbiguousMessage(reserves: { name: string }[]): string {
  const list = reserves.map((r, i) => `${i + 1}. ${r.name}`).join('\n')
  return `Tenho mais de uma reserva com esse nome:\n${list}\n\nMe diz qual delas.`
}

export function buildReserveNameNeededMessage(reserves: { name: string }[]): string {
  if (reserves.length === 0) {
    return `Você ainda não tem nenhuma reserva. Me diz o nome da que quer criar — por exemplo "guardei 500 na reserva de emergência".`
  }
  return `Em qual reserva? Você tem: ${reserves.map((r) => r.name).join(', ')}.`
}

export function buildAskReserveAmountMessage(reserveName: string | null, type: ReserveMovementType): string {
  const onde = reserveName ? ` na reserva ${reserveName}` : ''
  return type === 'deposit' ? `Quanto você guardou${onde}?` : `Quanto você tirou${onde}?`
}

export function buildReserveCreateCancelledMessage(): string {
  return `Ok, não criei nada. Se quiser, me diz o nome de uma reserva que você já tem.`
}

export function buildInvestmentRegisteredMessage(
  name: string,
  amount: number,
  projection: InvestmentProjection | null
): string {
  const base = `✅ Registrei: ${name} · ${formatBRL(amount)} investidos.`
  // Sem taxa completa não há projeção — e estimar rendimento sem base seria
  // inventar número, então a mensagem simplesmente não fala de futuro.
  if (!projection) {
    return `${base}\nSe me disser o rendimento (ex: "110% do CDI"), eu passo a projetar quanto isso rende.`
  }
  const futuro = projection.projectedAtMaturity
    ? `\nNo vencimento: ${formatBRL(projection.projectedAtMaturity)}.`
    : ''
  return `${base}\nValor estimado hoje: ${formatBRL(projection.estimatedCurrentValue)} (${projection.annualRatePct.toFixed(1)}% ao ano).${futuro}`
}

export function buildAskInvestmentAmountMessage(name: string | null): string {
  return name ? `Quanto você investiu em ${name}?` : `Quanto você investiu?`
}

export function buildProjectionSavedMessage(
  categoryPath: string,
  amount: number,
  month: string | null,
  realized: number
): string {
  const quando = monthLabel(month)
  const jaGasto =
    realized > 0
      ? `\nJá gastou ${formatBRL(realized)} — ${realized > amount ? `${formatBRL(realized - amount)} acima do planejado` : `faltam ${formatBRL(amount - realized)}`}.`
      : ''
  return `✅ Anotei: você planeja gastar ${formatBRL(amount)} em ${categoryPath} em ${quando}.${jaGasto}`
}

export function buildAskProjectionAmountMessage(categoryPath: string | null): string {
  const onde = categoryPath ? ` em ${categoryPath}` : ''
  return `Quanto você planeja gastar${onde} no mês?`
}

/** Uma meta com o status já calculado, do jeito que a resposta precisa. */
export interface GoalLine {
  name: string
  currentSaved: number
  requiredTotal: number
  remaining: number
  monthlyRequired: number | null
  progressPct: number
}

export function buildGoalStatusMessage(goals: GoalLine[]): string {
  if (goals.length === 1) {
    const g = goals[0]
    if (g.remaining <= 0) {
      return `🎉 Sua meta "${g.name}" está batida: ${formatBRL(g.currentSaved)} de ${formatBRL(g.requiredTotal)}.`
    }
    const porMes = g.monthlyRequired
      ? `\nPra chegar no prazo: ${formatBRL(g.monthlyRequired)} por mês.`
      : ''
    return (
      `Meta "${g.name}": faltam ${formatBRL(g.remaining)}.\n` +
      `Você tem ${formatBRL(g.currentSaved)} de ${formatBRL(g.requiredTotal)} (${Math.round(g.progressPct)}%).${porMes}`
    )
  }
  const lines = goals
    .map((g) =>
      g.remaining <= 0
        ? `• ${g.name}: batida ✅`
        : `• ${g.name}: faltam ${formatBRL(g.remaining)} (${Math.round(g.progressPct)}%)`
    )
    .join('\n')
  return `Suas metas:\n${lines}`
}

export function buildGoalNotFoundMessage(spoken: string | null, goals: { name: string }[]): string {
  if (goals.length === 0) {
    return `Você ainda não tem metas cadastradas. Dá pra criar no painel financeiro, em Metas.`
  }
  const quais = `Você tem: ${goals.map((g) => g.name).join(', ')}.`
  return spoken ? `Não achei nenhuma meta chamada "${spoken}". ${quais}` : quais
}

// "gastos pessoais (PF) em Assinaturas em agosto de 2026" (ou "receitas..."
// quando direction:'in') — usado tanto no prompt do modelo quanto na
// resposta de "nenhum resultado".
function describeScope(filters: QueryFilters): string {
  const base = filters.direction === 'in' ? 'receitas' : 'gastos'
  const tipo =
    filters.type === 'pf' ? `${base} pessoais (PF)` : filters.type === 'pj' ? `${base} da clínica (PJ)` : base
  const categoria = filters.category ? ` em ${filters.category}` : ''
  const unidade = filters.unitLabel ? ` da ${filters.unitLabel}` : ''
  return `${tipo}${categoria}${unidade} em ${monthLabel(filters.month)}`
}

function monthLabel(month: string | null): string {
  const date = month ? new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1, 1) : new Date()
  return date.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' })
}

function groupByUnit(entries: FinanceEntry[], unitNames: Record<string, string>): string {
  const byUnit: Record<string, number> = {}
  for (const e of entries) {
    const key = e.workspace_id ? (unitNames[e.workspace_id] ?? 'Unidade') : 'Consolidado (sem unidade)'
    byUnit[key] = (byUnit[key] ?? 0) + e.amount
  }
  const lines = Object.entries(byUnit)
    .sort((a, b) => b[1] - a[1])
    .map(([name, val]) => `${name}: ${formatBRL(val)}`)
    .join('\n')
  return `Por unidade:\n${lines}`
}

function groupByCategory(entries: FinanceEntry[]): string {
  const byCategory: Record<string, number> = {}
  for (const e of entries) {
    const cat = e.category ?? 'Outros'
    byCategory[cat] = (byCategory[cat] ?? 0) + e.amount
  }

  const lines = Object.entries(byCategory)
    .sort((a, b) => b[1] - a[1])
    .map(([cat, val]) => `${cat}: ${formatBRL(val)}`)
    .join('\n')

  return `Por categoria:\n${lines}`
}

function listEntries(entries: FinanceEntry[]): string {
  const lines = entries
    .map((e) => {
      const dia = new Date(e.entry_date + 'T00:00:00').toLocaleDateString('pt-BR', {
        day: '2-digit',
        month: '2-digit',
      })
      return `${dia} ${e.description ?? 'sem descrição'}: ${formatBRL(e.amount)}`
    })
    .join('\n')

  return `Lançamentos:\n${lines}`
}

// O system prompt pede "sem markdown", mas o modelo às vezes devolve
// **negrito** assim mesmo. O WhatsApp usa *asterisco simples* — o formato do
// markdown não é renderizado e o médico veria os asteriscos crus no meio da
// frase. Converte em vez de remover, preservando a ênfase pretendida.
function toWhatsApp(text: string): string {
  // [\s\S] em vez da flag /s: o target do tsconfig é anterior a es2018,
  // onde dotAll não existe (TS1501).
  return text
    .replace(/\*\*\*([\s\S]+?)\*\*\*/g, '*_$1_*')
    .replace(/\*\*([\s\S]+?)\*\*/g, '*$1*')
    .replace(/__([\s\S]+?)__/g, '_$1_')
    .trim()
}

function formatBRL(value: number): string {
  return value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
}
