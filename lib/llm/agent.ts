import { loadRecentReturnNotice, optOutOfReturns } from '@/lib/returns/opt-out'
import { createAdminClient } from '@/lib/supabase/server'
import type { SupabaseClient } from '@supabase/supabase-js'
import { sendWhatsAppMessage } from '@/lib/whatsapp/send'
import { decryptToken } from '@/lib/crypto'
import { findFreeSlot } from '@/lib/google/availability'
import { calendarTypeText, resolveBotAppointmentType } from '@/lib/appointment-type'
import { isGoogleConnected } from '@/lib/google/auth'
import { cancelEvent, createEvent, deleteEvent } from '@/lib/google/calendar'
import { getBotConfig, getAccountUnits } from '@/lib/bot/config'
import { parseSex } from '@/lib/bot/security'
import { EXTERNAL_REQUEST_REASON } from '@/lib/bot/unit-settings'
import {
  closeSupersededExternalRequests,
  EXTERNAL_REQUEST_PUSH_TITLE,
  externalRequestPushBody,
  recordPendingExternalRequest,
} from '@/lib/bot/external-request'
import { executeHandoff, logHandoffUnavailable } from '@/lib/bot/handoff'
import {
  AUTO_REPLY_WINDOW_SECONDS,
  SECRETARY_PAUSE_HOURS,
  echoTimeFromPause,
  isAutoReply,
  isBotPaused,
  isSecretaryInitiated,
  secretaryPauseUntil,
  type BusinessEcho,
} from '@/lib/bot/pause'
import { sendExternalRequestEmail } from '@/lib/bot/request-email'
import { broadcastToWorkspace } from '@/lib/realtime/broadcast'
import { createBookingRevenueEntry } from '@/lib/revenue/cycle'
import {
  trackMessageReceived,
  trackBotResponded,
  trackAppointmentBookedByBot,
  trackHandoffTriggered,
  trackUnsupportedMessageReceived,
  trackWaitlistPatientAddedByBot,
} from '@/lib/analytics/posthog-server'
import type { Database } from '@/types/database'
import { PENDING_EXTERNAL_STATUS } from '@/types/database'
import { recordWhatsappConversation } from '@/lib/costs/record'
import { alreadyPendingMessage, REQUEST_FAILED_MESSAGE, requestedMessage } from '@/lib/outsourced/messages'
import { notifyOutsourcedIssue } from '@/lib/outsourced/notify'
import { requestExternalConfirmation } from '@/lib/outsourced/request'
import { bookOnProdoctor, cancelOnProdoctor } from '@/lib/prodoctor/booking'
import { ProdoctorValidationError } from '@/lib/prodoctor/client'
import { loadProdoctorConnection, loadProdoctorInsurerMap, recordProdoctorResult } from '@/lib/prodoctor/connection'
import { escalateProdoctorFailure } from '@/lib/prodoctor/notify'
import { buildAgentContext, collectedFields, loadAccountUnits, loadStoredIntake, type AgentContext, type AgentPatient } from '@/lib/llm/agent-context'
import { generateReply } from '@/lib/llm/agent-reply'
import { inferSexFromName } from '@/lib/llm/infer-sex'
import { appointmentDedupKey, externalRequestDedupKey, queueLeadConversion } from '@/lib/meta/conversions'
import {
  changesPatient,
  isLoopBreak,
  planEffects,
  resolveFinalMessage,
  type AgentEffect,
  type AgentPlan,
  type ApplyOutcome,
  type ExternalRequestPlan,
} from '@/lib/llm/agent-plan'

interface ProcessMessageParams {
  accountId: string
  patientPhone: string
  message: string
  whatsappMessageId: string
  // Nome do perfil do WhatsApp (contacts[].profile.name), quando a Meta manda.
  profileName?: string | null
  // Quando o paciente enviou (timestamp da Meta). O áudio é gravado só depois
  // da transcrição, então a hora da gravação pode atrasar alguns segundos.
  sentAt?: Date | null
}

type SupabaseAdmin = SupabaseClient<Database>

// Paciente por account (pacientes são compartilhados entre as workspaces do
// mesmo account) — usado tanto pra mensagens de texto quanto pra mídia não
// suportada. Sempre retorna um paciente ou lança.
async function getOrCreatePatient(supabase: SupabaseAdmin, accountId: string, patientPhone: string) {
  const { data: patient, error: selectError } = await supabase
    .from('patients')
    .select('id, full_name, birth_date')
    .eq('account_id', accountId)
    .eq('phone', patientPhone)
    .maybeSingle()

  if (selectError) throw new Error(`getOrCreatePatient select failed: ${selectError.message}`)
  if (patient) return patient

  const { data: newPatient, error: insertError } = await supabase
    .from('patients')
    .insert({ account_id: accountId, phone: patientPhone, full_name: 'Paciente' })
    .select('id, full_name, birth_date')
    .single()

  if (insertError) {
    // 23505 = unique_violation — outra mensagem concorrente já criou o mesmo
    // paciente entre o select acima e este insert; busca quem ganhou a corrida.
    if (insertError.code === '23505') {
      const { data: existing, error: refetchError } = await supabase
        .from('patients')
        .select('id, full_name, birth_date')
        .eq('account_id', accountId)
        .eq('phone', patientPhone)
        .single()
      if (refetchError || !existing) {
        throw new Error(`getOrCreatePatient refetch after conflict failed: ${refetchError?.message}`)
      }
      return existing
    }
    throw new Error(`getOrCreatePatient insert failed: ${insertError.message}`)
  }
  if (!newPatient) throw new Error('getOrCreatePatient insert returned no data')

  return newPatient
}

// Guarda o nome do perfil do WhatsApp em patients.whatsapp_name — nunca em
// full_name, que a Clara usa para saber se ainda precisa perguntar o nome.
// getOrCreatePatient não lê a coluna (sem a migration, o select quebraria a
// Clara inteira), então grava a cada mensagem. Falha não interrompe nada.
async function saveWhatsAppName(
  supabase: SupabaseAdmin,
  patient: { id: string } | null,
  profileName: string | null | undefined
): Promise<void> {
  if (!patient || !profileName) return
  const { error } = await supabase.from('patients').update({ whatsapp_name: profileName }).eq('id', patient.id)
  if (error) console.warn(`[patients] whatsapp_name não salvo patient=${patient.id}: ${error.message}`)
}

