// Marcar e cancelar no ProDoctor pela tela da equipe (/agenda e "Agendar
// consulta" da conversa). Regra: o ProDoctor confirma primeiro, a MedScale
// grava depois. Nada aqui pausa a Clara nem transfere conversa: no painel já há
// uma pessoa vendo o erro. LGPD: logs só com ids e o tipo do resultado.

import type { SupabaseClient } from '@supabase/supabase-js'
import { format } from 'date-fns'
import { TZDate } from '@date-fns/tz'
import type { Database, PatientSex } from '@/types/database'
import { parseSex } from '@/lib/bot/security'
import { ProdoctorValidationError } from '@/lib/prodoctor/client'
import {
  loadProdoctorInsurerMap,
  recordProdoctorResult,
  type ProdoctorConnection,
} from '@/lib/prodoctor/connection'
import { bookOnProdoctor, cancelOnProdoctor } from '@/lib/prodoctor/booking'
import { invalidateProdoctorSlots } from '@/lib/prodoctor/slots'
import { friendlyErrorMessage } from '@/lib/friendly-errors'
import { PLACEHOLDER_PATIENT_NAME } from '@/lib/bot/inbox'

type Supabase = SupabaseClient<Database>

const TZ = 'America/Sao_Paulo'

export const PRODOCTOR_UNAVAILABLE_SLOTS_ERROR =
  'Não foi possível consultar a agenda do ProDoctor agora. Tente de novo ou marque direto por lá.'
export const PRODOCTOR_UNAVAILABLE_BOOK_ERROR =
  'Não foi possível acessar o ProDoctor agora. Tente de novo ou marque direto por lá.'
export const PRODOCTOR_UNAVAILABLE_CANCEL_ERROR = 'Não foi possível acessar o ProDoctor. Cancele direto por lá.'
export const PRODOCTOR_SLOT_TAKEN_ERROR = 'Este horário acabou de ser ocupado no ProDoctor. Escolha outro.'
export const PRODOCTOR_NO_INSURER_ERROR =
  'Este convênio não está ligado a um convênio do ProDoctor. Ajuste em Configurações → ProDoctor.'
export const PRODOCTOR_AMBIGUOUS_INSURER_ERROR =
  'Este convênio tem o nome repetido no cadastro de Convênios. Ajuste o nome antes de marcar no ProDoctor.'
export const PRODOCTOR_NO_PARTICULAR_ERROR =
  'Esta unidade não tem o convênio particular ligado ao ProDoctor. Ajuste em Configurações → ProDoctor.'
export const PRODOCTOR_MIRROR_UNDONE_ERROR = 'Não foi possível salvar a consulta. Nada ficou marcado.'
export const PRODOCTOR_MIRROR_STUCK_ERROR =
  'A consulta ficou marcada no ProDoctor, mas não apareceu aqui. Confira a agenda de lá.'
export const PRODOCTOR_CANCEL_MISMATCH_QUESTION =
  'No ProDoctor, esse horário está vazio ou com outro paciente. Cancelar só aqui na MedScale?'
export const PRODOCTOR_CANCEL_FAILED_ERROR =
  'Não foi possível cancelar no ProDoctor agora. A consulta continua marcada. Tente de novo ou cancele direto por lá.'

const NEEDS_TEAM_HINT = 'Confira a agenda de lá antes de tentar de novo.'

/**
 * Mensagem de needs_team para a tela. O detalhe vem do ProDoctor e pode ter
 * termo técnico que a tela esconderia (friendlyErrorMessage): nesse caso sai
 * sem o detalhe, mas a orientação de conferir a agenda fica sempre — num tempo
 * esgotado o ProDoctor pode ter marcado mesmo sem responder.
 */
export function needsTeamMessage(detail: string): string {
  const clean = detail.trim().replace(/[.\s]+$/, '')
  if (clean) {
    const full = `Não foi possível confirmar no ProDoctor: ${clean}. ${NEEDS_TEAM_HINT}`
    if (friendlyErrorMessage(full, '') === full) return full
  }
  return `Não foi possível confirmar no ProDoctor. ${NEEDS_TEAM_HINT}`
}

