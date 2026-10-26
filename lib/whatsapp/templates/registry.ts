// Fonte única do texto de cada template do WhatsApp que o app envia fora da
// janela de 24h. Template é por WABA: lib/whatsapp/templates/ensure.ts cria em
// cada WABA conectada os que a account precisa, a partir daqui. Nenhum outro
// lugar do código define corpo de template.
//
// Mudar o corpo de um template já aprovado NÃO atualiza as WABAs: a linha
// passa a `divergent` e alguém decide na mão. Para mudar texto, crie um nome novo.

export type TemplateLanguage = 'pt_BR'

export interface TemplateContext {
  /** accounts.modules */
  modules: string[]
  /** Alguma workspace com is_outsourced e external_clinic_phone preenchido. */
  hasOutsourcedWorkspace: boolean
}

export interface TemplateDefinition {
  /** Minúsculas e underscore; é o nome na Meta. */
  name: string
  language: TemplateLanguage
  category: 'UTILITY'
  /** Com {{1}}, {{2}}… posicionais. */
  body: string
  /** Um exemplo por variável, na ordem; obrigatório se houver variável. */
  bodyExample: string[]
  /** Sem variáveis. */
  footer?: string
  /** Texto do botão de resposta rápida (o payload vai no envio). */
  quickReply?: string
  /** Nome para a equipe da clínica (Configurações, /locais). */
  label: string
  requiredWhen: (ctx: TemplateContext) => boolean
}

const hasModule = (ctx: TemplateContext, slug: string) => ctx.modules.includes(slug)

// {{1}} nome, {{2}} data, {{3}} horário, {{4}} endereço. O botão leva o payload
// confirm_appointment:<id> (ver lib/whatsapp/confirm-appointment.ts).
export const APPOINTMENT_REMINDER: TemplateDefinition = {
  name: 'appointment_reminder_2',
  language: 'pt_BR',
  category: 'UTILITY',
  body:
    'Olá, {{1}}! Passando para lembrar da sua consulta amanhã, dia {{2}}, às {{3}}.\n' +
    '📍 Endereço: {{4}}\n' +
    'Se precisar remarcar ou cancelar, é só responder esta mensagem.',
  bodyExample: ['Maria', '01/10/2026', '14:30', 'Av. Paulista, 1000 - São Paulo/SP'],
  quickReply: 'Confirmar consulta',
  label: 'Lembrete de consulta',
  requiredWhen: (ctx) => hasModule(ctx, 'agenda'),
}

// {{1}} nome, {{2}} unidade, {{3}} horários separados por " | "
export const WAITLIST_SLOT_AVAILABLE: TemplateDefinition = {
  name: 'waitlist_slot_available',
  language: 'pt_BR',
  category: 'UTILITY',
  body:
    'Olá, {{1}}! Abriram horários na {{2}}: {{3}}.\n' +
    'Quer agendar em algum deles? Responda esta mensagem que a gente reserva pra você.',
  bodyExample: ['Maria', 'Clínica Centro', 'quarta-feira, 16/09 às 15:00 | quinta-feira, 17/09 às 10:00'],
  label: 'Aviso de vaga (lista de espera)',
  requiredWhen: (ctx) => hasModule(ctx, 'waitlist'),
}

// {{1}} nome, {{2}} unidade, {{3}} a vaga pedida
export const WAITLIST_SLOT_SPECIFIC: TemplateDefinition = {
  name: 'waitlist_slot_specific',
  language: 'pt_BR',
  category: 'UTILITY',
  body:
    'Olá, {{1}}! Boa notícia: abriu a vaga que você queria na {{2}}: {{3}}.\n' +
    'Quer que a gente reserve pra você? É só responder esta mensagem.',
  bodyExample: ['Maria', 'Clínica Centro', 'quarta-feira, 16/09 às 15:00'],
  label: 'Aviso da vaga pedida (lista de espera)',
  requiredWhen: (ctx) => hasModule(ctx, 'waitlist'),
}

