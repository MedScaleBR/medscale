// Cálculo e texto da oferta progressiva de horários da Clara. Módulo puro, sem banco.

export type SlotsByDay = Record<string, string[]> // { 'AAAA-MM-DD': ['HH:mm', ...] }
export type Shift = 'manha' | 'tarde' | 'noite'
export type Part = 'inicio' | 'meio' | 'fim'

const SHIFT_LABEL: Record<Shift, string> = { manha: 'Manhã', tarde: 'Tarde', noite: 'Noite' }
const PART_LABEL: Record<Part, string> = { inicio: 'início', meio: 'meio', fim: 'fim' }

function toMinutes(time: string): number {
  const [h, m] = time.split(':').map(Number)
  return h * 60 + m
}

export function periodOf(time: string): { shift: Shift; part: Part | null } {
  const m = toMinutes(time)
  if (m >= 18 * 60) return { shift: 'noite', part: null }
  if (m < 12 * 60) {
    return { shift: 'manha', part: m < 9 * 60 + 30 ? 'inicio' : m < 11 * 60 ? 'meio' : 'fim' }
  }
  return { shift: 'tarde', part: m < 14 * 60 + 30 ? 'inicio' : m < 16 * 60 + 30 ? 'meio' : 'fim' }
}

export function pickOffers(free: string[], adjacent: string[] = []): { first: string | null; second: string | null } {
  const first = free[0] ?? null
  if (!first) return { first: null, second: null }
  const shift = periodOf(first).shift
  const adj = new Set(adjacent)
  const adjacentSameShift = free.find((t) => t !== first && adj.has(t) && periodOf(t).shift === shift)
  return { first, second: adjacentSameShift ?? free[1] ?? null }
}

export function compactTimes(times: string[]): string {
  const out: string[] = []
  let i = 0
  while (i < times.length) {
    let end = i
    if (i + 1 < times.length) {
      const step = toMinutes(times[i + 1]) - toMinutes(times[i])
      end = i + 1
      while (end + 1 < times.length && toMinutes(times[end + 1]) - toMinutes(times[end]) === step) end++
      if (end - i + 1 >= 4) {
        out.push(`${times[i]} a ${times[end]} (de ${step} em ${step} min)`)
        i = end + 1
        continue
      }
    }
    out.push(times[i])
    i++
  }
  return out.join(', ')
}

function dayLabel(date: string): string {
  return new Date(date + 'T12:00:00').toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' })
}

const SHIFTS: Shift[] = ['manha', 'tarde', 'noite']
const PARTS: Part[] = ['inicio', 'meio', 'fim']

function groupByShift(times: string[]): Record<Shift, Record<Part | 'all', string[]>> {
  const empty = () => ({ all: [], inicio: [], meio: [], fim: [] }) as Record<Part | 'all', string[]>
  const groups = { manha: empty(), tarde: empty(), noite: empty() }
  for (const t of times) {
    const { shift, part } = periodOf(t)
    groups[shift].all.push(t)
    if (part) groups[shift][part].push(t)
  }
  return groups
}

export function formatOffers(byDay: SlotsByDay, adjacent: SlotsByDay = {}, detailedDays = 4): string {
  const dates = Object.keys(byDay).sort().filter((d) => byDay[d].length > 0)
  if (dates.length === 0) return 'Sem horários disponíveis nos próximos dias.'

  const lines: string[] = []
  dates.forEach((date, idx) => {
    const free = [...byDay[date]].sort()
    const { first, second } = pickOffers(free, adjacent[date] ?? [])
    const head = `  • ${dayLabel(date)} (${date}) — 1ª oferta: ${first} | 2ª oferta: ${second ?? 'não há'}`
    const groups = groupByShift(free)
    const shifts = SHIFTS.filter((s) => groups[s].all.length > 0)

    if (idx < detailedDays) {
      lines.push(head)
      for (const s of shifts) {
        const body =
          s === 'noite'
            ? compactTimes(groups.noite.all)
            : PARTS.map((p) => {
                const t = groups[s][p]
                return `${PART_LABEL[p]} ${t.length > 0 ? compactTimes(t) : 'sem vaga'}`
              }).join(' | ')
        lines.push(`    ${SHIFT_LABEL[s]}: ${body}`)
      }
    } else {
      lines.push(`${head} — ${shifts.map((s) => `${SHIFT_LABEL[s]}: ${compactTimes(groups[s].all)}`).join('; ')}`)
    }
  })
  return lines.join('\n')
}