// Um único registro de conversa por paciente por account (o número da Clara é
// único por account) — nunca cria uma nova só porque a anterior foi resolvida;
// reabre a mesma linha (a não ser que o bot esteja pausado por intervenção
// manual).
//
// `defaultWorkspaceId` é a unidade à qual a conversa já pertence antes de a
// Clara "perguntar": nas contas de uma unidade só ela é conhecida desde a
// primeira mensagem, então a conversa já nasce visível no /conversa daquela
// clínica. Nas contas com várias unidades vem NULL — a unidade só é gravada
// quando a Clara confirma qual (marcador UNIDADE_ID, passo 7.5).
async function getOrCreateConversation(
  supabase: SupabaseAdmin,
  accountId: string,
  patientId: string | undefined,
  patientPhone: string,
  defaultWorkspaceId: string | null = null
) {
  const { data: existing } = await supabase
    .from('conversations')
    .select('id, status, bot_paused, bot_paused_until, archived_at, workspace_id, patient_id')
    .eq('account_id', accountId)
    .eq('patient_phone', patientPhone)
    .order('started_at', { ascending: false })
    .limit(1)
    .maybeSingle()

  if (!existing) {
    const { data: newConv, error: insertError } = await supabase
      .from('conversations')
      .insert({
        account_id: accountId,
        patient_id: patientId,
        patient_phone: patientPhone,
        workspace_id: defaultWorkspaceId,
      })
      .select('id, status, bot_paused, bot_paused_until, archived_at, workspace_id, patient_id')
      .single()
    // 23505 = unique_violation (conversations_account_phone_key). Paciente novo
    // numa conta com saudação automática no app: a mensagem dele e o echo da
    // saudação chegam no mesmo instante e os dois tentam criar a conversa. Sem
    // isso nasciam duas — a pausa do echo caía numa, o histórico da Clara na
    // outra, e a Clara parava de responder na segunda mensagem do paciente.
    if (insertError?.code === '23505') {
      const { data: winner } = await supabase
        .from('conversations')
        .select('id, status, bot_paused, bot_paused_until, archived_at, workspace_id, patient_id')
        .eq('account_id', accountId)
        .eq('patient_phone', patientPhone)
        .maybeSingle()
      if (winner) return winner
    }
    if (!newConv) throw new Error(`Failed to create conversation: ${insertError?.message ?? 'no data'}`)
    return newConv
  }

  const updates: {
    status?: 'open'
    resolved_at?: null
    archived_at?: null
    workspace_id?: string
    patient_id?: string
  } = {}
  if (existing.status === 'resolved' && !existing.bot_paused) {
    updates.status = 'open'
    updates.resolved_at = null
  }
  if (existing.archived_at) {
    updates.archived_at = null
  }
  // Conversa antiga que ficou sem unidade (criada antes deste comportamento, ou
  // numa conta que só agora tem uma unidade) — liga na unidade conhecida.
  if (!existing.workspace_id && defaultWorkspaceId) {
    updates.workspace_id = defaultWorkspaceId
  }
  // Conversa criada pelo lembrete de retorno: o paciente só existe a partir da resposta.
  if (existing.patient_id === null && patientId) {
    updates.patient_id = patientId
  }
  if (Object.keys(updates).length > 0) {
    await supabase.from('conversations').update(updates).eq('id', existing.id)
    Object.assign(existing, updates)
  }

  return existing
}

const UNSUPPORTED_TYPE_LABELS: Record<string, string> = {
  audio: 'áudio',
  image: 'imagem',
  video: 'vídeo',
  document: 'documento',
  sticker: 'figurinha',
  location: 'localização',
  contacts: 'contato',
}

// Toast in-app para a equipe quando o bot está pausado (handoff em andamento
// ou intervenção manual) e o paciente manda mais uma mensagem — o webhook só
// registra, então sem isto ninguém no sistema fica sabendo até dar refresh.
// Sem workspace_id resolvido não dá pra endereçar o canal; nesse caso, silêncio.
async function notifyHumanNeeded(
  conversation: { id: string; workspace_id: string | null },
  patient: { full_name: string } | null
): Promise<void> {
  if (!conversation.workspace_id) return
  await broadcastToWorkspace(conversation.workspace_id, 'handoff_message', {
    conversationId: conversation.id,
    patientName: patient?.full_name ?? 'Paciente',
  })
}

interface UnsupportedMessageParams {
  accountId: string
  patientPhone: string
  messageType: string
  whatsappMessageId: string
  // Resposta no lugar da padrão (ex.: áudio longo demais para transcrever).
  reply?: string
  profileName?: string | null
}

// Mídia que a Clara não entende: registra na conversa e só responde quando
// houver uma resposta própria (ex.: áudio acima de 2 minutos).
export async function handleUnsupportedMessage(params: UnsupportedMessageParams) {
  const { accountId, patientPhone, messageType, whatsappMessageId } = params
  const supabase = createAdminClient()

  const botConfig = await getBotConfig(accountId)
  if (!botConfig || !botConfig.isActive) return

  // Conta com uma unidade só → a conversa já pertence a ela (ver getOrCreateConversation).
  const units = await getAccountUnits(accountId)
  const singleUnitId = units.length === 1 ? units[0].id : null

  const patient = await getOrCreatePatient(supabase, accountId, patientPhone)
  await saveWhatsAppName(supabase, patient, params.profileName)
  const conversation = await getOrCreateConversation(
    supabase,
    accountId,
    patient?.id,
    patientPhone,
    singleUnitId
  )

  const label = UNSUPPORTED_TYPE_LABELS[messageType] ?? 'esse tipo de mensagem'
  await supabase.from('messages').insert({
    conversation_id: conversation.id,
    role: 'user',
    content: `[${label} recebido]`,
    whatsapp_id: whatsappMessageId,
  })

  await trackUnsupportedMessageReceived(accountId, {
    workspace_id: conversation.workspace_id ?? '',
    account_id: accountId,
    message_type: messageType,
  })

  // Pausado por intervenção manual/handoff — mesma regra do texto: só registra.
  if (isBotPaused(conversation)) {
    await notifyHumanNeeded(conversation, patient)
    return
  }

  // Sem resposta própria (imagem, figurinha, vídeo...), a Clara não fala nada:
  // a mídia fica registrada na conversa para a equipe ver.
  const reply = params.reply
  if (!reply) return

  if (!botConfig.phoneNumberId || !botConfig.metaToken) return

  await supabase.from('messages').insert({ conversation_id: conversation.id, role: 'assistant', content: reply })
  await sendWhatsAppMessage({
    to: patientPhone,
    message: reply,
    phoneNumberId: botConfig.phoneNumberId,
    token: decryptToken(botConfig.metaToken),
  })
}

