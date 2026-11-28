import type { WhatsAppTemplateSpec } from '@/lib/meta/whatsapp-templates'

// Templates do número comercial. Os três abaixo são criados na conexão; o
// painel também lista qualquer outro aprovado no WABA.

export const SALES_TEMPLATES: WhatsAppTemplateSpec[] = [
  {
    // {{1}} nome do lead, {{2}} nome do sócio
    name: 'medscale_primeiro_contato',
    language: 'pt_BR',
    category: 'MARKETING',
    body:
      'Olá, {{1}}! Aqui é o {{2}}, da MedScale. Ajudamos clínicas a automatizar o atendimento no WhatsApp ' +
      'e a organizar agenda e financeiro. Posso te mostrar em 15 minutos como funciona?',
    example: ['Dra. Ana', 'Eduardo'],
  },
  {
    // {{1}} nome do lead
    name: 'medscale_retomar_conversa',
    language: 'pt_BR',
    category: 'MARKETING',
    body: 'Oi, {{1}}! Passando para retomar nossa conversa sobre a MedScale. Ficou alguma dúvida que eu possa responder?',
    example: ['Dra. Ana'],
  },
  {
    // {{1}} nome do lead, {{2}} data, {{3}} horário
    name: 'medscale_confirmar_demo',
    language: 'pt_BR',
    category: 'UTILITY',
    body:
      'Olá, {{1}}! Confirmando nossa demonstração da MedScale em {{2}} às {{3}}. ' +
      'Se surgir algum imprevisto, é só responder esta mensagem.',
    example: ['Dra. Ana', '02/12/2026', '15:00'],
  },
]

export interface MetaTemplateComponent {
  type: string
  format?: string
  text?: string
  buttons?: { type: string; text?: string; url?: string }[]
}

export interface MetaTemplate {
  name: string
  language: string
  status: string
  category: string
  components: MetaTemplateComponent[]
}

export interface PanelTemplate {
  name: string
  language: string
  category: string
  body: string
  variableCount: number
  supported: boolean
  reason: string | null
}

// Regex nova a cada uso: uma regex global compartilhada guarda lastIndex entre chamadas.
const varRegex = () => /\{\{\s*([^}]+?)\s*\}\}/g

function unsupportedReason(t: MetaTemplate, body: string): string | null {
  for (const c of t.components) {
    const type = c.type.toUpperCase()
    if (type === 'HEADER') {
      if ((c.format ?? 'TEXT').toUpperCase() !== 'TEXT') return 'cabeçalho com mídia'
      if (c.text && /\{\{/.test(c.text)) return 'cabeçalho com variável'
    }
    if (type === 'BUTTONS' && c.buttons?.some((b) => b.url?.includes('{{'))) return 'botão com variável'
  }
  for (const m of body.matchAll(varRegex())) {
    if (!/^\d+$/.test(m[1])) return 'variável nomeada'
  }
  return null
}

/** Converte o template da Meta no formato que o painel usa. */
export function toPanelTemplate(t: MetaTemplate): PanelTemplate {
  const body = t.components.find((c) => c.type.toUpperCase() === 'BODY')?.text ?? ''
  const numbers = [...body.matchAll(varRegex())].map((m) => Number(m[1])).filter((n) => Number.isInteger(n))
  const reason = unsupportedReason(t, body)
  return {
    name: t.name,
    language: t.language,
    category: t.category,
    body,
    variableCount: numbers.length ? Math.max(...numbers) : 0,
    supported: reason === null,
    reason,
  }
}

export function renderTemplate(body: string, variables: string[]): string {
  return body.replace(/\{\{\s*(\d+)\s*\}\}/g, (_, n: string) => variables[Number(n) - 1] ?? `{{${n}}}`)
}
