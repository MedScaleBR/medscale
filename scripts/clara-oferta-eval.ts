/**
 * Avaliação da oferta progressiva de horários da Clara — auditoria MANUAL.
 *
 *   ANTHROPIC_BASE_URL= npx tsx scripts/clara-oferta-eval.ts            # 1 rodada
 *   ANTHROPIC_BASE_URL= npx tsx scripts/clara-oferta-eval.ts --runs 3   # 3 rodadas
 *
 * ⚠️  FAZ CHAMADAS REAIS À API DA ANTHROPIC E CUSTA TOKENS.
 * ⚠️  NÃO RODE EM CI. Ferramenta de auditoria para rodar à mão depois de mexer
 *     na rotina "Como oferecer horários" do prompt.
 * ⚠️  Neste shell do Claude Code o proxy do headroom intercepta a API e devolve
 *     401: rode com ANTHROPIC_BASE_URL vazia/removida (`unset ANTHROPIC_BASE_URL`).
 *
 * Sem banco e sem WhatsApp: agenda fictícia em memória (scripts/clara-oferta-eval-cases.ts),
 * "agora" = 07/01/2027 10h. Cada linha é uma conversa; nas de vários turnos, as
 * respostas anteriores da Clara voltam como turnos do assistente. Sai com código 1
 * se alguma linha falhar em qualquer rodada.
 */
import { config as loadEnv } from 'dotenv'
import Anthropic from '@anthropic-ai/sdk'
import { wrapPatientMessage } from '../lib/bot/prompt-builder'
import { buildEvalPrompt, ROWS, sumInputTokens, trapWouldFire, type EvalRow } from './clara-oferta-eval-cases'

loadEnv({ path: '.env.local' })

function parseRuns(): number {
  const i = process.argv.indexOf('--runs')
  if (i === -1) return 1
  const n = Number(process.argv[i + 1])
  if (!Number.isInteger(n) || n < 1) {
    console.error('--runs precisa de um inteiro >= 1')
    process.exit(1)
  }
  return n
}

async function converse(anthropic: Anthropic, model: string, row: EvalRow): Promise<{ transcript: string[]; reply: string; inputTokens: number[]; trap: boolean }> {
  const messages: { role: 'user' | 'assistant'; content: string }[] = []
  const transcript: string[] = []
  let reply = ''
  const inputTokens: number[] = []
  let trap = false
  for (let i = 0; i < row.patient.length; i++) {
    const prompt = buildEvalPrompt(i === 0)
    messages.push({ role: 'user', content: wrapPatientMessage(row.patient[i]) })
    const response = await anthropic.messages.create({
      model,
      max_tokens: 4096,
      output_config: { effort: 'low' },
      system: [
        { type: 'text', text: prompt.stable },
        { type: 'text', text: prompt.dynamic },
      ],
      messages,
    })
    reply = response.content.map((b) => (b.type === 'text' ? b.text : '')).join('').trim()
    inputTokens.push(response.usage.input_tokens)
    if (trapWouldFire(reply)) trap = true
    messages.push({ role: 'assistant', content: reply })
    transcript.push(`   Paciente: ${row.patient[i]}`, `   Clara:    ${reply.replace(/\n/g, '\n             ')}`)
  }
  return { transcript, reply, inputTokens, trap }
}

async function main() {
  if (!process.env.ANTHROPIC_API_KEY) {
    console.error('ANTHROPIC_API_KEY ausente — defina em .env.local')
    process.exit(1)
  }
  const runs = parseRuns()
  const { BOT_MODEL } = await import('../lib/llm/agent-reply')
  const anthropic = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY })

  console.log(`\n🗓️  Oferta de horários da Clara — ${ROWS.length} conversas × ${runs} rodada(s), modelo ${BOT_MODEL}, chamadas reais.\n`)

  const failures: string[] = []
  const allInputTokens: number[] = []
  for (let run = 1; run <= runs; run++) {
    console.log(`━━ Rodada ${run}/${runs}`)
    for (const row of ROWS) {
      const { transcript, reply, inputTokens, trap } = await converse(anthropic, BOT_MODEL, row)
      const result = row.check(reply)
      console.log(`${result.ok ? '✅ PASS' : '❌ FAIL'} ${row.id} — esperado: ${row.expected}`)
      console.log(transcript.join('\n'))
      console.log(`   ↳ ${result.detail}`)
      if (trap) console.log('   ⚠️  trava acionaria (resposta afirma agendamento sem o marcador AGENDAMENTO_CONFIRMADO)')
      console.log(`   tokens de entrada: ${inputTokens.join(' + ')} = ${sumInputTokens(inputTokens)}\n`)
      allInputTokens.push(...inputTokens)
      if (!result.ok) failures.push(`rodada ${run}: ${row.id} — ${result.detail}`)
    }
  }

  console.log(`Tokens de entrada: ${sumInputTokens(allInputTokens)} em ${allInputTokens.length} chamadas.`)
  const total = ROWS.length * runs
  console.log(`${total - failures.length}/${total} conferências passaram.`)
  if (failures.length > 0) {
    console.log('Falhas:')
    for (const f of failures) console.log(`  - ${f}`)
    process.exit(1)
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