// ---------------------------------------------------------------- validação

/** Sem acento, minúsculas, espaços colapsados (mesma regra de patients.ts). */
export function normalizePersonName(name: string): string {
  return name.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()
}

function isFullName(name: string): boolean {
  const trimmed = name.trim()
  if (!trimmed || normalizePersonName(trimmed) === normalizePersonName(PLACEHOLDER_PATIENT_NAME)) return false
  return trimmed.split(/\s+/).length >= 2
}

/** 'AAAA-MM-DD' de uma data que existe no calendário. */
function isRealDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const [y, m, d] = value.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d && y >= 1900
}

/** Hoje no fuso de São Paulo, 'AAAA-MM-DD'. */
export function saoPauloToday(now: Date): string {
  return format(new TZDate(now, TZ), 'yyyy-MM-dd')
}

/**
 * Confere o que o ProDoctor exige antes de chamar a API. null = ok; senão a
 * mensagem com o que falta.
 */
export function validatePanelBooking(
  input: { patientName: unknown; birthDate: unknown; sex: unknown; scheduledAt: unknown },
  now: Date,
): string | null {
  const missing: string[] = []
  const name = typeof input.patientName === 'string' ? input.patientName : ''
  if (!isFullName(name)) missing.push('o nome completo do paciente (nome e sobrenome)')
  const birth = typeof input.birthDate === 'string' ? input.birthDate : ''
  if (!isRealDate(birth) || birth > saoPauloToday(now)) missing.push('a data de nascimento')
  if (!parseSex(input.sex)) missing.push('o sexo')
  const start = typeof input.scheduledAt === 'string' ? new Date(input.scheduledAt) : null
  if (!start || Number.isNaN(start.getTime()) || start.getTime() <= now.getTime()) missing.push('um horário futuro')
  if (missing.length === 0) return null
  const list = missing.length === 1 ? missing[0] : `${missing.slice(0, -1).join(', ')} e ${missing.at(-1)}`
  return `Informe ${list} para marcar no ProDoctor.`
}

// ---------------------------------------------------------------- convênio

/**
 * Código do convênio no ProDoctor. Particular usa o da conexão; convênio usa o
 * mapa da unidade. Sem o módulo de faturamento o corpo só traz o nome: acha o
 * convênio pelo nome exato dentro da account. Nunca escolhe por aproximação.
 */
export async function resolvePanelConvenio(
  supabase: Supabase,
  admin: Supabase,
  conn: ProdoctorConnection,
  input: { accountId: string; insurerId: string | null; healthPlan: string | null },
): Promise<{ ok: true; codigo: number } | { ok: false; error: string }> {
  if (!input.insurerId && !input.healthPlan) {
    if (conn.particularConvenioCodigo == null) return { ok: false, error: PRODOCTOR_NO_PARTICULAR_ERROR }
    return { ok: true, codigo: conn.particularConvenioCodigo }
  }

  let insurerId = input.insurerId
  if (!insurerId) {
    const { data, error } = await supabase
      .from('health_insurers')
      .select('id')
      .eq('account_id', input.accountId)
      .eq('name', input.healthPlan!)
      .eq('is_active', true)
    if (error) return { ok: false, error: PRODOCTOR_NO_INSURER_ERROR }
    if ((data ?? []).length > 1) return { ok: false, error: PRODOCTOR_AMBIGUOUS_INSURER_ERROR }
    insurerId = data?.[0]?.id ?? null
    if (!insurerId) return { ok: false, error: PRODOCTOR_NO_INSURER_ERROR }
  }

  const map = await loadProdoctorInsurerMap(admin, conn.workspaceId).catch(() => new Map<string, number>())
  const codigo = map.get(insurerId)
  if (codigo == null) return { ok: false, error: PRODOCTOR_NO_INSURER_ERROR }
  return { ok: true, codigo }
}

// ---------------------------------------------------------------- paciente

export interface PanelPatient {
  /** null: o telefone é de outro cadastro; a consulta fica só com nome e telefone em texto. */
  patientId: string | null
  cpf: string | null
  email: string | null
}

interface PatientRow {
  id: string
  full_name: string
  birth_date: string | null
  cpf: string | null
  email: string | null
}

