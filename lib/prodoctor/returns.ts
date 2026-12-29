import { fromProdoctorDate, prodoctorRequest, ProdoctorValidationError, toProdoctorDate } from '@/lib/prodoctor/client'
import type { ProdoctorConnection } from '@/lib/prodoctor/connection'

// Leituras do ProDoctor para o lembrete de retorno. Só leitura, e só o necessário:
// CPF, endereço, convênio e procedimento são descartados aqui.

interface Telefone { numero?: string | null }
interface PacientePayload {
  codigo?: number | null
  nome?: string | null
  dataNascimento?: string | null
  estadoRegistro?: number | null
  envioMensagemConfirmacao?: number | null
  telefone1?: Telefone | null
  telefone2?: Telefone | null
  telefone3?: Telefone | null
  telefone4?: Telefone | null
}

const CAMPO_NOME = 0
const INATIVO = 1
const NAO_ACEITA_MENSAGENS = 2

export interface ProdoctorPatientOption {
  codigo: number
  nome: string
  birthDate: string | null
}

export async function searchProdoctorPatientsByName(conn: ProdoctorConnection, termo: string): Promise<ProdoctorPatientOption[]> {
  const payload = await prodoctorRequest<{ pacientes?: PacientePayload[] | null } | null>(
    conn, 'POST', '/api/v1/Pacientes', { termo, campo: CAMPO_NOME, somenteAtivos: true, pagina: 1, quantidade: 20 },
  )
  return (payload?.pacientes ?? [])
    .filter((p) => typeof p.codigo === 'number' && !!p.nome?.trim())
    .map((p) => ({
      codigo: p.codigo as number,
      nome: p.nome!.trim(),
      birthDate: p.dataNascimento ? fromProdoctorDate(p.dataNascimento) : null,
    }))
}

export interface ProdoctorPatientContact {
  nome: string
  /** Celular primeiro (11 dígitos); null sem telefone. */
  phone: string | null
  /** Inativo, ou marcou no ProDoctor que não aceita mensagens. */
  blocked: boolean
}

export async function getProdoctorPatientContact(conn: ProdoctorConnection, codigo: number): Promise<ProdoctorPatientContact> {
  const payload = await prodoctorRequest<{ paciente?: PacientePayload | null } | null>(
    conn, 'GET', `/api/v1/Pacientes/Detalhar/${codigo}`,
  )
  const p = payload?.paciente
  if (!p || p.codigo !== codigo) throw new ProdoctorValidationError('Resposta do paciente do ProDoctor não reconhecida.')
  const phones = [p.telefone1, p.telefone2, p.telefone3, p.telefone4]
    .map((t) => (t?.numero ?? '').replace(/\D/g, ''))
    .filter((n) => n.length >= 10)
  return {
    nome: (p.nome ?? '').trim(),
    phone: phones.find((n) => n.length === 11) ?? phones[0] ?? null,
    blocked: p.estadoRegistro === INATIVO || p.envioMensagemConfirmacao === NAO_ACEITA_MENSAGENS,
  }
}

/**
 * O paciente tem (ou já teve) consulta com este médico no período? Falta não
 * conta. Resposta não reconhecida lança: "não sei" nunca vira "não tem".
 */
export async function hasProdoctorAppointment(
  conn: ProdoctorConnection, codigo: number, from: string, to: string,
): Promise<boolean> {
  const payload = await prodoctorRequest<{
    agendamentos?: {
      usuario?: { codigo?: number | null } | null
      paciente?: { codigo?: number | null } | null
      estadoAgendaConsulta?: { faltou?: boolean | null } | null
    }[] | null
  } | null>(conn, 'POST', '/api/v1/Agenda/Buscar', {
    quantidade: 5000,
    periodo: { dataInicial: toProdoctorDate(from), dataFinal: toProdoctorDate(to) },
    paciente: { codigo },
    localProDoctor: { codigo: conn.localCodigo },
  })
  if (!Array.isArray(payload?.agendamentos)) {
    throw new ProdoctorValidationError('Resposta da busca de consultas do ProDoctor não reconhecida.')
  }
  return payload.agendamentos.some(
    (a) =>
      (a.paciente?.codigo == null || a.paciente.codigo === codigo) &&
      (a.usuario?.codigo == null || a.usuario.codigo === conn.usuarioCodigo) &&
      a.estadoAgendaConsulta?.faltou !== true,
  )
}
