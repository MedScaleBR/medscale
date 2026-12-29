import { format } from 'date-fns'
import { TZDate } from '@date-fns/tz'
import type { SupabaseClient } from '@supabase/supabase-js'
import { getAccountUnits, type BotConfig, type UnitContext } from '@/lib/bot/config'
import { getBotAvailability, type BotAvailability } from '@/lib/google/availability'
import type { SlotsByDay } from '@/lib/scheduling/slot-offer'
import { detectInjectionAttempt, type InjectionSignal } from '@/lib/bot/security'
import type { IntakeField } from '@/lib/bot/unit-settings'
import { loadProdoctorConnection, recordProdoctorResult } from '@/lib/prodoctor/connection'
import { getProdoctorFreeSlotsByDay } from '@/lib/prodoctor/slots'
import { buildCoverageByUnit, mergeCoverages, type UnitCoverage } from '@/lib/bot/unit-insurance'
import { loadModalities } from '@/lib/appointment-modality'
import type { Database, PatientSex } from '@/types/database'
import { PENDING_EXTERNAL_STATUS } from '@/types/database'

// Etapa 1 do agente: montar o contexto de uma mensagem. Este arquivo LÊ os
// dados da conversa. A produção (lib/llm/agent.ts) cria paciente e conversa
// antes e passa o que leu; o simulador da Clara (/admin) passa paciente,
// conversa e histórico fictícios. Não envia mensagem nem grava dados do
// paciente/consulta; a única escrita é de diagnóstico do ProDoctor (resultado
// da chamada na conexão e o cache de horários livres), também no simulador.

type SupabaseAdmin = SupabaseClient<Database>

export interface AgentPatient {
  id: string
  full_name: string | null
  birth_date: string | null
  /** false no simulador: o paciente não existe no banco e nada é consultado por ele. */
  persisted: boolean
}

/** Dados da coleta já guardados no paciente (patients.sex/cpf/email/carteirinha). */
export interface StoredIntake {
  sex: PatientSex | null
  cpf: string | null
  email: string | null
  insurance_card_number: string | null
}

export interface AgentConversation {
  /** null no simulador. */
  id: string | null
  workspace_id: string | null
}

export interface HistoryMessage {
  role: 'user' | 'assistant'
  content: string
  sent_at: string | null
}

export interface AgentContext {
  accountId: string
  accountName: string
  botConfig: BotConfig
  units: UnitContext[]
  unitById: Map<string, UnitContext>
  multiUnit: boolean
  /** Dados que alguma unidade coleta (vazio = account no padrão). */
  collectedFieldsAnywhere: Set<IntakeField>
  waitlistEnabled: boolean
  /** Módulo de lembrete de retorno ligado na account. */
  returnRemindersEnabled: boolean
  /** Lembrete de retorno enviado há poucos dias a este telefone. */
  returnNotice: { patientName: string; dueDate: string } | null
  patientPhone: string
  patient: AgentPatient | null
  storedIntake: StoredIntake | null
  conversation: AgentConversation
  /** Unidade que o paciente já indicou (dica, não trava). */
  currentUnitId: string | null
  /** Texto da mensagem que o paciente acabou de mandar. */
  message: string
  history: HistoryMessage[]
  isFirstMessage: boolean
  now: Date
  freeSlotsByUnit: Record<string, Record<string, string[]>>
  /** Horários livres encostados numa consulta, por unidade (subconjunto de freeSlotsByUnit). */
  adjacentSlotsByUnit: Record<string, SlotsByDay>
  /** Unidades ProDoctor cuja agenda não pôde ser lida nesta mensagem (sem horários). */
  prodoctorUnavailableUnitIds: string[]
  upcomingAppointments: { id: string; label: string }[]
  upcomingAppointmentsAvailable: boolean
  procedureCatalogByUnit: Record<string, { id: string; name: string; price: number }[]>
  flatCatalog: { id: string; name: string; price: number }[]
  insurers: { id: string; name: string }[]
  insurersError: boolean
  /** O que cada unidade aceita: particular e convênios ligados a ela. */
  coverageByUnit: Record<string, UnitCoverage>
  injectionSignals: InjectionSignal[]
  /** Há número e token do WhatsApp — sem isso a produção não envia nem transfere. */
  channelReady: boolean
  /** A conversa tem foto da carteirinha salva (só consultado se alguma unidade pede a foto). */
  insuranceCardReceived: boolean
}

