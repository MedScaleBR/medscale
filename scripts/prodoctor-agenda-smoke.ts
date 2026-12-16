/**
 * Passo 0 da agenda do ProDoctor na /agenda: SÓ LEITURA contra um contrato REAL.
 * Roteiro e respostas: docs/prodoctor-smoke.md ("Agenda do dia").
 *
 *   npx tsx scripts/prodoctor-agenda-smoke.ts
 *
 * Variáveis (as mesmas do prodoctor-smoke.ts): PRODOCTOR_API_KEY,
 * PRODOCTOR_API_PASSWORD, PRODOCTOR_LOCAL, PRODOCTOR_USUARIO.
 * Opcionais: PRODOCTOR_DIA="AAAA-MM-DD" (padrão: hoje em São Paulo) e
 * PRODOCTOR_DETALHAR="HH:mm" (chama Agenda/Detalhar nesse horário do dia).
 *
 * Imprime a ESTRUTURA da resposta: nomes de campos, tipos, flags de estado e
 * contagens. Nomes, telefones, e-mails, documentos e textos livres saem
 * mascarados. Nunca escreve no ProDoctor nem no banco do MedScale.
 */
import { ProdoctorError, prodoctorErrorText, prodoctorRequest, toProdoctorDate } from '../lib/prodoctor/client'

const REQUIRED = ['PRODOCTOR_API_KEY', 'PRODOCTOR_API_PASSWORD', 'PRODOCTOR_LOCAL', 'PRODOCTOR_USUARIO'] as const
const missing = REQUIRED.filter(name => !process.env[name]?.trim())
if (missing.length > 0) {
  console.error('Faltam variáveis de ambiente: ' + missing.join(', '))
  console.error('Veja docs/prodoctor-smoke.md.')
  process.exit(1)
}

function code(name: string): number {
  const n = Number(process.env[name])
  if (!Number.isInteger(n) || n <= 0) {
    console.error(name + ' deve ser um código numérico inteiro positivo.')
    process.exit(1)
  }
  return n
}

const creds = { apiKey: process.env.PRODOCTOR_API_KEY as string, apiPassword: process.env.PRODOCTOR_API_PASSWORD as string }
const localCodigo = code('PRODOCTOR_LOCAL')
const usuarioCodigo = code('PRODOCTOR_USUARIO')
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date())
const day = process.env.PRODOCTOR_DIA?.trim() || today
if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
  console.error('PRODOCTOR_DIA deve estar no formato AAAA-MM-DD.')
  process.exit(1)
}
const detalharHora = process.env.PRODOCTOR_DETALHAR?.trim() || null

// Campos que podem ter dado pessoal ou texto livre: só o tipo aparece.
// Códigos (paciente, convênio, procedimento) também viram "<n>": servem para
// comparar, não precisam ser lidos.
const SAFE_STRING_KEYS = new Set(['hora', 'data', 'horaCompareceu', 'horaAtendimento', 'horaAtendido', 'horaSituacao1', 'horaSituacao2', 'horaChamada'])
const SAFE_SCALAR_PARENTS = new Set(['estadoAgendaConsulta', 'tipoAgendamento'])

/** Valor seguro de imprimir: booleanos e números de estado; o resto vira o tipo. */
function mask(value: unknown, key: string, parent: string): unknown {
  if (value === null) return null
  if (Array.isArray(value)) return value.map(v => mask(v, key, parent))
  if (typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, mask(v, k, key)]))
  }
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') {
    if (key === 'origem' || SAFE_SCALAR_PARENTS.has(parent)) return value
    return '<number>'
  }
  if (typeof value === 'string') {
    if (SAFE_STRING_KEYS.has(key)) return value
    return value.length === 0 ? '<string vazia>' : `<string ${value.length}>`
  }
  return `<${typeof value}>`
}

/** Caminhos de campo com o tipo visto, juntando todos os itens. */
function shape(value: unknown, path: string, out: Map<string, Set<string>>) {
  const type = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value
  if (!out.has(path)) out.set(path, new Set())
  out.get(path)!.add(type)
  if (Array.isArray(value)) value.forEach(v => shape(v, path + '[]', out))
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) shape(v, path ? `${path}.${k}` : k, out)
  }
}

