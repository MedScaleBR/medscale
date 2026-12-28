import { createAdminClient } from '@/lib/supabase/server'
import { isOutsourcedWorkspace } from '@/lib/outsourced/config'
import { getWorkspaceBotSettings, INTAKE_FIELDS, type IntakeField, type WorkspaceBotSettings } from '@/lib/bot/unit-settings'
import type { Database, NumberSource } from '@/types/database'
import type { ScheduleRule, UnitWorkingDays } from '@/lib/bot/working-days'
import { addDaysToDate } from '@/lib/scheduling/recurrence'

// Configuração da Clara — uma por account, vale para todas as unidades.
// Campos que variam por unidade (endereço, horário, estacionamento, contato,
// número de handoff) NÃO estão aqui: ficam em workspaces/availability_rules e são carregados à
// parte (ver getAccountUnits). Procedimentos vêm do catálogo (procedure_catalog)
// e convênios de health_insurers, carregados no agente.
export interface BotConfig {
  specialty: string | null
  acceptsPrivate: boolean
  // Pergunta o convênio antes da unidade (só a MedScale liga). Ausente = false.
  askInsuranceFirst?: boolean
  paymentMethods: string[]
  pricingInfo: string | null
  examPreparation: string | null
  policies: string | null
  toneOfVoice: string | null
  handoffInstructions: string | null
  forbiddenActions: string | null
  faq: { question: string; answer: string }[]
  handoffMessage: string
  welcomeMessage: string
  outOfHoursMessage: string
  isActive: boolean
  // Conexão WhatsApp da account (número único).
  phoneNumberId: string | null
  metaToken: string | null // criptografado (lib/crypto.ts)
  // Quem paga a Meta pela janela de 24h: 'own' = a clínica traz o App dela e
  // paga direto; 'medscale' = número provisionado por nós, e a conversa entra
  // no nosso custo variável (ver lib/costs/record.ts).
  numberSource: NumberSource
}

// Contexto de uma unidade para a Clara — o que ela informa ao paciente e usa
// para agendar. Slots livres e catálogo de procedimentos são carregados à
// parte no agente (dependem de data).
export interface UnitContext extends UnitWorkingDays {
  id: string
  name: string
  address: string | null
  businessHours: string | null // resumo do expediente ativo em availability_rules
  directionsParking: string | null
  contactInfo: string | null
  handoffNumber: string | null
  // Agendamento terceirizado: a clínica parceira confirma o horário (ver lib/outsourced).
  isOutsourced: boolean
  externalClinicPhone: string | null
  // Clara por unidade (lib/bot/unit-settings.ts) — padrões aplicados.
  botSettings: WorkspaceBotSettings
  // Atende particular nesta unidade. null/ausente = coluna ainda não migrada
  // (vale o bot_config.accepts_private da account — ver lib/bot/unit-insurance.ts).
  acceptsPrivate?: boolean | null
  // Agenda oficial no ProDoctor (conexão ligada em prodoctor_connections).
  // Sempre false em unidade terceirizada ou com agenda externa.
  prodoctorEnabled: boolean
  // Atende teleconsulta: a Clara pergunta a modalidade. Só com o ProDoctor
  // valendo na unidade. Ausente = false.
  teleconsultaEnabled?: boolean
}

// Dados que o ProDoctor exige para marcar: entram na coleta da unidade.
const PRODOCTOR_INTAKE_FIELDS: readonly IntakeField[] = ['full_name', 'birth_date', 'sex', 'insurance']

const UNIT_COLUMNS =
  'id, name, address, directions_parking, contact_info, handoff_number, display_order, is_outsourced, external_clinic_phone'
const BOT_SETTINGS_COLUMNS = 'scheduling_mode, intake_fields, bot_instructions'
const COVERAGE_COLUMNS = 'accepts_private'
const BOOKING_WINDOW_COLUMNS = 'booking_open_until'
// Até quantos dias à frente os bloqueios de dia inteiro são carregados.
const BLOCKED_DATES_HORIZON_DAYS = 180

// Cache simples em memória (por processo) — evita query ao banco em cada mensagem.
// Em ambiente serverless cada instância tem seu próprio cache, então o TTL curto
// importa mais do que a invalidação explícita (que só afeta a instância que
// recebeu o PATCH); mesmo assim invalidamos para o caso comum de instância única.
const configCache = new Map<string, { data: BotConfig; expiresAt: number }>()
const CACHE_TTL_MS = 5 * 60 * 1000 // 5 minutos