// Secretária respondeu o paciente pelo app do WhatsApp Business no celular
// (coexistência). Salva a mensagem na conversa e pausa a Clara por algumas
// horas, para ela não responder por cima de quem está atendendo.
export async function recordBusinessEcho(accountId: string, echo: BusinessEcho) {
  const supabase = createAdminClient()

  const units = await getAccountUnits(accountId)
  const singleUnitId = units.length === 1 ? units[0].id : null
  const patient = await getOrCreatePatient(supabase, accountId, echo.patientPhone)
  const conversation = await getOrCreateConversation(supabase, accountId, patient?.id, echo.patientPhone, singleUnitId)

  // A Meta pode reenviar o mesmo webhook — não duplica a mensagem.
  let duplicate = false
  if (echo.whatsappMessageId) {
    const { data: already } = await supabase
      .from('messages')
      .select('id')
      .eq('conversation_id', conversation.id)
      .eq('whatsapp_id', echo.whatsappMessageId)
      .limit(1)
      .maybeSingle()
    duplicate = Boolean(already)
  }
  if (duplicate) return

  if (echo.content) {
    await supabase.from('messages').insert({
      conversation_id: conversation.id,
      role: 'assistant',
      content: echo.content,
      whatsapp_id: echo.whatsappMessageId,
    })
  }

  // Já pausada até reativar (handoff, painel): nada a mudar.
  if (conversation.bot_paused) return

  const now = new Date()
  const { data: lastPatientMessage } = await supabase
    .from('messages')
    .select('sent_at')
    .eq('conversation_id', conversation.id)
    .eq('role', 'user')
    .order('sent_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  const lastPatientAt = lastPatientMessage?.sent_at ? new Date(lastPatientMessage.sent_at) : null

  // Secretária iniciou a conversa: a resposta do paciente é para ela, mesmo
  // que chegue depois das horas da pausa comum. bot_paused_until vai junto só
  // para marcar a hora do echo — se for a saudação automática chegando antes
  // da mensagem do paciente ser gravada, processIncomingMessage desfaz.
  if (isSecretaryInitiated(now, lastPatientAt)) {
    await supabase
      .from('conversations')
      .update({ bot_paused: true, bot_paused_until: secretaryPauseUntil(now) })
      .eq('id', conversation.id)
    console.log(`[coexistence] secretária iniciou a conversa pelo celular — Clara pausada até reativar na conversa ${conversation.id}`)
    return
  }

  // Saudação/ausência automática do app sai segundos depois da mensagem do
  // paciente — não é a secretária, então a Clara segue respondendo. Se a
  // secretária já estava atendendo (pausa dela em vigor), qualquer echo é dela.
  if (isBotPaused(conversation, now)) {
    await supabase.from('conversations').update({ bot_paused_until: secretaryPauseUntil(now) }).eq('id', conversation.id)
    console.log(`[coexistence] secretária segue atendendo pelo celular — pausa renovada na conversa ${conversation.id}`)
    return
  }
  if (lastPatientAt && isAutoReply(now, lastPatientAt)) {
    console.log(`[coexistence] resposta automática do app — Clara segue ativa na conversa ${conversation.id}`)
    return
  }

  await supabase.from('conversations').update({ bot_paused_until: secretaryPauseUntil(now) }).eq('id', conversation.id)
  console.log(`[coexistence] secretária respondeu pelo celular — Clara pausada na conversa ${conversation.id}`)
}

// A clínica já tinha respondido pelo celular antes do echo que criou a pausa?
// Echo do celular é a única mensagem 'assistant' gravada com whatsapp_id.
async function hadEarlierPhoneEcho(supabase: SupabaseAdmin, conversationId: string, echoAt: Date): Promise<boolean> {
  const windowStart = new Date(echoAt.getTime() - SECRETARY_PAUSE_HOURS * 60 * 60 * 1000)
  const before = new Date(echoAt.getTime() - AUTO_REPLY_WINDOW_SECONDS * 1000)
  const { data } = await supabase
    .from('messages')
    .select('id')
    .eq('conversation_id', conversationId)
    .eq('role', 'assistant')
    .not('whatsapp_id', 'is', null)
    .gte('sent_at', windowStart.toISOString())
    .lt('sent_at', before.toISOString())
    .limit(1)
    .maybeSingle()
  return Boolean(data)
}

// Histórico (mais recente primeiro, como vem do banco) em ordem cronológica,
// com a mensagem atual do paciente no fim e sem 'assistant' no começo.
export function orderHistoryForReply(
  newestFirst: Array<{ role: string; content: string; sent_at: string | null; whatsapp_id: string | null }>,
  currentWhatsappId: string
): Array<{ role: 'user' | 'assistant'; content: string; sent_at: string | null }> {
  const chronological = [...newestFirst].reverse()
  let curIdx = -1
  for (let i = chronological.length - 1; i >= 0; i--) {
    if (chronological[i].role === 'user' && chronological[i].whatsapp_id === currentWhatsappId) {
      curIdx = i
      break
    }
  }
  const ordered = curIdx >= 0
    ? [...chronological.slice(0, curIdx), ...chronological.slice(curIdx + 1), chronological[curIdx]]
    : chronological
  const trimmed = ordered[0]?.role === 'assistant' ? ordered.slice(1) : ordered
  return trimmed.map((m) => ({
    role: m.role as 'user' | 'assistant',
    content: m.content,
    sent_at: m.sent_at ?? null,
  }))
}

// A saudação automática saiu logo depois de uma mensagem anterior do paciente?
// Cobre o echo que chega enquanto a primeira mensagem ainda está sendo gravada:
// recordBusinessEcho não a vê, pausa como se a secretária tivesse iniciado a
// conversa, e a Clara (que já tinha lido a conversa sem pausa) responde essa
// primeira — a pausa só aparece na segunda mensagem do paciente.
async function hadPatientMessageNearEcho(supabase: SupabaseAdmin, conversationId: string, echoAt: Date): Promise<boolean> {
  const from = new Date(echoAt.getTime() - AUTO_REPLY_WINDOW_SECONDS * 1000)
  const to = new Date(echoAt.getTime() + 1000)
  const { data } = await supabase
    .from('messages')
    .select('id')
    .eq('conversation_id', conversationId)
    .eq('role', 'user')
    .gte('sent_at', from.toISOString())
    .lte('sent_at', to.toISOString())
    .limit(1)
    .maybeSingle()
  return Boolean(data)
}

// O bot conversa e agenda 24/7 — nunca fica "fechado". Só o handoff para um
// humano tem horário próprio (handoff_hours).
//
// Pipeline: contexto (agent-context, só lê) → resposta do Claude (agent-reply)
// → plano de efeitos (agent-plan, só decide) → execução (applyEffects, aqui).
// O simulador da Clara (/admin) roda as três primeiras etapas e nunca a última.
export async function processIncomingMessage(params: ProcessMessageParams) {
  const supabase = createAdminClient()
  const { accountId, patientPhone, message, whatsappMessageId } = params

  // 1. Config da Clara (por account) — sem config ou inativa, não responde.
  const botConfig = await getBotConfig(accountId)
  if (!botConfig || !botConfig.isActive) {
    console.warn(`Clara inativa ou sem configuração para account ${accountId}`)
    return
  }

  // 1.1 Unidades da account + nome da account (a Clara pergunta a unidade).
  const account = await loadAccountUnits(supabase, accountId)
  const units = account.units
  if (units.length === 0) {
    console.warn(`account ${accountId} sem unidades ativas — Clara não tem onde agendar`)
    return
  }

  // 2. Paciente (por account).
  const patientRow = await getOrCreatePatient(supabase, accountId, patientPhone)
  await saveWhatsAppName(supabase, patientRow, params.profileName)

  // 3. Conversa deste paciente (uma por account+telefone). Numa conta de uma
  // unidade só, a conversa já nasce ligada a ela e aparece no /conversa daquela
  // clínica desde já; com várias, workspace_id fica NULL até a Clara confirmar
  // a unidade (marcador UNIDADE_ID).
  const singleUnitId = units.length === 1 ? units[0].id : null
  const conversation = await getOrCreateConversation(
    supabase,
    accountId,
    patientRow?.id,
    patientPhone,
    singleUnitId
  )

  // 4. Salvar mensagem do paciente
  await supabase.from('messages').insert({
    conversation_id: conversation.id,
    role: 'user',
    content: message,
    whatsapp_id: whatsappMessageId,
  })

  const { count: userMsgCount } = await supabase
    .from('messages')
    .select('id', { count: 'exact', head: true })
    .eq('conversation_id', conversation.id)
    .eq('role', 'user')
  await trackMessageReceived(accountId, {
    workspace_id: conversation.workspace_id ?? '',
    account_id: accountId,
    is_first_message: (userMsgCount ?? 1) <= 1,
  })

  // Janela de 24h da Meta. Só é custo NOSSO quando a MedScale provisionou o
  // número — com o App próprio da clínica ('own'), quem paga a Meta é ela.
  // Fica antes do short-circuit de bot_paused de propósito: a janela abre com
  // a mensagem do paciente, mesmo que a Clara não responda nada.
  if (botConfig.numberSource === 'medscale') {
    await recordWhatsappConversation({
      ctx: { accountId, workspaceId: conversation.workspace_id },
      conversationId: conversation.id,
    })
  }

  // A saudação automática do app chegou antes desta mensagem ser gravada (ex.:
  // áudio esperando a transcrição) e pausou a Clara. Não era a secretária:
  // desfaz a pausa. Só vale se não houver resposta anterior pelo celular — com a
  // secretária já atendendo, um echo segundos depois da mensagem é dela (ex.:
  // confirmação enviada enquanto a foto da carteirinha ainda era salva).
  // Com paciente novo, a saudação parece a secretária iniciando a conversa e
  // pausa até reativar (bot_paused) — desfaz também, exceto handoff.
  if (
    conversation.status !== 'handoff' &&
    conversation.bot_paused_until &&
    isBotPaused({ bot_paused: false, bot_paused_until: conversation.bot_paused_until }) &&
    (isAutoReply(echoTimeFromPause(conversation.bot_paused_until), params.sentAt ?? new Date()) ||
      (await hadPatientMessageNearEcho(supabase, conversation.id, echoTimeFromPause(conversation.bot_paused_until)))) &&
    !(await hadEarlierPhoneEcho(supabase, conversation.id, echoTimeFromPause(conversation.bot_paused_until)))
  ) {
    console.log(`[coexistence] pausa veio de resposta automática do app — Clara segue ativa na conversa ${conversation.id}`)
    await supabase.from('conversations').update({ bot_paused: false, bot_paused_until: null }).eq('id', conversation.id)
    conversation.bot_paused = false
    conversation.bot_paused_until = null
  }

  // Bot pausado (intervenção manual, handoff em andamento ou secretária
  // respondendo pelo celular) — só registra.
  if (isBotPaused(conversation)) {
    console.log(`[handoff] conversa ${conversation.id} está pausada — mensagem só registrada, bot não responde`)
    await notifyHumanNeeded(conversation, patientRow)
    return
  }

  // 5. Histórico — as 20 mensagens mais recentes, em ordem cronológica.
  //
  // A mensagem atual do paciente vai SEMPRE por último: entre gravá-la e reler
  // o histórico, outra mensagem 'assistant' pode ser gravada depois dela e a
  // conversa terminaria no assistente — o modelo recusa (400, "does not
  // support assistant message prefill"). Acontece com (1) o echo da saudação
  // automática do WhatsApp Business, gravado por recordBusinessEcho de 10 a
  // 450 ms depois da 1ª mensagem do lead, e (2) mensagens seguidas do paciente
  // processadas em paralelo, quando a resposta da Clara à anterior é gravada
  // depois de a nova ser salva.
  // TODO: mensagens seguidas ("Ok" + "Obgda") ainda geram duas respostas da
  // Clara — falta trava/debounce por conversa (precisa de estado
  // compartilhado entre invocações, ex.: lock no banco).
  const { data: recentMessages } = await supabase
    .from('messages')
    .select('role, content, sent_at, whatsapp_id')
    .eq('conversation_id', conversation.id)
    .order('sent_at', { ascending: false })
    .limit(20)
  const history = orderHistoryForReply(recentMessages ?? [], whatsappMessageId)

  const patient: AgentPatient | null = patientRow
    ? { id: patientRow.id, full_name: patientRow.full_name, birth_date: patientRow.birth_date ?? null, persisted: true }
    : null
  const collected = collectedFields(units)

  // 6. Contexto (horários livres, consultas, catálogo, convênios) — só leitura.
  const ctx = await buildAgentContext({
    supabase,
    accountId,
    botConfig,
    account,
    patientPhone,
    patient,
    storedIntake: await loadStoredIntake(supabase, patient, collected),
    conversation: { id: conversation.id, workspace_id: conversation.workspace_id },
    message,
    history,
    now: new Date(),
    channelReady: Boolean(botConfig.phoneNumberId && botConfig.metaToken),
    returnNotice: account.returnRemindersEnabled ? await loadRecentReturnNotice(supabase, accountId, patientPhone) : null,
  })

  // 7. Prompt + Claude.
  const reply = await generateReply(ctx, { costProvider: 'claude_agendamento' })

  // 8. Plano: marcadores validados → o que deve acontecer.
  const plan = await planEffects(ctx, reply.raw)

  // 9. Execução.
  await applyEffects(ctx, plan, { supabase, conversationId: conversation.id })
}

interface ApplyIo {
  supabase: SupabaseAdmin
  conversationId: string
}

// Etapa 4 (só produção): grava, agenda, cancela, transfere e envia. O horário
// é revalidado aqui (findFreeSlot ou, na unidade ProDoctor, o próprio
// ProDoctor), logo antes de gravar a consulta. O simulador nunca chega aqui:
// marcar/desmarcar no ProDoctor só acontece nesta etapa.
async function applyEffects(ctx: AgentContext, plan: AgentPlan, io: ApplyIo) {
  const { supabase, conversationId } = io
  const { accountId, accountName, botConfig, patientPhone, unitById } = ctx
  const patient = plan.patient
  const outcome: ApplyOutcome = {
    bookingFailed: false,
    prodoctorFailed: false,
    prodoctorCancelFailed: false,
    outsourcedMessage: null,
    cancellationFailed: false,
  }
  // Pedido à clínica parceira que não saiu (já havia pendente ou falhou) —
  // numa remarcação, aí a consulta antiga fica.
  let outsourcedNotRequested = false
  // Remarcação (o plano marca a nova antes de cancelar a antiga): resultado da
  // marcação desta resposta e se ela foi numa unidade ProDoctor.
  let newBooking: NewBooking = 'none'
  let newBookingProdoctor = false

  // Dados do paciente: nome, nascimento e, juntos, os da coleta por unidade.
  const saves = plan.effects.filter((e): e is Extract<AgentEffect, { kind: 'save_patient_field' }> => e.kind === 'save_patient_field')
  if (patient) {
    for (const save of saves) {
      if (save.field === 'full_name') await supabase.from('patients').update({ full_name: save.value }).eq('id', patient.id)
      if (save.field === 'birth_date') await supabase.from('patients').update({ birth_date: save.value }).eq('id', patient.id)
    }
    // Sexo à parte. Trocou o nome (outra pessoa no mesmo telefone) sem informar o
    // sexo: apaga o guardado, que era da pessoa anterior.
    const sexSave = saves.find((s) => s.field === 'sex')
    const nameSave = saves.find((s) => s.field === 'full_name')
    if (sexSave || (ctx.storedIntake?.sex && nameSave && changesPatient(ctx.patient?.full_name ?? null, nameSave.value))) {
      const { error } = await supabase.from('patients').update({ sex: parseSex(sexSave?.value) }).eq('id', patient.id)
      if (error) console.error(`[intake] gravação do sexo falhou conversation=${conversationId}`)
    }
    const intakeUpdate: Database['public']['Tables']['patients']['Update'] = {}
    for (const save of saves) {
      if (save.field === 'insurance_card_number' || save.field === 'cpf' || save.field === 'email') intakeUpdate[save.field] = save.value
    }
    if (Object.keys(intakeUpdate).length > 0) {
      const { error } = await supabase.from('patients').update(intakeUpdate).eq('id', patient.id)
      if (error) console.error(`[intake] gravação do paciente falhou conversation=${conversationId}`)
    }
  }

  for (const effect of plan.effects) {
    switch (effect.kind) {
      case 'set_conversation_unit':
        await supabase.from('conversations').update({ workspace_id: effect.workspace_id }).eq('id', conversationId)
        break

      case 'outsourced_request': {
        const scheduledAt = new Date(effect.start)
        // O plano só pede à clínica com paciente, nome e nascimento conhecidos.
        if (!patient?.full_name || !patient.birth_date) break
        // Re-checa o horário e usa a duração configurada na unidade; se a checagem
        // falha, segue com a duração do plano.
        const free = await findFreeSlot(effect.workspace_id, scheduledAt).catch(() => ({ durationMin: effect.duration_min }))
        if (!free) {
          console.warn(`Slot ${plan.markers.confirmedSlot} não está mais disponível (unidade ${effect.workspace_id}) — solicitação não enviada.`)
          outcome.bookingFailed = true
          break
        }
        const result = await requestExternalConfirmation({
          supabase,
          accountId,
          accountName,
          unit: { id: effect.workspace_id, name: effect.unit_name, externalClinicPhone: effect.external_clinic_phone },
          patient: { id: patient.id, fullName: patient.full_name, birthDate: patient.birth_date },
          patientPhone,
          conversationId,
          scheduledAt,
          durationMin: free.durationMin,
          insurer: effect.insurer,
          procedure: effect.procedure,
          replacingAppointmentId: effect.replacing_appointment_id,
          phoneNumberId: botConfig.phoneNumberId,
          metaToken: botConfig.metaToken ? decryptToken(botConfig.metaToken) : null,
        })
        // A Clara criou a solicitação (mesmo se o template à clínica falhou):
        // conta como agendamento para a Meta.
        if (result.kind === 'requested' || result.kind === 'send_failed') {
          await queueLeadConversion({
            accountId,
            patientPhone,
            dedupKey: appointmentDedupKey(result.appointmentId),
            appointmentId: result.appointmentId,
          })
        }
        outsourcedNotRequested = result.kind !== 'requested'
        outcome.outsourcedMessage =
          result.kind === 'requested'
            ? requestedMessage({ scheduledAt, unitName: effect.unit_name })
            : result.kind === 'already_pending'
              ? alreadyPendingMessage(effect.unit_name)
              : REQUEST_FAILED_MESSAGE
        break
      }

      case 'book': {
        const { result: booked, prodoctor } = await bookAppointment(ctx, plan, io, effect, outcome)
        if (booked === 'slot_taken') outcome.bookingFailed = true
        if (booked === 'prodoctor_failed') outcome.prodoctorFailed = true
        newBooking = booked === 'ok' ? 'ok' : 'failed'
        newBookingProdoctor = prodoctor
        break
      }

      case 'cancel': {
        if (effect.after_outsourced_request && outsourcedNotRequested) break
        // Remarcação ProDoctor cuja nova consulta não foi marcada: o paciente
        // fica com a antiga.
        if (newBooking === 'failed' && newBookingProdoctor) break
        const cancelled = await cancelAppointment(ctx, io, effect.appointment_id, newBooking)
        if (cancelled === 'not_found') outcome.cancellationFailed = true
        // Remarcação com a nova marcada: a equipe já foi avisada de que a antiga
        // ficou no ProDoctor; o paciente recebe a confirmação normal.
        // Cancelamento simples que o ProDoctor não desmarcou: a equipe foi avisada.
        if (cancelled === 'prodoctor_failed' && newBooking !== 'ok') outcome.prodoctorCancelFailed = true
        break
      }

      case 'waitlist':
        await addToWaitlist(ctx, plan, io, effect)
        break

      case 'reminder_opt_out':
        try {
          await optOutOfReturns(supabase, accountId, patientPhone, 'clara')
        } catch {
          // Não derruba o resto da resposta, mas o paciente fica sabendo.
          console.error(`[returns] opt-out não gravado conversation=${io.conversationId}`)
          outcome.reminderOptOutFailed = true
        }
        break

      default:
        break
    }
  }

  const phoneNumberId = botConfig.phoneNumberId
  const metaToken = botConfig.metaToken ? decryptToken(botConfig.metaToken) : null
  const handoffUnitId = plan.handoff.unitId
  const handoffUnit = unitById.get(handoffUnitId)
  const externalRequest = plan.externalRequest
  const finalMessage = resolveFinalMessage(plan.message, outcome)

  // Disjuntor de loop — resposta idêntica à última do próprio bot.
  if (isLoopBreak(plan.message, finalMessage)) {
    console.log('[handoff] disjuntor de loop acionado (resposta repetida) — escalando para humano')
    const escalationMessage = plan.loopEscalationMessage

    await supabase.from('messages').insert({ conversation_id: conversationId, role: 'assistant', content: escalationMessage })
    // Garante que a conversa fique visível no /conversa da clínica que vai atender.
    await supabase
      .from('conversations')
      .update({
        status: 'handoff',
        bot_paused: true,
        resolved_at: new Date().toISOString(),
        workspace_id: handoffUnitId,
      })
      .eq('id', conversationId)
    await supabase.from('handoff_logs').insert({
      workspace_id: handoffUnitId,
      conversation_id: conversationId,
      patient_phone: patientPhone,
      trigger_reason: 'bot_uncertain',
      handoff_to: handoffUnit?.handoffNumber ?? 'equipe (sem número configurado)',
    })
    await trackHandoffTriggered(accountId, {
      workspace_id: handoffUnitId,
      account_id: accountId,
      trigger_reason: 'bot_uncertain',
      handoff_available: false,
    })

    if (phoneNumberId && metaToken) {
      await sendWhatsAppMessage({ to: patientPhone, message: escalationMessage, phoneNumberId, token: metaToken })
    }

    try {
      const { sendHandoffPush } = await import('@/lib/push/send')
      await Promise.all(
        plan.handoff.notifyWorkspaceIds.map((wid) =>
          sendHandoffPush(wid, {
            title: '🔔 Atendimento solicitado',
            body: `${patient?.full_name ?? 'Paciente'} precisa de atendimento humano`,
            url: `/bot?c=${conversationId}`,
          })
        )
      )
    } catch (err) {
      console.error('[handoff] push notification failed', err)
    }

    return
  }

  // Salvar e enviar a mensagem final
  if (finalMessage) {
    await supabase.from('messages').insert({
      conversation_id: conversationId,
      role: 'assistant',
      content: finalMessage,
    })
  }

  if (phoneNumberId && metaToken) {
    if (finalMessage) {
      await sendWhatsAppMessage({ to: patientPhone, message: finalMessage, phoneNumberId, token: metaToken })
      await trackBotResponded(accountId, {
        workspace_id: handoffUnitId,
        account_id: accountId,
        response_length: finalMessage.length,
      })
    }

    if (externalRequest && externalRequest.inHours) {
      console.log(`[handoff] solicitação de agendamento — transferência real workspace=${externalRequest.unitId}`)
      await closeSupersededExternalRequests(conversationId)
      await executeHandoff({
        workspaceId: externalRequest.unitId,
        accountId,
        conversationId,
        patientPhone,
        handoffNumber: handoffUnit?.handoffNumber ?? null,
        handoffMessage: botConfig.handoffMessage,
        phoneNumberId,
        metaToken,
        triggerReason: EXTERNAL_REQUEST_REASON,
        notifyWorkspaceIds: [externalRequest.unitId],
        summary: externalRequest.summary,
        push: {
          title: EXTERNAL_REQUEST_PUSH_TITLE,
          body: externalRequestPushBody(externalRequest.summary, externalRequest.unitName),
        },
      })
      await queueLeadConversion({
        accountId,
        patientPhone,
        dedupKey: externalRequestDedupKey(conversationId, ctx.now),
      })
      await emailExternalRequest(conversationId, externalRequest)
      return
    }

    if (plan.message.realHandoff) {
      console.log(`[handoff] executeHandoff() — transferência real (número ${handoffUnit?.handoffNumber ? 'configurado' : 'ausente'})`)
      await executeHandoff({
        workspaceId: handoffUnitId,
        accountId,
        conversationId,
        patientPhone,
        handoffNumber: handoffUnit?.handoffNumber ?? null,
        handoffMessage: botConfig.handoffMessage,
        phoneNumberId,
        metaToken,
        triggerReason: plan.handoff.reason!,
        notifyWorkspaceIds: plan.handoff.notifyWorkspaceIds,
        flaggedContent: plan.discountFlagged ? plan.raw : null,
      })
      return
    }

    if (plan.handoff.canAttempt) {
      await logHandoffUnavailable({
        workspaceId: handoffUnitId,
        accountId,
        conversationId,
        patientPhone,
        handoffNumber: handoffUnit?.handoffNumber ?? null,
      })
    }
  }

  // Fora do horário (ou sem WhatsApp configurado): a solicitação não se perde —
  // fica pendente no painel e a equipe é avisada. O bot não pausa.
  if (externalRequest && !externalRequest.inHours) {
    await recordPendingExternalRequest({
      accountId,
      workspaceId: externalRequest.unitId,
      unitName: externalRequest.unitName,
      conversationId,
      patientPhone,
      handoffNumber: handoffUnit?.handoffNumber ?? null,
      summary: externalRequest.summary,
    })
    await queueLeadConversion({
      accountId,
      patientPhone,
      dedupKey: externalRequestDedupKey(conversationId, ctx.now),
    })
    await emailExternalRequest(conversationId, externalRequest)
  }
}

// E-mail da solicitação, depois do handoff/pendência já gravados. Nunca lança.
async function emailExternalRequest(
  conversationId: string,
  request: ExternalRequestPlan
) {
  await sendExternalRequestEmail({
    conversationId,
    workspaceId: request.unitId,
    unitName: request.unitName,
    summary: request.summary,
  }).catch(() => console.error(`[email] email_failed conversation=${conversationId}`))
}

type BookEffect = Extract<AgentEffect, { kind: 'book' }>
/** Marcação feita na mesma resposta de um cancelamento (remarcação). */
type NewBooking = 'none' | 'ok' | 'failed'
const RESCHEDULE_OLD_NOT_CANCELLED =
  'Remarcação: a consulta nova foi marcada, mas a antiga não foi desmarcada no ProDoctor.'
type ProdoctorCodes = {
  prodoctor_local_codigo: number
  prodoctor_usuario_codigo: number
  prodoctor_paciente_codigo: number
}

// Agendamento confirmado numa unidade da MedScale. Revalida o horário antes de
// gravar. 'slot_taken': o horário acabou de ser ocupado; 'prodoctor_failed': o
// ProDoctor recusou ou falhou e a equipe já foi avisada. Na unidade ProDoctor,
// a linha em appointments (espelho) só é gravada depois de o ProDoctor marcar.
// `prodoctor`: a marcação seguiu pelo ProDoctor.
async function bookAppointment(
  ctx: AgentContext,
  plan: AgentPlan,
  io: ApplyIo,
  effect: BookEffect,
  outcome: ApplyOutcome
): Promise<{ result: 'ok' | 'slot_taken' | 'prodoctor_failed'; prodoctor: boolean }> {
  const prodoctor = await isProdoctorBookingUnit(ctx, io, effect.workspace_id)
  return { result: await bookAppointmentIn(ctx, plan, io, effect, prodoctor, outcome), prodoctor }
}

// prodoctorEnabled vem do cache de getAccountUnits (5 min, por instância): uma
// unidade ligada há pouco ainda pode aparecer sem ProDoctor. Antes de marcar só
// na MedScale + Google, relê a conexão. Erro na leitura = segue o cache.
async function isProdoctorBookingUnit(ctx: AgentContext, io: ApplyIo, unitId: string): Promise<boolean> {
  const unit = ctx.unitById.get(unitId)
  if (!unit) return false
  if (unit.prodoctorEnabled) return true
  if (unit.isOutsourced || unit.botSettings?.schedulingMode === 'external') return false
  try {
    const { data, error } = await io.supabase
      .from('prodoctor_connections')
      .select('workspace_id')
      .eq('workspace_id', unitId)
      .eq('enabled', true)
      .maybeSingle()
    return !error && !!data
  } catch {
    return false
  }
}

async function bookAppointmentIn(
  ctx: AgentContext,
  plan: AgentPlan,
  io: ApplyIo,
  effect: BookEffect,
  prodoctorUnit: boolean,
  outcome: ApplyOutcome
): Promise<'ok' | 'slot_taken' | 'prodoctor_failed'> {
  const { supabase, conversationId } = io
  const { accountId, accountName, patientPhone, unitById } = ctx
  const patient = plan.patient
  const bookingUnitId = effect.workspace_id
  const scheduledAt = new Date(effect.start)
  let durationMin = effect.duration_min
  const resolvedProcedure = effect.procedure
  const selectedInsurer = effect.insurer
  const snapshotPrice = resolvedProcedure?.price ?? null

  if (!prodoctorUnit) {
    // Duração configurada na unidade; se a checagem falha, mantém a do plano.
    const free = await findFreeSlot(bookingUnitId, scheduledAt).catch(() => ({ durationMin }))
    if (!free) {
      console.warn(`Slot ${plan.markers.confirmedSlot} não está mais disponível (unidade ${bookingUnitId}) — agendamento não criado.`)
      return 'slot_taken'
    }
    durationMin = free.durationMin
  }

  // Primeira consulta ou retorno pelo histórico; sem certeza, fica vazio.
  const appointmentType = await resolveBotAppointmentType(supabase, {
    accountId,
    patientId: patient?.id,
    scheduledAt,
    now: ctx.now,
  })

  // Unidade ProDoctor: marca lá primeiro (o ProDoctor revalida o horário).
  let prodoctorCodes: ProdoctorCodes | null = null
  if (prodoctorUnit) {
    const booked = await bookOnProdoctorUnit(ctx, plan, io, effect, appointmentType)
    if (booked.kind !== 'ok') {
      if (booked.kind === 'slot_taken') {
        console.warn(`Slot ${plan.markers.confirmedSlot} ocupado no ProDoctor (unidade ${bookingUnitId}) — agendamento não criado.`)
      }
      return booked.kind
    }
    prodoctorCodes = booked.codes
    if (booked.teleconsultaUnconfirmed) outcome.teleconsultaUnconfirmed = true
  }

  const { data: appt } = await supabase
    .from('appointments')
    .insert({
      workspace_id: bookingUnitId,
      account_id: accountId,
      patient_id: patient?.id,
      patient_name: patient?.full_name ?? 'Paciente',
      patient_phone: patientPhone,
      scheduled_at: scheduledAt.toISOString(),
      duration_min: durationMin,
      type: appointmentType,
      source: 'bot',
      status: 'agendado',
      procedure_id: resolvedProcedure?.id ?? null,
      procedure_name: resolvedProcedure?.name ?? null,
      price: snapshotPrice,
      ...(selectedInsurer ? {
        billing_type: 'convenio' as const,
        insurer_id: selectedInsurer.id,
        health_plan: selectedInsurer.name,
      } : {}),
      ...(effect.reason ? { reason: effect.reason } : {}),
      ...(effect.modality ? { modality: effect.modality } : {}),
      ...(prodoctorCodes ?? {}),
    })
    .select()
    .single()

  if (!appt) {
    if (!prodoctorCodes) return 'slot_taken'
    // A consulta existe no ProDoctor (agenda oficial): a confirmação ao paciente
    // é verdadeira, mas a equipe precisa saber que o espelho não foi gravado.
    console.error(`[prodoctor] espelho não gravado depois de marcar workspace=${bookingUnitId} conversation=${conversationId}`)
    await escalateProdoctorFailure({
      accountId,
      workspaceId: bookingUnitId,
      conversationId,
      detail: 'A consulta foi marcada no ProDoctor, mas não foi gravada na agenda do MedScale.',
      requestedStart: scheduledAt,
    })
    return 'ok'
  }

  await queueLeadConversion({
    accountId,
    patientPhone,
    dedupKey: appointmentDedupKey(appt.id),
    appointmentId: appt.id,
  })

  await supabase
    .from('conversations')
    .update({ appointment_id: appt.id, workspace_id: bookingUnitId })
    .eq('id', conversationId)

  if (!selectedInsurer) {
    await createBookingRevenueEntry(supabase, {
      workspaceId: bookingUnitId,
      accountId,
      appointmentId: appt.id,
      patientId: patient?.id ?? null,
      procedureId: resolvedProcedure?.id ?? null,
      procedureName: resolvedProcedure?.name ?? null,
      amount: snapshotPrice,
      scheduledAt: scheduledAt.toISOString(),
      source: 'bot',
    })
  }

  // Paciente que estava na lista de espera e acabou de agendar sai da lista.
  if (patient?.id) {
    await supabase
      .from('waitlist')
      .update({ status: 'scheduled' })
      .eq('workspace_id', bookingUnitId)
      .eq('patient_id', patient.id)
      .eq('status', 'waiting')
  }

  await trackAppointmentBookedByBot(accountId, {
    workspace_id: bookingUnitId,
    account_id: accountId,
    slot_datetime: scheduledAt.toISOString(),
  })

  // Unidade ProDoctor: a agenda oficial é o ProDoctor — nada vai para o Google.
  if (prodoctorCodes) return 'ok'

  const { connected, email } = await isGoogleConnected(accountId)
  if (connected && email) {
    try {
      const gcalEvent = await createEvent({
        workspaceId: bookingUnitId,
        patientName: appt.patient_name,
        patientPhone: appt.patient_phone,
        appointmentType: calendarTypeText(appt.type),
        startTime: scheduledAt,
        durationMin,
        workspaceName: unitById.get(bookingUnitId)?.name ?? accountName,
        doctorEmail: email,
      })
      if (gcalEvent.id) {
        await supabase.from('appointments').update({ gcal_event_id: gcalEvent.id }).eq('id', appt.id)
      }
    } catch (gcalErr) {
      console.error('Google Calendar sync failed (bot booking):', gcalErr)
    }
  }
  return 'ok'
}

// Marca no ProDoctor. Só { kind: 'ok' } autoriza gravar o espelho e confirmar;
// qualquer recusa ou falha (fora horário ocupado) vai para a equipe.
async function bookOnProdoctorUnit(
  ctx: AgentContext,
  plan: AgentPlan,
  io: ApplyIo,
  effect: BookEffect,
  appointmentType: 'consulta' | 'retorno' | null
): Promise<{ kind: 'ok'; codes: ProdoctorCodes; teleconsultaUnconfirmed: boolean } | { kind: 'slot_taken' } | { kind: 'prodoctor_failed' }> {
  const { supabase, conversationId } = io
  const unitId = effect.workspace_id
  const fail = async (detail: string) => {
    await escalateProdoctorFailure({
      accountId: ctx.accountId,
      workspaceId: unitId,
      conversationId,
      detail,
      requestedStart: new Date(effect.start),
    })
    return { kind: 'prodoctor_failed' as const }
  }

  const patient = plan.patient
  if (!patient?.persisted || !patient.full_name || !patient.birth_date) {
    return fail('Faltam o nome completo ou a data de nascimento do paciente para marcar no ProDoctor.')
  }

  const conn = await loadProdoctorConnection(supabase, unitId).catch(() => null)
  if (!conn) return fail('Conexão com o ProDoctor indisponível (desligada, incompleta ou ilegível).')

  // Convênio do ProDoctor: o mapeado para o convênio escolhido; particular usa o
  // convênio "particular" da conexão. Sem correspondência não marca (nunca chuta).
  let convenioCodigo: number | null
  if (effect.insurer) {
    const insurerMap = await loadProdoctorInsurerMap(supabase, unitId).catch(() => new Map<string, number>())
    convenioCodigo = insurerMap.get(effect.insurer.id) ?? null
    if (convenioCodigo === null) return fail(`Convênio ${effect.insurer.name} sem correspondente no ProDoctor`)
  } else {
    convenioCodigo = conn.particularConvenioCodigo
    if (convenioCodigo === null) return fail('Particular sem convênio correspondente no ProDoctor')
  }

  // CPF e e-mail: os desta resposta valem sobre os já guardados no paciente.
  const savedNow = (field: 'cpf' | 'email' | 'sex') =>
    plan.effects.find((e): e is Extract<AgentEffect, { kind: 'save_patient_field' }> => e.kind === 'save_patient_field' && e.field === field)?.value
  const result = await bookOnProdoctor(supabase, conn, {
    start: new Date(effect.start),
    patient: {
      patientId: patient.id,
      fullName: patient.full_name,
      birthDate: patient.birth_date,
      phone: ctx.patientPhone,
      sex:
        parseSex(savedNow('sex')) ??
        (changesPatient(ctx.patient?.full_name ?? null, patient.full_name) ? null : ctx.storedIntake?.sex ?? null),
      // A Clara esqueceu o SEXO: o sistema deduz, só se for cadastrar no ProDoctor.
      inferSex: async () => {
        const sex = await inferSexFromName(patient.full_name ?? '', { accountId: ctx.accountId, workspaceId: unitId })
        if (sex) {
          const { error } = await supabase.from('patients').update({ sex }).eq('id', patient.id)
          if (error) console.error(`[intake] gravação do sexo falhou conversation=${conversationId}`)
        }
        return sex
      },
      cpf: savedNow('cpf') ?? ctx.storedIntake?.cpf ?? null,
      email: savedNow('email') ?? ctx.storedIntake?.email ?? null,
    },
    convenioCodigo,
    tipo: appointmentType === 'retorno' ? 'retorno' : 'consulta',
    reason: effect.reason,
    ...(effect.modality ? { modalidade: effect.modality } : {}),
  })

  if (result.ok) {
    // Marcada, mas sem a confirmação de que é teleconsulta: a equipe confere lá.
    const teleconsultaUnconfirmed = effect.modality === 'teleconsulta' && result.teleconsultaConfirmada !== true
    if (teleconsultaUnconfirmed) {
      await fail('A consulta foi marcada no ProDoctor, mas ele não confirmou que é teleconsulta. Confira o tipo do agendamento e o envio do link ao paciente.')
    }
    return {
      kind: 'ok',
      teleconsultaUnconfirmed,
      codes: {
        prodoctor_local_codigo: conn.localCodigo,
        prodoctor_usuario_codigo: conn.usuarioCodigo,
        prodoctor_paciente_codigo: result.pacienteCodigo,
      },
    }
  }
  if (result.reason === 'slot_taken') return { kind: 'slot_taken' }
  return fail(result.detail)
}

// Cancelamento confirmado — casa por id (copiado do system prompt) + paciente.
// Consulta espelho do ProDoctor: desmarca lá ANTES de marcar cancelado aqui;
// se o ProDoctor não desmarcar, nada muda e a equipe é avisada. Numa remarcação
// cuja nova consulta não foi marcada, a consulta ProDoctor antiga fica ('kept').
async function cancelAppointment(
  ctx: AgentContext,
  io: ApplyIo,
  apptId: string,
  newBooking: NewBooking
): Promise<'cancelled' | 'not_found' | 'prodoctor_failed' | 'kept'> {
  const { supabase, conversationId } = io
  const { accountId, unitById } = ctx
  const patient = ctx.patient
  if (!patient) return 'cancelled'

  const { data: apptToCancel } = await supabase
    .from('appointments')
    .select('id, gcal_event_id, workspace_id, scheduled_at, prodoctor_local_codigo, prodoctor_usuario_codigo, prodoctor_paciente_codigo')
    .eq('id', apptId)
    .eq('account_id', accountId)
    .eq('patient_id', patient.id)
    .in('status', ['agendado', 'confirmado', PENDING_EXTERNAL_STATUS])
    .maybeSingle()

  if (!apptToCancel) {
    console.warn(`Cancelamento (id ${apptId}) não encontrou consulta para paciente ${patient.id} na account ${accountId}.`)
    return 'not_found'
  }

  if (apptToCancel.prodoctor_paciente_codigo != null) {
    if (newBooking === 'failed') return 'kept'
    const unitId = apptToCancel.workspace_id
    if (!unitId) {
      console.error(`[prodoctor] consulta espelho sem unidade — não desmarcada appointment=${apptToCancel.id}`)
      return 'prodoctor_failed'
    }
    const fail = async (detail: string) => {
      await escalateProdoctorFailure({
        accountId,
        workspaceId: unitId,
        conversationId,
        detail: newBooking === 'ok' ? RESCHEDULE_OLD_NOT_CANCELLED : detail,
      })
      return 'prodoctor_failed' as const
    }
    const conn = await loadProdoctorConnection(supabase, unitId).catch(() => null)
    if (!conn) return fail('Conexão com o ProDoctor indisponível; a consulta não foi desmarcada.')
    if (apptToCancel.prodoctor_local_codigo == null || apptToCancel.prodoctor_usuario_codigo == null) {
      return fail('Consulta sem local ou médico do ProDoctor; não foi desmarcada.')
    }
    const result = await cancelOnProdoctor(conn, {
      localCodigo: apptToCancel.prodoctor_local_codigo,
      usuarioCodigo: apptToCancel.prodoctor_usuario_codigo,
      pacienteCodigo: apptToCancel.prodoctor_paciente_codigo,
      start: new Date(apptToCancel.scheduled_at),
    })
    // Paciente diferente no horário: as chamadas deram certo, não é falha da conexão.
    const connectionOk = result.ok || result.mismatch === true
    await recordProdoctorResult(supabase, unitId, connectionOk ? null : new ProdoctorValidationError(result.detail))
    if (!result.ok) return fail(result.detail)
  }

  const outsourced = unitById.get(apptToCancel.workspace_id ?? '')?.isOutsourced === true
  await supabase.from('appointments').update({ status: 'cancelado' }).eq('id', apptToCancel.id)

  if (apptToCancel.gcal_event_id && apptToCancel.workspace_id) {
    try {
      // Terceirizada: o evento é só o espelho do pedido — apaga em vez de marcar cancelado.
      await (outsourced ? deleteEvent : cancelEvent)(apptToCancel.workspace_id, apptToCancel.gcal_event_id)
    } catch (gcalErr) {
      console.error('Google Calendar cancel failed (bot cancellation):', gcalErr)
    }
  }

  if (outsourced && apptToCancel.workspace_id) {
    await notifyOutsourcedIssue({
      accountId,
      workspaceId: apptToCancel.workspace_id,
      appointmentId: apptToCancel.id,
      reason: 'cancelamento_terceirizado',
    })
  }
  return 'cancelled'
}

// Lista de espera — a Clara emite LISTA_ESPERA quando o paciente, sem vaga no
// dia que queria, opta por ser avisado em vez de escolher outro horário.
async function addToWaitlist(
  ctx: AgentContext,
  plan: AgentPlan,
  io: ApplyIo,
  effect: Extract<AgentEffect, { kind: 'waitlist' }>
): Promise<void> {
  const { supabase } = io
  const { accountId, patientPhone } = ctx
  const patient = plan.patient
  if (!patient) return

  const { data: existing } = await supabase
    .from('waitlist')
    .select('id')
    .eq('workspace_id', effect.workspace_id)
    .eq('patient_phone', patientPhone)
    .eq('desired_date', effect.date)
    .eq('status', 'waiting')
    .maybeSingle()

  if (existing) {
    await supabase
      .from('waitlist')
      .update({
        patient_id: patient.id,
        patient_name: patient.full_name ?? 'Paciente',
        desired_time: effect.time,
      })
      .eq('id', existing.id)
    return
  }

  const { error: waitlistError } = await supabase.from('waitlist').insert({
    workspace_id: effect.workspace_id,
    account_id: accountId,
    patient_id: patient.id,
    patient_name: patient.full_name ?? 'Paciente',
    patient_phone: patientPhone,
    desired_date: effect.date,
    desired_time: effect.time,
    source: 'bot',
    status: 'waiting',
  })
  if (waitlistError) {
    console.error('waitlist insert (bot) falhou', waitlistError)
  } else {
    await trackWaitlistPatientAddedByBot(accountId, {
      workspace_id: effect.workspace_id,
      account_id: accountId,
    })
  }
}
