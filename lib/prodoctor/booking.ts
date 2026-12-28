import type { SupabaseClient } from '@supabase/supabase-js'
import type { AppointmentModality, Database } from '@/types/database'
import {
  ProdoctorValidationError,
  prodoctorErrorText,
  prodoctorRequest,
  toProdoctorDate,
} from '@/lib/prodoctor/client'
import { recordProdoctorResult, type ProdoctorConnection } from '@/lib/prodoctor/connection'
import {
  findOrCreateProdoctorPatient,
  prodoctorPhoneNumber,
  type ProdoctorPatientInput,
} from '@/lib/prodoctor/patients'
import { invalidateProdoctorSlots, isProdoctorSlotFree, saoPauloDayAndTime } from '@/lib/prodoctor/slots'

type SupabaseAdmin = SupabaseClient<Database>

// Regra de segurança deste módulo: a Clara só diz "marcado" com ok:true, e ok:true
// só sai quando o ProDoctor devolve payload.agendamento. Qualquer dúvida vira needs_team.

/** Quem marcou: vai no complemento do agendamento no ProDoctor. */
export type ProdoctorBookingOrigin = 'clara' | 'painel'

const COMPLEMENTO: Record<ProdoctorBookingOrigin, string> = {
  clara: 'Agendado pela Clara (MedScale)',
  painel: 'Agendado pelo painel (MedScale)',
}

export type ProdoctorBookResult =
  // teleconsultaConfirmada só vem na teleconsulta; false = marcado, mas o
  // ProDoctor não confirmou a modalidade (a equipe precisa conferir).
  | { ok: true; pacienteCodigo: number; teleconsultaConfirmada?: boolean }
  | { ok: false; reason: 'slot_taken' }
  | { ok: false; reason: 'needs_team'; detail: string } // texto pt-BR para a equipe

/** mismatch: a API respondeu, mas o horário está com outro paciente (ou vazio) — não é falha da conexão. */
export type ProdoctorCancelResult = { ok: true } | { ok: false; detail: string; mismatch?: true }

const CANCEL_MISMATCH = 'No ProDoctor, esse horário está com outro paciente (ou vazio).'

// Só estes dois alertas são suprimidos. Feriado, limite de consultas, carteirinha
// vencida, paciente inativo e bloqueio de retorno voltam como needs_team.
const ALERTAS_SUPRIMIDOS = {
  suprimirAlertaMensagemEnviadaConfirmada: true,
  suprimirAlertaAlteracao: true,
}

// Swagger, AgendamentoIDRequest: identifica o agendamento por local + usuário + data + hora.
interface AgendamentoId {
  localProDoctor: { codigo: number }
  usuario: { codigo: number }
  data: string // DD/MM/AAAA
  hora: string // HH:mm
}

interface AgendamentoResp {
  paciente?: { codigo?: number | null } | null
  teleconsulta?: { id?: string | null } | null
  tipoAgendamento?: { teleconsulta?: boolean | null } | null
}

export function agendamentoId(localCodigo: number, usuarioCodigo: number, start: Date): AgendamentoId {
  const { day, hm } = saoPauloDayAndTime(start)
  return {
    localProDoctor: { codigo: localCodigo },
    usuario: { codigo: usuarioCodigo },
    data: toProdoctorDate(day),
    hora: hm,
  }
}

/** Corpo de Agenda/Inserir (e base do Alterar). Exportado para o smoke test usar o mesmo formato. */
export function buildAgendamentoBody(
  conn: Pick<ProdoctorConnection, 'localCodigo' | 'usuarioCodigo'>,
  input: {
    start: Date
    patient: Pick<ProdoctorPatientInput, 'phone' | 'email'>
    convenioCodigo: number
    tipo: 'consulta' | 'retorno'
    reason: string | null
    origin?: ProdoctorBookingOrigin
    modalidade?: AppointmentModality
  },
  pacienteCodigo: number,
) {
  const id = agendamentoId(conn.localCodigo, conn.usuarioCodigo, input.start)
  const telefone = prodoctorPhoneNumber(input.patient.phone)
  const teleconsulta = input.modalidade === 'teleconsulta'
  const agendamento = {
    ...id,
    paciente: { codigo: pacienteCodigo },
    convenio: { codigo: input.convenioCodigo },
    tipoAgendamento: {
      ...(input.tipo === 'retorno' ? { retorno: true } : { consulta: true }),
      ...(teleconsulta ? { teleconsulta: true } : {}),
    },
    telefone: telefone ? { numero: telefone } : undefined,
    email: input.patient.email || undefined,
    // Na teleconsulta é o ProDoctor que envia o link: não silencia a mensagem de lá.
    naoEnviarMsgConfirmacao: !teleconsulta,
    complemento: COMPLEMENTO[input.origin ?? 'clara'] + (input.reason ? ' — ' + input.reason : ''),
  }
  return { agendamento, agendamentoAlertas: ALERTAS_SUPRIMIDOS }
}

/** Swagger: resposta de Agenda/Detalhar traz payload.agendamento (nulo quando não há agendamento). */
async function detalhar(
  creds: Pick<ProdoctorConnection, 'apiKey' | 'apiPassword'>,
  id: AgendamentoId,
): Promise<AgendamentoResp | null> {
  const payload = await prodoctorRequest<{ agendamento?: AgendamentoResp | null } | null>(
    creds, 'POST', '/api/v1/Agenda/Detalhar', id,
  )
  return payload?.agendamento ?? null
}

function pacienteCodigoOf(ag: AgendamentoResp | null | undefined): number | null {
  const c = ag?.paciente?.codigo
  return typeof c === 'number' && c > 0 ? c : null
}