export interface AccountUnits {
  units: UnitContext[]
  accountName: string
  waitlistEnabled: boolean
  returnRemindersEnabled?: boolean
}

/** Dados que alguma unidade coleta. Teleconsulta precisa do e-mail (o link vai para ele). */
export function collectedFields(units: UnitContext[]): Set<IntakeField> {
  const fields = new Set(units.flatMap((u) => u.botSettings?.intakeFields ?? []))
  if (units.some((u) => u.teleconsultaEnabled)) fields.add('email')
  return fields
}

export function isExternalUnit(ctx: Pick<AgentContext, 'unitById'>, unitId: string | null | undefined): boolean {
  return !!unitId && ctx.unitById.get(unitId)?.botSettings?.schedulingMode === 'external'
}

/**
 * O que vale para a unidade da escolha. Sem unidade (account com várias e
 * nenhuma escolhida), vale o que alguma unidade aceita.
 */
export function coverageFor(
  ctx: Pick<AgentContext, 'coverageByUnit' | 'units'>,
  unitId: string | null | undefined
): UnitCoverage {
  if (unitId && ctx.coverageByUnit[unitId]) return ctx.coverageByUnit[unitId]
  return mergeCoverages(ctx.units.map((u) => ctx.coverageByUnit[u.id]).filter(Boolean))
}

/** Unidades da account + nome e módulos. Mesma leitura na produção e no simulador. */
export async function loadAccountUnits(supabase: SupabaseAdmin, accountId: string): Promise<AccountUnits> {
  const [units, { data: account }] = await Promise.all([
    getAccountUnits(accountId),
    supabase.from('accounts').select('name, modules').eq('id', accountId).single(),
  ])
  const accountModules = (account as { modules?: unknown })?.modules
  return {
    units,
    accountName: account?.name ?? 'nossa clínica',
    waitlistEnabled: Array.isArray(accountModules) && accountModules.includes('waitlist'),
    returnRemindersEnabled: Array.isArray(accountModules) && accountModules.includes('return_reminders'),
  }
}

// Slots livres de uma unidade em toda a janela (BOT_SLOTS_LOOKAHEAD_DAYS dias à
// frente de `now`; o simulador pode passar outra data) e quais deles encostam
// numa consulta. `openUntil` é a agenda aberta da unidade (já carregada em
// getAccountUnits). Falha na leitura = sem horários.
export async function collectFreeSlots(
  unitId: string,
  now: Date,
  openUntil?: string | null
): Promise<BotAvailability> {
  return getBotAvailability(unitId, now, { openUntil }).catch(() => ({ free: {}, adjacent: {} }))
}

// Slots livres de uma unidade ProDoctor (leitura, com o cache do ProDoctor).
// Conexão ilegível/desligada (ou erro ao lê-la) ou falha na API: sem horários
// e `unavailable`, sem derrubar o contexto; a falha da API fica registrada na
// conexão para a tela de configurações.
async function collectProdoctorSlots(
  supabase: SupabaseAdmin,
  unit: UnitContext,
  now: Date
): Promise<{ slots: SlotsByDay; adjacent: SlotsByDay; unavailable: boolean }> {
  const conn = await loadProdoctorConnection(supabase, unit.id).catch(() => null)
  if (!conn) return { slots: {}, adjacent: {}, unavailable: true }
  try {
    const slots = await getProdoctorFreeSlotsByDay(supabase, conn, now, {
      openUntil: unit.bookingOpenUntil ?? null,
    })
    return { slots, adjacent: {}, unavailable: false }
  } catch (err) {
    await recordProdoctorResult(supabase, unit.id, err)
    return { slots: {}, adjacent: {}, unavailable: true }
  }
}

/** Dados da coleta já salvos no paciente — só quando alguma unidade coleta algo. */
export async function loadStoredIntake(
  supabase: SupabaseAdmin,
  patient: AgentPatient | null,
  collected: ReadonlySet<IntakeField>
): Promise<StoredIntake | null> {
  if (collected.size === 0 || !patient?.persisted) return null
  const { data } = await supabase
    .from('patients')
    .select('cpf, email, insurance_card_number')
    .eq('id', patient.id)
    .maybeSingle()
  // À parte: sem a coluna (migration pendente), o resto da coleta continua.
  const { data: sexRow } = collected.has('sex')
    ? await supabase.from('patients').select('sex').eq('id', patient.id).maybeSingle()
    : { data: null }
  if (!data && !sexRow) return null
  return {
    sex: sexRow?.sex ?? null,
    cpf: data?.cpf ?? null,
    email: data?.email ?? null,
    insurance_card_number: data?.insurance_card_number ?? null,
  }
}

