/**
 * Smoke test manual contra um contrato REAL do ProDoctor. Roteiro: docs/prodoctor-smoke.md
 *
 *   npx tsx scripts/prodoctor-smoke.ts
 *
 * Variáveis: PRODOCTOR_API_KEY, PRODOCTOR_API_PASSWORD, PRODOCTOR_LOCAL,
 * PRODOCTOR_USUARIO, PRODOCTOR_CONVENIO (códigos numéricos) e, para escrever,
 * PRODOCTOR_CONFIRM=sim. Sem a confirmação só lê. O banco do MedScale nunca é
 * tocado: o `supabase` é um stub em memória. A senha nunca é impressa.
 */
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '../types/database'
import { prodoctorErrorText } from '../lib/prodoctor/client'
import { listConvenios, listLocais, listUsuarios } from '../lib/prodoctor/catalog'
import { getProdoctorFreeSlotsByDay } from '../lib/prodoctor/slots'
import { bookOnProdoctor, cancelOnProdoctor } from '../lib/prodoctor/booking'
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

  const day = days[0]
  const hm = byDay[day][0]
  const start = new Date(day + 'T' + hm + ':00-03:00')
  const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14)
  const patient = {
    patientId: 'smoke-' + stamp,
    fullName: 'TESTE MEDSCALE ' + stamp,
    birthDate: '1990-01-01',
    phone: '5511900000000',
    cpf: null,
    email: null,
  }
  const input = { start, patient, convenioCodigo, tipo: 'consulta' as const, reason: 'smoke test' }

  title('Marcar em ' + day + ' ' + hm + ' (paciente ' + patient.fullName + ')')
  const first = await bookOnProdoctor(supabase, conn, input)
  show('Resultado', first)

  title('Marcar o mesmo horário de novo (esperado: slot_taken ou erro)')
  show('Resultado', await bookOnProdoctor(supabase, conn, input))

  if (first.ok) {
    const appt = { localCodigo: conn.localCodigo, usuarioCodigo: conn.usuarioCodigo, pacienteCodigo: first.pacienteCodigo, start }
    title('Desmarcar')
    show('Resultado', await cancelOnProdoctor(conn, appt))
    title('Desmarcar de novo (registrar o que o ProDoctor responde)')
    show('Resultado', await cancelOnProdoctor(conn, appt))
  } else {
    console.log('\nNada foi marcado; pulando os passos de desmarcar.')
  }
  console.log('\nLembrete: apague o paciente "' + patient.fullName + '" na tela do ProDoctor.')
}

main().catch(err => {
  console.error('Falhou: ' + prodoctorErrorText(err))
  process.exit(1)
})