// Para a clínica parceira. {{1}} dia, {{2}} hora, {{3}} nome, {{4}} convênio,
// {{5}} nascimento, {{6}} contato (ver lib/outsourced/templates.ts).
export const SOLICITACAO_AGENDAMENTO: TemplateDefinition = {
  name: 'solicitacao_agendamento',
  language: 'pt_BR',
  category: 'UTILITY',
  body:
    'Olá, tudo bem?\n\n' +
    'Agenda por favor o dia {{1}} às {{2}}:\n\n' +
    'Nome: {{3}}\n' +
    'Convênio: {{4}}\n' +
    'Data de Nascimento: {{5}}\n' +
    'Contato: {{6}}\n\n' +
    'Aguardamos a confirmação. Obrigado!',
  bodyExample: ['16/10', '08:00', 'Maria Aparecida Souza', 'Unimed', '03/05/1980', '71 99999-0000'],
  label: 'Solicitação à clínica parceira',
  requiredWhen: (ctx) => ctx.hasOutsourcedWorkspace,
}

// Para o paciente, só fora da janela de 24h. {{1}} primeiro nome, {{2}} dia,
// {{3}} hora, {{4}} unidade.
export const CONSULTA_CONFIRMADA: TemplateDefinition = {
  name: 'consulta_confirmada',
  language: 'pt_BR',
  category: 'UTILITY',
  body:
    'Olá, {{1}}! Sua consulta está confirmada para {{2}} às {{3}} na {{4}}.\n\n' +
    'Qualquer dúvida é só responder esta mensagem.',
  bodyExample: ['Maria', '16/10', '08:00', 'Unidade Pituba'],
  label: 'Confirmação ao paciente (agendamento terceirizado)',
  requiredWhen: (ctx) => ctx.hasOutsourcedWorkspace,
}

export const TEMPLATES: TemplateDefinition[] = [
  APPOINTMENT_REMINDER,
  WAITLIST_SLOT_AVAILABLE,
  WAITLIST_SLOT_SPECIFIC,
  SOLICITACAO_AGENDAMENTO,
  CONSULTA_CONFIRMADA,
]

export function getTemplate(name: string): TemplateDefinition | undefined {
  return TEMPLATES.find((t) => t.name === name)
}

export function requiredTemplates(ctx: TemplateContext, only?: string[]): TemplateDefinition[] {
  return TEMPLATES.filter((t) => t.requiredWhen(ctx) && (!only || only.includes(t.name)))
}

/** Números das variáveis na ordem em que aparecem: "{{1}} e {{2}}" → [1, 2]. */
export function templateVariables(text: string): number[] {
  return [...text.matchAll(/\{\{\s*(\d+)\s*\}\}/g)].map((m) => Number(m[1]))
}

/** Preenche o corpo com os parâmetros (para gravar no histórico o que foi enviado). */
export function renderTemplate(t: TemplateDefinition, params: string[]): string {
  return t.body.replace(/\{\{\s*(\d+)\s*\}\}/g, (_, n: string) => params[Number(n) - 1] ?? '')
}

/** Regras da Meta que reprovam o template antes de chegar na análise. Lista vazia = ok. */
export function validateTemplate(t: TemplateDefinition): string[] {
  const problems: string[] = []
  if (!/^[a-z0-9_]+$/.test(t.name)) problems.push('nome só aceita minúsculas, números e _')

  const body = t.body.trim()
  if (/^\{\{\s*\d+\s*\}\}/.test(body)) problems.push('corpo não pode começar com variável')
  if (/\{\{\s*\d+\s*\}\}$/.test(body)) problems.push('corpo não pode terminar com variável')

  const unique = [...new Set(templateVariables(t.body))].sort((a, b) => a - b)
  if (unique.some((n, i) => n !== i + 1)) problems.push('variáveis têm de ser sequenciais a partir de {{1}}')
  if (t.bodyExample.length !== unique.length) {
    problems.push(`bodyExample tem ${t.bodyExample.length} exemplo(s) para ${unique.length} variável(is)`)
  }

  if (t.footer?.includes('{{')) problems.push('footer não aceita variável')
  return problems
}