function isTeleconsulta(ag: AgendamentoResp | null | undefined): boolean {
  return !!ag?.teleconsulta?.id || ag?.tipoAgendamento?.teleconsulta === true
}

function alertsText(err: ProdoctorValidationError): string {
  return err.alerts.map(a => a.mensagem || a.titulo).filter(Boolean).join('; ') || err.message
}

/**
 * Marca a consulta no ProDoctor. Nunca lança; sempre registra o resultado e
 * descarta o cache de horários.
 */
export async function bookOnProdoctor(
  supabase: SupabaseAdmin,
  conn: ProdoctorConnection,
  input: {
    start: Date
    patient: ProdoctorPatientInput
    convenioCodigo: number
    tipo: 'consulta' | 'retorno'
    reason: string | null
    /** Padrão: Clara. */
    origin?: ProdoctorBookingOrigin
    /** Ausente = presencial, como sempre foi. Teleconsulta exige o e-mail do paciente. */
    modalidade?: AppointmentModality
  },
): Promise<ProdoctorBookResult> {
  if (input.modalidade === 'teleconsulta' && !input.patient.email?.trim()) {
    return { ok: false, reason: 'needs_team', detail: 'Teleconsulta sem o e-mail do paciente.' }
  }
  let failure: unknown | null = null
  try {
    if (!(await isProdoctorSlotFree(conn, input.start))) return { ok: false, reason: 'slot_taken' }

    const found = await findOrCreateProdoctorPatient(supabase, conn, input.patient, input.convenioCodigo)
    if (found.kind === 'ambiguous') {
      return { ok: false, reason: 'needs_team', detail: 'Paciente com cadastro duplicado no ProDoctor' }
    }
    const pacienteCodigo = found.codigo

    const id = agendamentoId(conn.localCodigo, conn.usuarioCodigo, input.start)

    // "Agendamento vazio" aparece como livre e não aceita Inserir: precisa de Alterar.
    let existente: AgendamentoResp | null
    try {
      existente = await detalhar(conn, id)
    } catch (err) {
      // Recusa sem alertas = horário sem agendamento. Inserir continua seguro:
      // segundo o swagger, ele mesmo dá erro se houver vazio no horário.
      if (err instanceof ProdoctorValidationError && err.alerts.length === 0) existente = null
      else throw err
    }
    // Já tem paciente no horário: nunca sobrescreve.
    if (existente && pacienteCodigoOf(existente) !== null) return { ok: false, reason: 'slot_taken' }

    const body = buildAgendamentoBody(conn, input, pacienteCodigo)

    // Swagger: Inserir e Alterar respondem PDResponseAgendamentoAgendaInsertViewModel (payload.agendamento).
    const payload = existente
      ? await prodoctorRequest<{ agendamento?: AgendamentoResp | null } | null>(
          conn, 'PUT', '/api/v1/Agenda/Alterar',
          { ...body, agendamentoOrigem: id },
        )
      : await prodoctorRequest<{ agendamento?: AgendamentoResp | null } | null>(
          conn, 'POST', '/api/v1/Agenda/Inserir',
          body,
        )

    const criado = payload?.agendamento
    if (!criado) {
      failure = new ProdoctorValidationError('ProDoctor não confirmou o agendamento')
      return { ok: false, reason: 'needs_team', detail: 'O ProDoctor não confirmou o agendamento.' }
    }
    const devolvido = pacienteCodigoOf(criado)
    if (devolvido !== null && devolvido !== pacienteCodigo) {
      failure = new ProdoctorValidationError('ProDoctor devolveu o agendamento com outro paciente')
      return { ok: false, reason: 'needs_team', detail: 'O ProDoctor devolveu o agendamento com outro paciente.' }
    }
    if (input.modalidade !== 'teleconsulta') return { ok: true, pacienteCodigo }
    // A consulta já existe: falhar aqui só deixa a modalidade sem confirmação.
    const teleconsultaConfirmada = isTeleconsulta(criado) || isTeleconsulta(await detalhar(conn, id).catch(() => null))
    return { ok: true, pacienteCodigo, teleconsultaConfirmada }
  } catch (err) {
    failure = err
    const detail = err instanceof ProdoctorValidationError && err.alerts.length > 0
      ? alertsText(err)
      : prodoctorErrorText(err)
    return { ok: false, reason: 'needs_team', detail }
  } finally {
    await recordProdoctorResult(supabase, conn.workspaceId, failure)
    await invalidateProdoctorSlots(supabase, conn.workspaceId)
  }
}

/**
 * Desmarca no ProDoctor só se o horário estiver com o mesmo paciente
 * (o ProDoctor identifica a consulta apenas por local + médico + data + hora). Nunca lança.
 */
export async function cancelOnProdoctor(
  conn: Pick<ProdoctorConnection, 'apiKey' | 'apiPassword'>,
  appt: { localCodigo: number; usuarioCodigo: number; pacienteCodigo: number; start: Date },
): Promise<ProdoctorCancelResult> {
  try {
    const id = agendamentoId(appt.localCodigo, appt.usuarioCodigo, appt.start)
    const existente = await detalhar(conn, id)
    if (pacienteCodigoOf(existente) !== appt.pacienteCodigo) return { ok: false, mismatch: true, detail: CANCEL_MISMATCH }
    await prodoctorRequest<unknown>(conn, 'PATCH', '/api/v1/Agenda/Desmarcar', id)
    return { ok: true }
  } catch (err) {
    return { ok: false, detail: prodoctorErrorText(err) }
  }
}
