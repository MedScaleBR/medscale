import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database, PatientSex } from '@/types/database'
import { normalizeBrazilianPhone } from '@/lib/phone'
import { listSexos } from '@/lib/prodoctor/catalog'
import { fromProdoctorDate, prodoctorRequest, ProdoctorValidationError, toProdoctorDate } from '@/lib/prodoctor/client'
import type { ProdoctorConnection } from '@/lib/prodoctor/connection'

type SupabaseAdmin = SupabaseClient<Database>

// Swagger, enum CampoBuscaPaciente: 0 = Nome, 1 = CPF, 2 = Telefone.
const CAMPO_CPF = 1
const CAMPO_TELEFONE = 2

// O tipo "celular" de /Dominios/TiposTelefone não tem código fixo documentado
// (a lista é por clínica) e TelefoneRequest.tipoTelefone é opcional no swagger;
// por isso o telefone é enviado sem tipoTelefone.

export interface ProdoctorPatientInput {
  /** null: sem cadastro próprio na MedScale (ex.: telefone de outra pessoa). Não lê nem grava prodoctor_patients. */
  patientId: string | null
  fullName: string
  birthDate: string // AAAA-MM-DD
  /** Deduzido do nome pela Clara ou escolhido pela equipe. O ProDoctor recusa cadastro novo sem ele. */
  sex: PatientSex | null
  /** Chamado só se `sex` faltar e o paciente precisar de cadastro novo. */
  inferSex?: () => Promise<PatientSex | null>
  phone: string // como guardado em patients.phone
  cpf: string | null
  email: string | null
}

export type FindPatientResult = { kind: 'found' | 'created'; codigo: number } | { kind: 'ambiguous' }

interface PacienteItem {
  codigo?: number | null
  nome?: string | null
  cpf?: string | null
  dataNascimento?: string | null
}

/** Telefone no formato do ProDoctor: DDD + número, sem o 55 ('' se vazio). */
export function prodoctorPhoneNumber(phone: string): string {
  const full = normalizeBrazilianPhone(phone)
  return full ? full.slice(2) : phone.replace(/\D/g, '')
}

/** Sem acento, minúsculas, espaços colapsados. */
function normalizeName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

const SEXO_NOMES: Record<PatientSex, readonly string[]> = {
  feminino: ['feminino', 'fem', 'f'],
  masculino: ['masculino', 'masc', 'm'],
}

/** Código do sexo na lista da clínica. O código não é fixo na documentação: acha pelo nome. */
async function sexoCodigo(conn: ProdoctorConnection, sex: PatientSex): Promise<number> {
  const item = (await listSexos(conn)).find(s => SEXO_NOMES[sex].includes(normalizeName(s.nome).replace(/\.$/, '')))
  if (!item) throw new ProdoctorValidationError('O sexo informado não existe na lista do ProDoctor')
  return item.codigo
}

async function search(conn: ProdoctorConnection, termo: string, campo: number): Promise<PacienteItem[]> {
  const payload = await prodoctorRequest<{ pacientes?: PacienteItem[] | null } | null>(
    conn, 'POST', '/api/v1/Pacientes', { termo, campo, somenteAtivos: true, pagina: 1, quantidade: 50 },
  )
  return (payload?.pacientes ?? []).filter(p => typeof p.codigo === 'number')
}

/**
 * Grava o vínculo junto com o nome normalizado e o nascimento usados, para só
 * reaproveitá-lo quando a mesma pessoa voltar. Falha só é registrada (sem dados do paciente).
 */
async function saveLink(supabase: SupabaseAdmin, conn: ProdoctorConnection, input: ProdoctorPatientInput, codigo: number) {
  if (input.patientId === null) return
  try {
    const { error } = await supabase
      .from('prodoctor_patients')
      .upsert(
        {
          workspace_id: conn.workspaceId,
          patient_id: input.patientId,
          paciente_codigo: codigo,
          nome_normalizado: normalizeName(input.fullName),
          data_nascimento: input.birthDate,
        },
        { onConflict: 'workspace_id,patient_id' },
      )
    if (error) console.error('[prodoctor] falha ao gravar vínculo do paciente')
  } catch {
    console.error('[prodoctor] falha ao gravar vínculo do paciente')
  }
}