export interface BuildAgentContextInput {
  supabase: SupabaseAdmin
  accountId: string
  botConfig: BotConfig
  account: AccountUnits
  patientPhone: string
  patient: AgentPatient | null
  storedIntake: StoredIntake | null
  conversation: AgentConversation
  message: string
  /** Histórico em ordem cronológica, já incluindo a mensagem atual. */
  history: HistoryMessage[]
  now: Date
  channelReady: boolean
  returnNotice?: AgentContext['returnNotice']
}

export async function buildAgentContext(input: BuildAgentContextInput): Promise<AgentContext> {
  const { supabase, accountId, botConfig, account, patient, conversation, now } = input
  const units = account.units
  const unitById = new Map(units.map((u) => [u.id, u]))
  const multiUnit = units.length > 1
  const collectedFieldsAnywhere = collectedFields(units)
  const base = { unitById }

  const currentUnitId =
    conversation.workspace_id && unitById.has(conversation.workspace_id) ? conversation.workspace_id : null

  const history = input.history
  const isFirstMessage = history.length <= 1

  // Horários livres reais por unidade (availability_rules + Google Calendar).
  // Unidade com agenda externa não tem horários na MedScale; unidade ProDoctor
  // lê do ProDoctor e, se ele falhar, fica sem horários e marcada indisponível.
  const slotsPerUnit = await Promise.all(
    units.map((u) => {
      if (isExternalUnit(base, u.id)) return Promise.resolve({ slots: {}, adjacent: {}, unavailable: false })
      if (u.prodoctorEnabled) return collectProdoctorSlots(supabase, u, now)
      return collectFreeSlots(u.id, now, u.bookingOpenUntil ?? null).then(({ free, adjacent }) => ({ slots: free, adjacent, unavailable: false }))
    })
  )
  const freeSlotsByUnit: Record<string, Record<string, string[]>> = {}
  const adjacentSlotsByUnit: Record<string, SlotsByDay> = {}
  const prodoctorUnavailableUnitIds: string[] = []
  units.forEach((u, i) => {
    freeSlotsByUnit[u.id] = slotsPerUnit[i].slots
    adjacentSlotsByUnit[u.id] = slotsPerUnit[i].adjacent
    if (slotsPerUnit[i].unavailable) prodoctorUnavailableUnitIds.push(u.id)
  })

  // Consultas futuras já agendadas deste paciente — todas as unidades. O
  // paciente do simulador não existe no banco: não tem consultas.
  const { data: upcomingRows, error: upcomingError } = patient?.persisted
    ? await supabase
        .from('appointments')
        .select('id, scheduled_at, workspace_id, status')
        .eq('account_id', accountId)
        .eq('patient_id', patient.id)
        .in('status', ['agendado', 'confirmado', PENDING_EXTERNAL_STATUS])
        .gte('scheduled_at', now.toISOString())
        .order('scheduled_at', { ascending: true })
        .limit(5)
    : { data: null, error: null }

  // Modalidade das consultas, só quando alguma unidade atende teleconsulta.
  const modalities = units.some((u) => u.teleconsultaEnabled)
    ? await loadModalities(supabase, (upcomingRows ?? []).map((r) => r.id))
    : new Map<string, string>()

  const upcomingAppointments = (upcomingRows ?? []).map((row) => {
    const zoned = new TZDate(new Date(row.scheduled_at), 'America/Sao_Paulo')
    const dateLabel = zoned.toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
    const timeLabel = format(zoned, 'HH:mm')
    const unitName = row.workspace_id ? unitById.get(row.workspace_id)?.name : null
    if (row.status === PENDING_EXTERNAL_STATUS) {
      return { id: row.id, label: `${dateLabel} às ${timeLabel} — ${unitName ?? 'unidade'} — AGUARDANDO CONFIRMAÇÃO DA CLÍNICA` }
    }
    return {
      id: row.id,
      label: `${dateLabel} às ${timeLabel}${multiUnit && unitName ? ` — ${unitName}` : ''} — status: ${row.status === 'confirmado' ? 'confirmada' : 'agendada'}${modalities.has(row.id) ? ` — ${modalities.get(row.id)}` : ''}`,
    }
  })

  // Catálogo de procedimentos por unidade (ciclo de receita).
  const { data: catalogRows } = await supabase
    .from('procedure_catalog')
    .select('id, name, default_price, workspace_id')
    .in('workspace_id', units.map((u) => u.id))
    .eq('is_active', true)
    .order('name', { ascending: true })
  const procedureCatalogByUnit: Record<string, { id: string; name: string; price: number }[]> = {}
  for (const p of catalogRows ?? []) {
    ;(procedureCatalogByUnit[p.workspace_id] ??= []).push({
      id: p.id,
      name: p.name,
      price: Number(p.default_price),
    })
  }
  const flatCatalog = Object.values(procedureCatalogByUnit).flat()

  // Convênios aceitos — os ativos cadastrados em Convênios, com as unidades
  // ligadas a cada um. Sem a tabela de vínculo (migration pendente), todo
  // convênio vale em todas as unidades.
  type InsurerRow = { id: string; name: string; health_insurer_workspaces?: { workspace_id: string }[] | null }
  const loadInsurers = (columns: string) =>
    supabase
      .from('health_insurers')
      .select(columns)
      .eq('account_id', accountId)
      .eq('is_active', true)
      .order('name', { ascending: true })
  let insurerResult = await loadInsurers('id, name, health_insurer_workspaces(workspace_id)')
  if (insurerResult.error) {
    console.warn('[agent] vínculo convênio↔unidade indisponível — convênios valem em todas as unidades')
    insurerResult = await loadInsurers('id, name')
  }
  const insurerRows = (insurerResult.data ?? []) as unknown as InsurerRow[]
  const insurersError = insurerResult.error
  const coverageByUnit = buildCoverageByUnit(
    units,
    insurerRows.map((i) => ({
      id: i.id,
      name: i.name,
      workspaceIds: Array.isArray(i.health_insurer_workspaces)
        ? i.health_insurer_workspaces.map((l) => l.workspace_id)
        : null,
    })),
    botConfig.acceptsPrivate
  )

  // Foto da carteirinha já salva nesta conversa. Sem a tabela (migration
  // pendente) ou no simulador, conta como não enviada.
  let insuranceCardReceived = false
  if (collectedFieldsAnywhere.has('insurance_card_photo') && conversation.id) {
    const { data: card, error: cardError } = await supabase
      .from('conversation_attachments')
      .select('id')
      .eq('conversation_id', conversation.id)
      .eq('kind', 'insurance_card')
      .is('deleted_at', null)
      .limit(1)
      .maybeSingle()
    insuranceCardReceived = !cardError && !!card
  }

  // Sinais de injection nas últimas 10 mensagens do paciente.
  const injectionSignals = history
    .filter((m) => m.role === 'user')
    .slice(-10)
    .map((m) => detectInjectionAttempt(m.content))
    .filter((s): s is InjectionSignal => s !== null)

  // LGPD: só não-PII no log. O texto bruto fica em `messages`, sob RLS.
  if (injectionSignals.length > 0) {
    console.warn(
      `[security] sinais=${injectionSignals.length} padrões=${injectionSignals.map((s) => s.pattern).join(',')} ` +
        `conversation=${conversation.id ?? 'simulador'}`
    )
  }

  return {
    accountId,
    accountName: account.accountName,
    botConfig,
    units,
    unitById,
    multiUnit,
    collectedFieldsAnywhere,
    waitlistEnabled: account.waitlistEnabled,
    returnRemindersEnabled: account.returnRemindersEnabled ?? false,
    returnNotice: input.returnNotice ?? null,
    patientPhone: input.patientPhone,
    patient,
    storedIntake: input.storedIntake,
    conversation: { ...conversation },
    currentUnitId,
    message: input.message,
    history,
    isFirstMessage,
    now,
    freeSlotsByUnit,
    adjacentSlotsByUnit,
    prodoctorUnavailableUnitIds,
    upcomingAppointments,
    upcomingAppointmentsAvailable: !upcomingError,
    procedureCatalogByUnit,
    flatCatalog,
    insurers: insurerRows.map((i) => ({ id: i.id, name: i.name })),
    insurersError: Boolean(insurersError),
    coverageByUnit,
    injectionSignals,
    channelReady: input.channelReady,
    insuranceCardReceived,
  }
}
