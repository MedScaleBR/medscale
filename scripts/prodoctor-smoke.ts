/**
 * Smoke test manual contra um contrato REAL do ProDoctor. Roteiro: docs/prodoctor-smoke.md
 *
 *   npx tsx scripts/prodoctor-smoke.ts
 *
 * Variáveis: PRODOCTOR_API_KEY, PRODOCTOR_API_PASSWORD, PRODOCTOR_LOCAL,
 * PRODOCTOR_USUARIO, PRODOCTOR_CONVENIO (códigos numéricos) e, para escrever,
 * PRODOCTOR_CONFIRM=sim. Opcional: PRODOCTOR_SLOT="AAAA-MM-DD HH:mm" (precisa estar livre). Sem a confirmação só lê. O banco do MedScale nunca é
 * tocado: o `supabase` é um stub em memória. A senha nunca é impressa.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '../types/database'
import { ProdoctorError, ProdoctorValidationError, prodoctorErrorText, prodoctorRequest } from '../lib/prodoctor/client'
import { listConvenios, listLocais, listUsuarios } from '../lib/prodoctor/catalog'
import { getProdoctorFreeSlotsByDay } from '../lib/prodoctor/slots'
import { agendamentoId, bookOnProdoctor, buildAgendamentoBody, cancelOnProdoctor } from '../lib/prodoctor/booking'
import type { ProdoctorConnection } from '../lib/prodoctor/connection'

const REQUIRED = [
  'PRODOCTOR_API_KEY',
  'PRODOCTOR_API_PASSWORD',
  'PRODOCTOR_LOCAL',
  'PRODOCTOR_USUARIO',
  'PRODOCTOR_CONVENIO',
] as const

const missing = REQUIRED.filter(name => !process.env[name]?.trim())
if (missing.length > 0) {
  console.error('Faltam variáveis de ambiente: ' + missing.join(', '))
  console.error('Defina todas (e PRODOCTOR_CONFIRM=sim para marcar de verdade) e rode de novo.')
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

/** Stub em memória: toda cadeia .from().select().eq()... resolve { data: null, error: null }. */
function makeStub(): SupabaseClient<Database> {
  const node: unknown = new Proxy(function () {}, {
    get(_t, prop) {
      if (prop === 'then') {
        return (resolve: (v: unknown) => void) => resolve({ data: null, error: null })
      }
      return node
    },
    apply() {
      return node
    },
  })
  return node as SupabaseClient<Database>
}

const conn: ProdoctorConnection = {
  apiKey: process.env.PRODOCTOR_API_KEY as string,
  apiPassword: process.env.PRODOCTOR_API_PASSWORD as string,
  workspaceId: 'smoke-test',
  enabled: true,
  localCodigo: code('PRODOCTOR_LOCAL'),
  usuarioCodigo: code('PRODOCTOR_USUARIO'),
  particularConvenioCodigo: null,
}
const convenioCodigo = code('PRODOCTOR_CONVENIO')
const confirm = process.env.PRODOCTOR_CONFIRM === 'sim'
const supabase = makeStub()

function title(text: string) {
  console.log('\n== ' + text)
}

function show(label: string, value: unknown) {
  console.log(label + ': ' + JSON.stringify(value))
}

