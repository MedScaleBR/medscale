// Leitura da agenda do dia no ProDoctor (Agenda/Listar). Só leitura.
// Swagger (lido em 16/12/2026): payload.diaAgendaConsulta.agendamentos[] com
// hora, paciente { codigo, nome }, livre, bloqueado, estadoAgendaConsulta e
// origem. Não há status de desmarcado, duração nem id próprio do agendamento.
// LGPD: daqui só saem nome, código e horário — telefones, e-mail, convênio,
// procedimento e complemento são descartados na leitura.

import {
  ProdoctorValidationError,
  fromProdoctorDate,
  prodoctorRequest,
  toProdoctorDate,
} from '@/lib/prodoctor/client'
import type { ProdoctorConnection } from '@/lib/prodoctor/connection'
import { saoPauloSlotStart } from '@/lib/prodoctor/slots'

export interface ProdoctorAgendaItem {
  startsAt: string // ISO, montado com o offset de São Paulo
  pacienteCodigo: number | null
  pacienteNome: string
}

interface ListarItem {
  hora?: string | null
  paciente?: { codigo?: number | string | null; nome?: string | null } | null
  descricaoPaciente?: string | null
}

interface ListarPayload {
  diaAgendaConsulta?: {
    usuario?: { codigo?: number | null } | null
    localProDoctor?: { codigo?: number | null } | null
    data?: string | null
    agendamentos?: ListarItem[] | null
  } | null
}

/** Sem acento, minúsculas, espaços colapsados. */
export function normalizeAgendaName(name: string): string {
  return name.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()
}

/** Código do paciente: pode vir como número ou texto. Inválido = null. */
export function normalizePacienteCodigo(raw: unknown): number | null {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() ? Number(raw.trim()) : NaN
  return Number.isInteger(n) && n > 0 ? n : null
}

/** Chave do paciente no evento: o código ou, sem cadastro, o nome normalizado. */
export function pacienteChave(item: Pick<ProdoctorAgendaItem, 'pacienteCodigo' | 'pacienteNome'>): string {
  return item.pacienteCodigo !== null ? String(item.pacienteCodigo) : 'nome:' + normalizeAgendaName(item.pacienteNome)
}

const unrecognized = (why: string) => new ProdoctorValidationError(`Resposta da agenda do ProDoctor não reconhecida (${why}).`)

/**
 * As consultas de um dia ('AAAA-MM-DD', São Paulo). Lança em qualquer resposta
 * que não seja uma lista reconhecida: sem diaAgendaConsulta ou sem a lista é
 * erro, nunca "dia vazio" (um dia vazio apagaria eventos e poderia cancelar espelhos).
 */
export async function listProdoctorDay(conn: ProdoctorConnection, day: string): Promise<ProdoctorAgendaItem[]> {
  const payload = await prodoctorRequest<ListarPayload | null>(conn, 'POST', '/api/v1/Agenda/Listar', {
    usuario: { codigo: conn.usuarioCodigo },
    localProDoctor: { codigo: conn.localCodigo },
    data: toProdoctorDate(day),
  })
  const dia = payload?.diaAgendaConsulta
  if (!dia) throw unrecognized('sem diaAgendaConsulta')
  if (!Array.isArray(dia.agendamentos)) throw unrecognized('sem a lista de agendamentos')
  // A resposta inteira é de outro dia, local ou médico: não é a agenda pedida.
  if (dia.data && fromProdoctorDate(dia.data) !== day) throw unrecognized('outro dia')
  if (dia.localProDoctor?.codigo != null && dia.localProDoctor.codigo !== conn.localCodigo) throw unrecognized('outro local')
  if (dia.usuario?.codigo != null && dia.usuario.codigo !== conn.usuarioCodigo) throw unrecognized('outro médico')

  const seen = new Set<string>()
  const items: ProdoctorAgendaItem[] = []
  for (const it of dia.agendamentos) {
    // Sem paciente = horário livre (ou bloqueado). Não há status de desmarcado
    // no swagger; qualquer estado conta como consulta ativa.
    if (!it?.paciente) continue
    const hm = typeof it.hora === 'string' ? it.hora.trim().slice(0, 5) : ''
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(hm)) continue
    const pacienteCodigo = normalizePacienteCodigo(it.paciente.codigo)
    const nome = (it.paciente.nome ?? it.descricaoPaciente ?? '').trim()
    if (pacienteCodigo === null && !nome) continue
    const item: ProdoctorAgendaItem = {
      startsAt: new Date(saoPauloSlotStart(day, hm).getTime()).toISOString(),
      pacienteCodigo,
      pacienteNome: nome || 'Paciente do ProDoctor',
    }
    const key = item.startsAt + '|' + pacienteChave(item)
    if (seen.has(key)) continue
    seen.add(key)
    items.push(item)
  }
  return items
}