const PATIENT_COLUMNS = 'id, full_name, birth_date, cpf, email'

/**
 * Cadastro da MedScale usado na marcação. patients é único por (account, telefone):
 * mãe e filho dividem o registro. Só reaproveita quando é a mesma pessoa (mesmo
 * nome e nascimento vazio ou igual); senão não mexe no cadastro e não manda CPF
 * nem e-mail dele, que são de outra pessoa.
 */
export async function resolvePanelPatient(
  supabase: Supabase,
  input: { accountId: string; patientId: string | null; fullName: string; phone: string; birthDate: string; sex: PatientSex },
): Promise<{ ok: true; patient: PanelPatient } | { ok: false; error: string }> {
  const result = await findPanelPatient(supabase, input)
  if (result.ok && result.patient.patientId) {
    const { error } = await supabase
      .from('patients')
      .update({ sex: input.sex })
      .eq('id', result.patient.patientId)
      .eq('account_id', input.accountId)
    if (error) console.error(`[prodoctor] painel: falha ao gravar sexo patient=${result.patient.patientId}`)
  }
  return result
}

async function findPanelPatient(
  supabase: Supabase,
  input: { accountId: string; patientId: string | null; fullName: string; phone: string; birthDate: string },
): Promise<{ ok: true; patient: PanelPatient } | { ok: false; error: string }> {
  const decide = async (row: PatientRow): Promise<PanelPatient> => {
    // Nome provisório da Clara ('Paciente') = ainda sem nome: é o mesmo contato.
    const placeholder =
      !row.full_name?.trim() ||
      normalizePersonName(row.full_name) === normalizePersonName(PLACEHOLDER_PATIENT_NAME)
    const sameName = placeholder || normalizePersonName(row.full_name) === normalizePersonName(input.fullName)
    const sameBirth = !row.birth_date || row.birth_date === input.birthDate
    if (!sameName || !sameBirth) return { patientId: null, cpf: null, email: null }

    const patch: Database['public']['Tables']['patients']['Update'] = {}
    if (!row.birth_date) patch.birth_date = input.birthDate
    if (placeholder) patch.full_name = input.fullName.trim()
    if (Object.keys(patch).length > 0) {
      const { error } = await supabase.from('patients').update(patch).eq('id', row.id).eq('account_id', input.accountId)
      if (error) console.error(`[prodoctor] painel: falha ao completar cadastro patient=${row.id}`)
    }
    return { patientId: row.id, cpf: row.cpf, email: row.email }
  }

  if (input.patientId) {
    const { data } = await supabase
      .from('patients')
      .select(PATIENT_COLUMNS)
      .eq('id', input.patientId)
      .eq('account_id', input.accountId)
      .maybeSingle()
    if (!data) return { ok: false, error: 'O paciente informado não foi encontrado nesta conta.' }
    return { ok: true, patient: await decide(data as PatientRow) }
  }

  const byPhone = async () =>
    supabase
      .from('patients')
      .select(PATIENT_COLUMNS)
      .eq('account_id', input.accountId)
      .eq('phone', input.phone)
      .maybeSingle()

  const { data: existing } = await byPhone()
  if (existing) return { ok: true, patient: await decide(existing as PatientRow) }

  const { data: created, error } = await supabase
    .from('patients')
    .insert({
      account_id: input.accountId,
      full_name: input.fullName.trim(),
      phone: input.phone,
      birth_date: input.birthDate,
    })
    .select(PATIENT_COLUMNS)
    .single()
  if (created) {
    const row = created as PatientRow
    return { ok: true, patient: { patientId: row.id, cpf: row.cpf, email: row.email } }
  }
  // Corrida com outro cadastro do mesmo telefone: relê e aplica a mesma regra.
  const { data: raced } = await byPhone()
  if (raced) return { ok: true, patient: await decide(raced as PatientRow) }
  console.error('[prodoctor] painel: falha ao criar paciente', { code: (error as { code?: string } | null)?.code })
  return { ok: false, error: 'Não foi possível salvar o cadastro do paciente. Tente novamente.' }
}

// ---------------------------------------------------------------- marcar