async function main() {
  title('Leitura')
  const locais = await listLocais(conn)
  console.log('Locais (' + locais.length + '):')
  for (const l of locais) console.log('  ' + l.codigo + '  ' + l.nome)
  const usuarios = await listUsuarios(conn)
  console.log('Médicos (' + usuarios.length + '):')
  for (const u of usuarios) console.log('  ' + u.codigo + '  ' + u.nome)
  const convenios = await listConvenios(conn, {
    localCodigo: conn.localCodigo,
    usuarioCodigo: conn.usuarioCodigo,
  })
  console.log('Convênios do local/médico (' + convenios.length + '):')
  for (const c of convenios) console.log('  ' + c.codigo + '  ' + c.nome)

  const byDay = await getProdoctorFreeSlotsByDay(supabase, conn, new Date(), { maxDays: 7, openUntil: null })
  const days = Object.keys(byDay)
  console.log('Horários livres (próximos dias com vaga: ' + days.length + '):')
  for (const day of days) console.log('  ' + day + ': ' + byDay[day].join(' '))

  if (!confirm) {
    console.log('\nModo somente leitura. Para marcar de verdade: PRODOCTOR_CONFIRM=sim')
    return
  }
  if (days.length === 0) {
    console.error('Sem horário livre nos próximos dias; nada para marcar.')
    process.exit(1)
  }

  let day = days[0]
  let hm = byDay[day][0]
  const wanted = process.env.PRODOCTOR_SLOT?.trim()
  if (wanted) {
    const [wDay, wHm] = wanted.split(/\s+/)
    if (!wDay || !wHm || !(byDay[wDay] ?? []).includes(wHm)) {
      console.error('PRODOCTOR_SLOT "' + wanted + '" não está na lista de horários livres acima.')
      process.exit(1)
    }
    day = wDay
    hm = wHm
  }
  const start = new Date(day + 'T' + hm + ':00-03:00')
  const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14)
  const patient = {
    patientId: 'smoke-' + stamp,
    fullName: 'TESTE MEDSCALE ' + stamp,
    birthDate: '1990-01-01',
    sex: 'feminino' as const,
    phone: '5511900000000',
    cpf: null,
    email: null,
  }
  const input = { start, patient, convenioCodigo, tipo: 'consulta' as const, reason: 'smoke test' }
  const id = agendamentoId(conn.localCodigo, conn.usuarioCodigo, start)
  let pacienteCodigo: number | null = null
  let created = false

  try {
    title('1. Marcar em ' + day + ' ' + hm + ' (paciente ' + patient.fullName + ')')
    created = true
    const first = await bookOnProdoctor(supabase, conn, input)
    show('Resultado', first)
    if (!first.ok) {
      console.log('\nNão marcou; pulando as sondas. Veja o motivo acima (carteirinha/tipoTelefone podem aparecer aqui).')
      return
    }
    pacienteCodigo = first.pacienteCodigo
    const appt = { localCodigo: conn.localCodigo, usuarioCodigo: conn.usuarioCodigo, pacienteCodigo, start }

    title('2. Detalhar no horário ocupado (como fica um horário preenchido)')
    await probe('POST', '/api/v1/Agenda/Detalhar', id)

    title('3. Inserir direto no mesmo horário já ocupado (resposta crua, sem pré-checagem)')
    const dup = await probe('POST', '/api/v1/Agenda/Inserir', buildAgendamentoBody(conn, input, pacienteCodigo))
    if (dup.ok) {
      console.log('!!! ATENÇÃO: o ProDoctor ACEITOU um segundo agendamento no horário ocupado. Desmarcando o duplicado agora.')
      const cleanup = await probe('PATCH', '/api/v1/Agenda/Desmarcar', id)
      if (!cleanup.ok) {
        console.log('!!! FALHOU ao desmarcar a duplicata — desmarque à mão no ProDoctor: ' + day + ' ' + hm)
      }
    }

    title('4. Desmarcar (caminho normal: cancelOnProdoctor)')
    show('Resultado', await cancelOnProdoctor(conn, appt))

    title('5. Detalhar no horário já liberado (como fica um horário livre)')
    await probe('POST', '/api/v1/Agenda/Detalhar', id)

    title('6. Desmarcar de novo direto (resposta crua)')
    await probe('PATCH', '/api/v1/Agenda/Desmarcar', id)
  } finally {
    if (created) {
      console.log(
        '\nLEMBRETE: apague o paciente de teste "' + patient.fullName + '"' +
        (pacienteCodigo ? ' (código ' + pacienteCodigo + ')' : ' (código desconhecido: procure pelo nome)') +
        ' na tela do ProDoctor.',
      )
    }
  }
}

/** Chamada crua: imprime o payload ou o erro (classe, status, mensagem, alertas). */
async function probe(method: 'POST' | 'PUT' | 'PATCH', path: string, body: unknown): Promise<{ ok: boolean }> {
  try {
    const payload = await prodoctorRequest<unknown>(conn, method, path, body)
    console.log(method + ' ' + path + ' -> OK payload: ' + JSON.stringify(payload))
    return { ok: true }
  } catch (err) {
    const cls = err instanceof Error ? err.constructor.name : typeof err
    const status = err instanceof ProdoctorError ? err.status : null
    const alerts = err instanceof ProdoctorValidationError ? err.alerts : []
    console.log(
      method + ' ' + path + ' -> ERRO classe=' + cls + ' status=' + status +
      ' mensagem=' + JSON.stringify(prodoctorErrorText(err)) + ' alertas=' + JSON.stringify(alerts),
    )
    return { ok: false }
  }
}

main().catch(err => {
  console.error('Falhou: ' + prodoctorErrorText(err))
  process.exit(1)
})
