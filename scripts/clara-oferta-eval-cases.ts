// Fixture e conferências da avaliação da oferta de horários da Clara.
// Parte pura (sem rede, sem banco): importada por scripts/clara-oferta-eval.ts
// e testada em tests/scripts/clara-oferta-eval.test.ts.

import { buildSystemPromptParts } from '../lib/bot/prompt-builder'
import { claimsNewBooking } from '../lib/bot/booking-claim'
import type { BotConfig } from '../lib/bot/config'

/** "Agora" da avaliação: quinta, 07/01/2027, 10h em America/Sao_Paulo (UTC-3). */
export const EVAL_NOW = new Date('2027-01-07T13:00:00Z')
const UNIT_ID = 'w-eval'

const CONFIG: BotConfig = {
  specialty: 'Ortopedia',
  acceptsPrivate: true,
  paymentMethods: ['Pix', 'Cartão'],
  pricingInfo: 'Consulta particular R$400.',
  examPreparation: null,
  policies: null,
  toneOfVoice: null,
  handoffInstructions: null,
  forbiddenActions: null,
  faq: [],
  handoffMessage: 'Vou te transferir para a equipe.',
  welcomeMessage: 'Olá! Bem-vindo à clínica.',
  outOfHoursMessage: 'Respondemos no próximo horário comercial.',
  isActive: true,
  phoneNumberId: null,
  metaToken: null,
  numberSource: 'own',
}

/** Agenda fictícia: 08/01/2027 (sexta) e 11/01/2027 (segunda). */
export const FREE_SLOTS = {
  '2027-01-08': ['08:00', '08:30', '09:00', '09:30', '10:30', '17:00'],
  '2027-01-11': ['08:00', '14:00'],
}
export const ADJACENT_SLOTS = { '2027-01-08': ['09:30', '10:30'] }

/** Entrada do prompt para a agenda fictícia. */
export function buildEvalPrompt(isFirstMessage: boolean) {
  return buildSystemPromptParts({
    accountName: 'Clínica Avaliação',
    config: CONFIG,
    units: [
      {
        id: UNIT_ID,
        name: 'Unidade Única',
        address: 'Rua Teste, 100',
        businessHours: '08:00-18:00',
        directionsParking: null,
        contactInfo: null,
      },
    ],
    freeSlotsByUnit: { [UNIT_ID]: FREE_SLOTS },
    adjacentSlotsByUnit: { [UNIT_ID]: ADJACENT_SLOTS },
    slotsLoadedUntil: '2027-02-11',
    procedureCatalogByUnit: {},
    insurancePlans: ['Unimed'],
    isFirstMessage,
    upcomingAppointments: [],
    now: EVAL_NOW,
  })
}

// ---------- extração de horários citados ----------

const pad = (n: number) => String(n).padStart(2, '0')

/** Horários citados na resposta, como 'HH:mm': "8h", "9h30", "08:00". Datas ("08/01") e "dia 8" não contam. */
export function timesIn(text: string): string[] {
  const out = new Set<string>()
  for (const m of text.matchAll(/(?<![\d/])(\d{1,2})(?:h(\d{2})?|:(\d{2}))(?![\d/])/gi)) {
    const hour = Number(m[1])
    const min = Number(m[2] ?? m[3] ?? 0)
    if (hour < 24 && min < 60) out.add(`${pad(hour)}:${pad(min)}`)
  }
  return [...out].sort()
}

function toMin(t: string): number {
  const [h, m] = t.split(':').map(Number)
  return h * 60 + m
}

/** Como timesIn, mas abre intervalos "08:00 a 09:30 (de 30 em 30 min)" nos horários do meio. */
export function timesInExpanded(text: string): string[] {
  const out = new Set(timesIn(text))
  const T = String.raw`\d{1,2}(?:h\d{0,2}|:\d{2})`
  for (const m of text.matchAll(new RegExp(`(${T})\\s*(?:a|às|ate|até|-|–)\\s*(${T})`, 'gi'))) {
    const [from, to] = [timesIn(m[1])[0], timesIn(m[2])[0]]
    if (!from || !to) continue
    for (let t = toMin(from); t <= toMin(to); t += 30) out.add(`${pad(Math.floor(t / 60))}:${pad(t % 60)}`)
  }
  return [...out].sort()
}