export interface PanelProdoctorCodes {
  prodoctor_local_codigo: number
  prodoctor_usuario_codigo: number
  prodoctor_paciente_codigo: number
}

export type PanelBookResult<Row> =
  | { ok: true; row: Row }
  | { ok: false; status: number; error: string }

/**
 * Marca no ProDoctor e, só se lá confirmar, grava o espelho (insertMirror).
 * Espelho falhou: tenta desfazer lá para não deixar horário ocupado sem
 * consulta aqui.
 */
export async function bookFromPanel<Row>(
  admin: Supabase,
  conn: ProdoctorConnection,
  input: {
    start: Date
    patient: { patientId: string | null; fullName: string; birthDate: string; sex: PatientSex; phone: string; cpf: string | null; email: string | null }
    convenioCodigo: number
    tipo: 'consulta' | 'retorno'
  },
  insertMirror: (codes: PanelProdoctorCodes) => Promise<{ data: Row | null; error: unknown }>,
): Promise<PanelBookResult<Row>> {
  const result = await bookOnProdoctor(admin, conn, {
    start: input.start,
    patient: input.patient,
    convenioCodigo: input.convenioCodigo,
    tipo: input.tipo,
    // Observações da consulta são internas: não vão para o ProDoctor.
    reason: null,
    origin: 'painel',
  })

  if (!result.ok) {
    console.warn(`[prodoctor] painel: marcação recusada workspace=${conn.workspaceId} motivo=${result.reason}`)
    if (result.reason === 'slot_taken') return { ok: false, status: 409, error: PRODOCTOR_SLOT_TAKEN_ERROR }
    return { ok: false, status: 422, error: needsTeamMessage(result.detail) }
  }

  const codes: PanelProdoctorCodes = {
    prodoctor_local_codigo: conn.localCodigo,
    prodoctor_usuario_codigo: conn.usuarioCodigo,
    prodoctor_paciente_codigo: result.pacienteCodigo,
  }
  let mirror: { data: Row | null; error: unknown }
  try {
    mirror = await insertMirror(codes)
  } catch (err) {
    mirror = { data: null, error: err }
  }
  if (!mirror.error && mirror.data) return { ok: true, row: mirror.data }

  const undo = await cancelOnProdoctor(conn, {
    localCodigo: conn.localCodigo,
    usuarioCodigo: conn.usuarioCodigo,
    pacienteCodigo: result.pacienteCodigo,
    start: input.start,
  })
  await invalidateProdoctorSlots(admin, conn.workspaceId)
  console.error(`[prodoctor] painel: espelho não gravado workspace=${conn.workspaceId} desfeito=${undo.ok}`)
  return { ok: false, status: 500, error: undo.ok ? PRODOCTOR_MIRROR_UNDONE_ERROR : PRODOCTOR_MIRROR_STUCK_ERROR }
}

// ---------------------------------------------------------------- cancelar

export type PanelCancelResult = 'cancelled' | 'mismatch' | 'failed'

/**
 * Desmarca no ProDoctor com os códigos guardados na consulta (os da conexão
 * podem ter mudado). mismatch não é falha da conexão: a API respondeu, só que
 * o horário está vazio ou com outro paciente.
 */
export async function cancelFromPanel(
  admin: Supabase,
  conn: ProdoctorConnection,
  appt: { id: string; localCodigo: number; usuarioCodigo: number; pacienteCodigo: number; start: Date },
): Promise<PanelCancelResult> {
  const result = await cancelOnProdoctor(conn, appt)
  const connectionOk = result.ok || result.mismatch === true
  await recordProdoctorResult(
    admin,
    conn.workspaceId,
    connectionOk ? null : new ProdoctorValidationError(result.ok ? '' : result.detail),
  )
  const outcome: PanelCancelResult = result.ok ? 'cancelled' : result.mismatch ? 'mismatch' : 'failed'
  if (result.ok) await invalidateProdoctorSlots(admin, conn.workspaceId)
  if (outcome !== 'cancelled') {
    console.warn(`[prodoctor] painel: cancelamento ${outcome} workspace=${conn.workspaceId} appointment=${appt.id}`)
  }
  return outcome
}