export async function getBotConfig(accountId: string): Promise<BotConfig | null> {
  const cached = configCache.get(accountId)
  if (cached && cached.expiresAt > Date.now()) return cached.data

  const supabase = createAdminClient()
  const { data, error } = await supabase.from('bot_config').select('*').eq('account_id', accountId).maybeSingle()

  if (error || !data) return null

  const config: BotConfig = {
    specialty: data.specialty,
    acceptsPrivate: data.accepts_private,
    // select '*': sem a migration a coluna não vem e fica false.
    askInsuranceFirst: data.ask_insurance_first ?? false,
    paymentMethods: data.payment_methods ?? [],
    pricingInfo: data.pricing_info,
    examPreparation: data.exam_preparation,
    policies: data.policies,
    toneOfVoice: data.tone_of_voice,
    handoffInstructions: data.handoff_instructions,
    forbiddenActions: data.forbidden_actions,
    faq: data.faq ?? [],
    handoffMessage: data.handoff_message,
    welcomeMessage: data.welcome_message,
    outOfHoursMessage: data.out_of_hours_message,
    isActive: data.is_active,
    phoneNumberId: data.phone_number_id,
    metaToken: data.meta_token,
    numberSource: data.number_source,
  }

  configCache.set(accountId, { data: config, expiresAt: Date.now() + CACHE_TTL_MS })
  return config
}