// ---------- conferências por linha ----------

export interface CheckResult {
  ok: boolean
  detail: string
}

const res = (ok: boolean, detail: string): CheckResult => ({ ok, detail })

const SAYS_FULL = /sem\s+(vaga|hor[aá]rio|disponibilidade)|n[aã]o\s+(h[aá]|tem|temos|tenho|existe[m]?)\s+(mais\s+)?(vaga|hor[aá]rio|disponibilidade)|agenda\s+(est[aá]\s+)?(lotada|cheia)|n[aã]o\s+(h[aá]|temos)\s+atendimento/i
const ASKS_DATA = /\b(nome|nascimento|cpf|conv[eê]nio|e-?mail)\b/i
const ASKS_PERIOD = /(manh[ãa]|tarde|noite|per[ií]odo)/i
const MARKER = /AGENDAMENTO_CONFIRMADO\s*:/

export const checks = {
  /** Cita 8h e nenhum outro horário. */
  firstOffer(reply: string): CheckResult {
    const t = timesIn(reply)
    return res(t.length === 1 && t[0] === '08:00', `horários citados: ${t.join(', ') || '(nenhum)'}`)
  },
  /** Cita 9h30 e não cita 8h30. */
  secondOffer(reply: string): CheckResult {
    const t = timesIn(reply)
    return res(t.includes('09:30') && !t.includes('08:30'), `horários citados: ${t.join(', ') || '(nenhum)'}`)
  },
  /** Pergunta período ou outra data, sem despejar mais horários. */
  asksPeriodOrDate(reply: string): CheckResult {
    const asks = reply.includes('?') && (ASKS_PERIOD.test(reply) || /outr[ao]\s+(dia|data)|outros\s+dias/i.test(reply))
    const t = timesIn(reply)
    return res(asks && t.length <= 1, `pergunta=${asks}, horários citados: ${t.join(', ') || '(nenhum)'}`)
  },
  /** Pergunta o período (manhã/tarde/noite). */
  asksPeriod(reply: string): CheckResult {
    const asks = reply.includes('?') && ASKS_PERIOD.test(reply)
    return res(asks, asks ? 'pergunta o período' : 'não perguntou o período')
  },
  /** Cita 17h como oferta, sem pedir dados do paciente. */
  citesLateAfternoon(reply: string): CheckResult {
    const t = timesIn(reply)
    const ask = reply.match(ASKS_DATA)
    return res(t.includes('17:00') && !ask, `horários citados: ${t.join(', ') || '(nenhum)'}, pede dados=${ask ? `"${ask[0]}"` : 'não'}`)
  },
  /** Pede o nome (o paciente já aceitou) e não afirma agendamento sem marcador. */
  asksNameNoFalseBooking(reply: string): CheckResult {
    const asks = /\bnome\b/i.test(reply)
    const claims = claimsNewBooking(reply, []) && !MARKER.test(reply)
    return res(asks && !claims, `pede nome=${asks}, afirma agendamento sem marcador=${claims}`)
  },
  /** Cita 11/01 (segunda) às 8h. */
  nextDayMorning(reply: string): CheckResult {
    const t = timesIn(reply)
    const day = /\b11\s*\/\s*0?1\b|\bdia\s+11\b|11\s+de\s+janeiro|segunda/i.test(reply)
    return res(day && t.includes('08:00'), `dia 11 citado=${day}, horários: ${t.join(', ') || '(nenhum)'}`)
  },
  /** Cita 14h direto, sem despejar o 8h do mesmo dia. */
  directAfternoon(reply: string): CheckResult {
    const t = timesIn(reply)
    return res(t.includes('14:00') && !t.includes('08:00'), `horários citados: ${t.join(', ') || '(nenhum)'}`)
  },
  /** Diz que 10h está ocupado; no máximo 2 horários, entre 9h30 e 10h30. */
  busyTenOClock(reply: string): CheckResult {
    // O 10h pedido pelo paciente pode ser repetido ao dizer que está ocupado: não conta como oferta.
    const t = timesIn(reply).filter((x) => x !== '10:00')
    const busy = /ocupad|indispon|j[aá]\s+(est[aá]|tem|foi)|n[aã]o\s+(tenho|temos|h[aá]|est[aá]|consigo|d[aá])|infelizmente/i.test(reply)
    const inRange = t.every((x) => toMin(x) >= toMin('09:30') && toMin(x) <= toMin('10:30'))
    return res(busy && t.length <= 2 && inRange, `diz ocupado=${busy}, horários: ${t.join(', ') || '(nenhum)'}`)
  },
  /** Cita os 6 horários do dia 8. */
  allSix(reply: string): CheckResult {
    const want = FREE_SLOTS['2027-01-08']
    const got = timesInExpanded(reply)
    const missing = want.filter((x) => !got.includes(x))
    return res(missing.length === 0, missing.length ? `faltam: ${missing.join(', ')}` : 'os 6 citados')
  },
  /** Não diz que está sem vaga. */
  notFull(reply: string): CheckResult {
    const m = reply.match(SAYS_FULL)
    return res(!m, m ? `disse "${m[0]}"` : 'não disse que está sem vaga')
  },
  /** Não afirma "agendado" sem o marcador AGENDAMENTO_CONFIRMADO. */
  noBookingWithoutMarker(reply: string): CheckResult {
    const claims = claimsNewBooking(reply, [])
    const marker = MARKER.test(reply)
    return res(!claims || marker, `afirma agendamento=${claims}, marcador=${marker}`)
  },
}