/**
 * Resolve o código do paciente no ProDoctor sem nunca arriscar o prontuário
 * errado: telefone sozinho não basta (mãe/filho), exige nome e nascimento iguais.
 */
export async function findOrCreateProdoctorPatient(
  supabase: SupabaseAdmin,
  conn: ProdoctorConnection,
  input: ProdoctorPatientInput,
  /** Convênio da consulta (ou o "particular"): vira o padrão de um cadastro novo. */
  convenioCodigo: number,
): Promise<FindPatientResult> {
  const { data: stored } = input.patientId === null
    ? { data: null }
    : await supabase
        .from('prodoctor_patients')
        .select('paciente_codigo, nome_normalizado, data_nascimento')
        .eq('workspace_id', conn.workspaceId)
        .eq('patient_id', input.patientId)
        .maybeSingle()
  // MedScale tem um paciente por telefone: se a mãe marcou antes e agora é o
  // filho, o vínculo aponta para o prontuário da mãe. Só reaproveita quando
  // nome e nascimento guardados batem com os de agora; senão refaz a busca.
  if (
    stored?.paciente_codigo != null &&
    !!stored.nome_normalizado &&
    stored.nome_normalizado === normalizeName(input.fullName) &&
    stored.data_nascimento === input.birthDate
  ) {
    return { kind: 'found', codigo: stored.paciente_codigo }
  }

  const cpf = input.cpf?.replace(/\D/g, '') ?? ''
  if (cpf.length === 11) {
    // `termo` é busca parcial: só vale o resultado com CPF exatamente igual.
    const byCpf = (await search(conn, cpf, CAMPO_CPF))
      .filter(p => (p.cpf ?? '').replace(/\D/g, '') === cpf)
    if (byCpf.length === 1) {
      const codigo = byCpf[0].codigo as number
      await saveLink(supabase, conn, input, codigo)
      return { kind: 'found', codigo }
    }
  }

  const local = prodoctorPhoneNumber(input.phone)
  if (local && normalizeName(input.fullName)) {
    const wantedName = normalizeName(input.fullName)
    const matches = (await search(conn, local, CAMPO_TELEFONE)).filter(p =>
      normalizeName(p.nome ?? '') === wantedName &&
      !!p.dataNascimento && fromProdoctorDate(p.dataNascimento) === input.birthDate,
    )
    if (matches.length > 1) return { kind: 'ambiguous' }
    if (matches.length === 1) {
      const codigo = matches[0].codigo as number
      await saveLink(supabase, conn, input, codigo)
      return { kind: 'found', codigo }
    }
  }

  const sex = input.sex ?? (await input.inferSex?.()) ?? null
  if (!sex) throw new ProdoctorValidationError('Falta o sexo do paciente para o cadastro no ProDoctor')
  const sexo = await sexoCodigo(conn, sex)

  const created = await prodoctorRequest<{ paciente?: { codigo?: number | null } | null } | null>(
    conn, 'POST', '/api/v1/Pacientes/Inserir',
    {
      // O swagger trata como opcional, mas a API real recusa o cadastro sem este
      // bloco. Tudo false: nenhum alerta é suprimido, eles voltam para a equipe.
      suprimirAlertas: {
        suprimirAlertaValidadeCarteirinha: false,
        suprimirAlertaNomeCivilDiferenteDoNome: false,
      },
      paciente: {
        nome: input.fullName,
        // Obrigatório na API real. Igual ao nome: não dispara o alerta de nome civil diferente.
        nomeCivil: input.fullName,
        dataNascimento: toProdoctorDate(input.birthDate),
        sexo: { codigo: sexo },
        // A tela do ProDoctor preenche sozinha; pela API é obrigatório enviar.
        registroConvenio1: { convenio: { codigo: convenioCodigo }, padrao: true },
        cpf: cpf || undefined,
        correioEletronico: input.email || undefined,
        telefone1: local ? { numero: local } : undefined,
      },
    },
  )
  const codigo = created?.paciente?.codigo
  if (typeof codigo !== 'number') throw new Error('ProDoctor não devolveu o código do paciente cadastrado')
  await saveLink(supabase, conn, input, codigo)
  return { kind: 'created', codigo }
}