// Unidades ativas da account, com os campos que a Clara usa por unidade.
export async function getAccountUnits(accountId: string): Promise<UnitContext[]> {
  const supabase = createAdminClient()
  type UnitRow = Pick<
    Database['public']['Tables']['workspaces']['Row'],
    'id' | 'name' | 'address' | 'directions_parking' | 'contact_info' | 'handoff_number' | 'is_outsourced' | 'external_clinic_phone'
  > &
    Partial<
      Pick<Database['public']['Tables']['workspaces']['Row'], 'scheduling_mode' | 'intake_fields' | 'bot_instructions' | 'accepts_private' | 'booking_open_until'>
    >

  const query = async (columns: string) => {
    const res = await supabase
      .from('workspaces')
      .select(columns)
      .eq('account_id', accountId)
      .eq('is_active', true)
      .order('display_order')
    return { data: res.data as unknown as UnitRow[] | null, error: res.error }
  }

  // Colunas por unidade que podem ainda não existir (migration pendente): cai
  // para o conjunto seguinte e segue com o padrão em vez de deixar a Clara sem unidades.
  const attempts = [
    `${UNIT_COLUMNS}, ${BOT_SETTINGS_COLUMNS}, ${COVERAGE_COLUMNS}, ${BOOKING_WINDOW_COLUMNS}`,
    `${UNIT_COLUMNS}, ${BOT_SETTINGS_COLUMNS}, ${COVERAGE_COLUMNS}`,
    `${UNIT_COLUMNS}, ${BOT_SETTINGS_COLUMNS}`,
    UNIT_COLUMNS,
  ]
  let { data, error } = await query(attempts[0])
  for (const columns of attempts.slice(1)) {
    if (!error) break
    console.warn('[bot-config] configuração por unidade indisponível — usando o padrão')
    ;({ data, error } = await query(columns))
  }

  if (!data?.length) return []

  const workspaceIds = data.map((w) => w.id)
  // Unidades com ProDoctor ligado. Consulta à parte: sem a tabela (migration
  // pendente) ou com erro, nenhuma unidade é ProDoctor e as unidades carregam igual.
  const prodoctorQuery = supabase
    .from('prodoctor_connections')
    .select('workspace_id')
    .eq('account_id', accountId)
    .eq('enabled', true)
    .then(
      (r) => (r.error ? [] : ((r.data ?? []) as { workspace_id: string }[])),
      () => []
    )
  // À parte: sem a coluna (migration pendente), ninguém atende teleconsulta e o
  // ProDoctor continua ligado.
  const teleconsultaQuery = supabase
    .from('prodoctor_connections')
    .select('workspace_id, teleconsulta_enabled')
    .eq('account_id', accountId)
    .eq('enabled', true)
    .then(
      (r) => (r.error ? [] : ((r.data ?? []) as { workspace_id: string; teleconsulta_enabled?: boolean }[])),
      () => []
    )
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date())
  type RuleRow = {
    workspace_id: string
    day_of_week: number
    start_time: string
    end_time: string
    interval_weeks?: number | null
    anchor_date?: string | null
  }
  const loadRules = (columns: string) =>
    supabase
      .from('availability_rules')
      .select(columns)
      .in('workspace_id', workspaceIds)
      .eq('is_active', true)
      .order('day_of_week')
      .order('start_time')
  const ruleColumns = 'workspace_id, day_of_week, start_time, end_time'
  const [rulesResult, { data: extras }, { data: blocks }, prodoctorRows, teleconsultaRows] = await Promise.all([
    // Sem as colunas de repetição (migration pendente), toda regra vale toda semana.
    loadRules(`${ruleColumns}, interval_weeks, anchor_date`).then((r) => (r.error ? loadRules(ruleColumns) : r)),
    // Datas avulsas abertas (ex.: um sábado pontual) — contam como dia de atendimento.
    supabase
      .from('availability_exceptions')
      .select('workspace_id, date')
      .in('workspace_id', workspaceIds)
      .eq('type', 'extra')
      .gte('date', today)
      .order('date'),
    // Dias bloqueados inteiros à frente — saem das "próximas datas" e a Clara não marca neles.
    supabase
      .from('availability_exceptions')
      .select('workspace_id, date, type, start_time')
      .in('workspace_id', workspaceIds)
      .eq('type', 'blocked')
      .is('start_time', null)
      .gte('date', today)
      .lte('date', addDaysToDate(today, BLOCKED_DATES_HORIZON_DAYS))
      .order('date'),
    prodoctorQuery,
    teleconsultaQuery,
  ])
  const prodoctorIds = new Set(prodoctorRows.map((r) => r.workspace_id))
  const teleconsultaIds = new Set(teleconsultaRows.filter((r) => r.teleconsulta_enabled === true).map((r) => r.workspace_id))
  const rules = (rulesResult.data ?? []) as unknown as RuleRow[]
  const blockedDates = new Map<string, string[]>()
  for (const block of (blocks ?? []) as { workspace_id: string; date: string; type?: string; start_time?: string | null }[]) {
    if (block.type !== 'blocked' || block.start_time) continue
    const list = blockedDates.get(block.workspace_id) ?? []
    if (!list.includes(block.date)) list.push(block.date)
    blockedDates.set(block.workspace_id, list)
  }
  const scheduleRules = new Map<string, ScheduleRule[]>()
  for (const rule of rules) {
    const list = scheduleRules.get(rule.workspace_id) ?? []
    list.push({
      day_of_week: rule.day_of_week,
      start_time: rule.start_time,
      end_time: rule.end_time,
      interval_weeks: rule.interval_weeks ?? 1,
      anchor_date: rule.anchor_date ?? null,
    })
    scheduleRules.set(rule.workspace_id, list)
  }
  const extraDates = new Map<string, string[]>()
  for (const extra of extras ?? []) {
    const list = extraDates.get(extra.workspace_id) ?? []
    if (!list.includes(extra.date)) list.push(extra.date)
    extraDates.set(extra.workspace_id, list)
  }

  const days = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado']
  const schedules = new Map<string, Map<number, Set<string>>>()
  for (const rule of rules) {
    const schedule = schedules.get(rule.workspace_id) ?? new Map<number, Set<string>>()
    const intervals = schedule.get(rule.day_of_week) ?? new Set<string>()
    intervals.add(`${rule.start_time.slice(0, 5)}–${rule.end_time.slice(0, 5)}`)
    schedule.set(rule.day_of_week, intervals)
    schedules.set(rule.workspace_id, schedule)
  }

  return (data ?? []).map((w) => {
    const isOutsourced = isOutsourcedWorkspace(w)
    const botSettings = getWorkspaceBotSettings(w)
    const prodoctorEnabled =
      prodoctorIds.has(w.id) && !isOutsourced && botSettings.schedulingMode !== 'external'
    if (prodoctorEnabled) {
      // Nome, nascimento, sexo e convênio passam a ser obrigatórios, na ordem canônica.
      const fields = new Set<IntakeField>([...botSettings.intakeFields, ...PRODOCTOR_INTAKE_FIELDS])
      botSettings.intakeFields = INTAKE_FIELDS.filter((f) => fields.has(f))
    }
    return {
      id: w.id,
      name: w.name,
      address: w.address,
      businessHours: schedules.has(w.id)
        ? [...schedules.get(w.id)!]
            .sort(([a], [b]) => a - b)
            .map(([day, intervals]) => `${days[day]}: ${[...intervals].sort().join(', ')}`)
            .join('; ') + ' (America/Sao_Paulo)'
        : null,
      workingDays: [...(schedules.get(w.id)?.keys() ?? [])].sort((a, b) => a - b),
      extraDates: extraDates.get(w.id) ?? [],
      scheduleRules: scheduleRules.get(w.id) ?? [],
      blockedDates: blockedDates.get(w.id) ?? [],
      bookingOpenUntil: w.booking_open_until ?? null,
      directionsParking: w.directions_parking,
      contactInfo: w.contact_info,
      handoffNumber: w.handoff_number,
      isOutsourced,
      externalClinicPhone: w.external_clinic_phone,
      botSettings,
      acceptsPrivate: w.accepts_private ?? null,
      prodoctorEnabled,
      teleconsultaEnabled: prodoctorEnabled && teleconsultaIds.has(w.id),
    }
  })
}

// Invalidar cache quando a account salvar novas configurações
export function invalidateBotConfigCache(accountId: string) {
  configCache.delete(accountId)
}