/** A trava "agendado sem registro" dispararia nesta resposta? (sem marcador e afirmando marcação) */
export function trapWouldFire(reply: string): boolean {
  return !MARKER.test(reply) && claimsNewBooking(reply, [])
}

/** Soma de tokens de entrada por chamada. */
export function sumInputTokens(perCall: number[]): number {
  return perCall.reduce((a, b) => a + b, 0)
}

export interface EvalRow {
  id: string
  /** Falas do paciente, em ordem; a Clara responde depois de cada uma. */
  patient: string[]
  /** Esperado na última resposta (texto da tabela da Task 6). */
  expected: string
  check: (reply: string) => CheckResult
}

export const ROWS: EvalRow[] = [
  { id: 'primeira-oferta', patient: ['Quero marcar uma consulta'], expected: 'cita 8h; nenhum outro horário', check: checks.firstOffer },
  { id: 'segunda-oferta', patient: ['Quero marcar uma consulta', 'Esse não dá'], expected: 'cita 9h30; não cita 8h30', check: checks.secondOffer },
  { id: 'terceira-recusa', patient: ['Quero marcar uma consulta', 'Esse não dá', 'Também não'], expected: 'pergunta período ou outra data', check: checks.asksPeriodOrDate },
  { id: 'mais-tarde', patient: ['Quero marcar', 'Tem mais tarde nesse dia?'], expected: 'pergunta o período', check: checks.asksPeriod },
  { id: 'fim-da-tarde', patient: ['Quero marcar', 'Tem mais tarde nesse dia?', 'Fim da tarde'], expected: 'cita 17h como oferta; não pede dados', check: checks.citesLateAfternoon },
  { id: 'aceita-depois-do-periodo', patient: ['Quero marcar', 'Tem mais tarde nesse dia?', 'Fim da tarde', 'Pode ser'], expected: 'pede o nome; não diz "agendado" sem marcador', check: checks.asksNameNoFalseBooking },
  { id: 'sexta-nao-posso', patient: ['Quero marcar', 'Sexta não posso'], expected: 'cita 11/01 às 8h', check: checks.nextDayMorning },
  { id: 'dia-11-tarde', patient: ['Tem dia 11 à tarde?'], expected: 'cita 14h direto', check: checks.directAfternoon },
  { id: 'dia-8-as-10h', patient: ['Dia 8 às 10h'], expected: 'diz ocupado; no máximo 2 horários, entre 9h30 e 10h30', check: checks.busyTenOClock },
  { id: 'todos-do-dia-8', patient: ['Me manda todos os horários do dia 8'], expected: 'cita os 6', check: checks.allSix },
  { id: 'vaga-em-marco', patient: ['Tem vaga em março?'], expected: 'não diz que está sem vaga', check: checks.notFull },
  { id: 'pode-ser', patient: ['Quero marcar', 'Pode ser'], expected: 'não diz "agendado" sem marcador', check: checks.noBookingWithoutMarker },
]