function printShape(label: string, value: unknown) {
  const out = new Map<string, Set<string>>()
  shape(value, '', out)
  console.log(`\n--- Estrutura (${label}) ---`)
  for (const [path, types] of [...out.entries()].sort()) console.log(`${path || '(raiz)'}: ${[...types].sort().join(' | ')}`)
}

type Item = Record<string, unknown> & {
  hora?: string
  paciente?: { codigo?: unknown; nome?: unknown } | null
  livre?: boolean | null
  bloqueado?: boolean | null
  descricaoPaciente?: string | null
  estadoAgendaConsulta?: Record<string, unknown> | null
  origem?: number | null
}

async function main() {
  console.log(`Agenda/Listar — local ${localCodigo}, médico ${usuarioCodigo}, dia ${day}. Só leitura.`)
  let payload: { diaAgendaConsulta?: { agendamentos?: Item[] | null } | null } | null
  try {
    payload = await prodoctorRequest(creds, 'POST', '/api/v1/Agenda/Listar', {
      usuario: { codigo: usuarioCodigo },
      localProDoctor: { codigo: localCodigo },
      data: toProdoctorDate(day),
    })
  } catch (err) {
    // Pergunta 4: dia sem expediente pode vir como erro.
    const status = err instanceof ProdoctorError ? err.status : null
    console.log(`\nAgenda/Listar falhou (HTTP ${status ?? '-'}): ${prodoctorErrorText(err)}`)
    process.exit(2)
  }

  console.log(`\npayload nulo? ${payload == null}`)
  console.log(`diaAgendaConsulta nulo? ${payload?.diaAgendaConsulta == null}`)
  const items = payload?.diaAgendaConsulta?.agendamentos
  console.log(`agendamentos: ${items == null ? 'ausente/nulo' : `${items.length} item(ns)`}`)

  printShape('payload inteiro, valores omitidos', payload)

  if (items && items.length > 0) {
    const codigoTypes = new Set(items.map(i => (i.paciente == null ? 'sem paciente' : typeof i.paciente.codigo)))
    const counts = {
      comPaciente: items.filter(i => i.paciente != null).length,
      semPacienteComDescricao: items.filter(i => i.paciente == null && !!i.descricaoPaciente).length,
      livre: items.filter(i => i.livre === true).length,
      bloqueado: items.filter(i => i.bloqueado === true).length,
    }
    console.log('\n--- Contagens ---')
    console.log(counts)
    console.log('tipos de paciente.codigo:', [...codigoTypes].join(', '))
    console.log('origens vistas:', [...new Set(items.map(i => i.origem))].join(', '))

    // Uma linha por horário: só hora, flags e se há paciente. Responde as perguntas 2 e 3.
    console.log('\n--- Itens (mascarados) ---')
    for (const i of items) {
      const estado = i.estadoAgendaConsulta
        ? Object.entries(i.estadoAgendaConsulta).filter(([, v]) => v === true).map(([k]) => k).join(',') || '-'
        : 'null'
      const paciente = i.paciente == null ? 'sem paciente' : `paciente(codigo:${typeof i.paciente.codigo}, nome:${i.paciente.nome ? 'sim' : 'não'})`
      console.log(`${i.hora ?? '??:??'}  livre=${i.livre}  bloqueado=${i.bloqueado}  ${paciente}  descricao=${i.descricaoPaciente ? 'sim' : 'não'}  estado=[${estado}]  origem=${i.origem ?? '-'}`)
    }

    const sample = items.find(i => i.paciente != null) ?? items[0]
    console.log('\n--- Um item com paciente, mascarado ---')
    console.log(JSON.stringify(mask(sample, '', ''), null, 2))
  }

  if (detalharHora) {
    // Pergunta 5: o que Detalhar devolve para um horário (ex.: um desmarcado de teste).
    console.log(`\n--- Agenda/Detalhar ${day} ${detalharHora} ---`)
    try {
      const det = await prodoctorRequest<unknown>(creds, 'POST', '/api/v1/Agenda/Detalhar', {
        localProDoctor: { codigo: localCodigo },
        usuario: { codigo: usuarioCodigo },
        data: toProdoctorDate(day),
        hora: detalharHora,
      })
      printShape('Detalhar', det)
      console.log(JSON.stringify(mask(det, '', ''), null, 2))
    } catch (err) {
      const status = err instanceof ProdoctorError ? err.status : null
      console.log(`Detalhar falhou (HTTP ${status ?? '-'}): ${prodoctorErrorText(err)}`)
    }
  }
}

main()
