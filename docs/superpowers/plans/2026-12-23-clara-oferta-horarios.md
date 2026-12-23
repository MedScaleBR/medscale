# Clara: oferta progressiva de horários — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Clara oferece um horário por vez, na ordem calculada pelo sistema, e nunca diz "agendado" sem registro.

**Architecture:** Um módulo puro calcula 1ª/2ª oferta, períodos e texto de cada dia. `availability.ts` passa a informar também os horários adjacentes e a duração real. O prompt recebe a agenda inteira da janela (parte variável) e a rotina de oferta (parte fixa). `planEffects` ganha a trava do "agendado".

**Tech Stack:** Next.js 16.3.1, TypeScript, Supabase, Vitest, date-fns/TZDate, Anthropic SDK.

**Spec:** `docs/superpowers/specs/2026-12-23-clara-oferta-horarios-design.md`

## Global Constraints

- Vale para todas as clínicas. Sem migration, sem tela, sem opção de ligar/desligar.
- Janela: `botSlotsLookaheadDays()` (35 dias), a partir de amanhã, respeitando a agenda aberta. Nenhum horário livre da janela é omitido.
- Nada que mude por mensagem entra em `stable` (cache de 1 h).
- ProDoctor: sem adjacência; 2ª oferta = segundo horário livre.
- Unidades com agenda externa: comportamento igual ao de hoje.
- Textos ao paciente em português, sem markdown.
- Testes: `npx vitest run <arquivo>`. Lint só nos arquivos tocados: `npx eslint <arquivos>` (o lint completo estoura a memória).
- Não fazer push nem abrir PR: o usuário decide.

## Preparação

A pasta principal tem alterações soltas de outro trabalho. Usar um worktree novo a partir de `dev`, branch `feat/clara-oferta-horarios`, e rodar `npm ci` dentro dele. Copiar este plano e o spec para lá e commitá-los (`docs(clara): desenho e plano da oferta progressiva`). Rodar `npx vitest run` antes de começar e anotar falhas que já existam.

## Review Focus

1. Paciente com consulta futura pergunta "minha consulta está marcada?" → a resposta passa sem a trava (Task 5).
2. Dia com um único horário livre → só a 1ª oferta; recusou, vai para a próxima data (Tasks 1 e 4).
3. Dia só com horários à tarde ou à noite → 1ª oferta é o primeiro da tarde/noite, sem mencionar manhã (Task 1).
4. Evento de dia inteiro no Google → não cria adjacência (Task 2).
5. Falha ao reconferir o horário → continua marcando, com 30 min, como hoje (Task 3).

---

### Task 1: Cálculo e texto da oferta

**Files:**
- Create: `lib/scheduling/slot-offer.ts`
- Test: `tests/scheduling/slot-offer.test.ts`

**Interfaces (Produces):**

```ts
export type SlotsByDay = Record<string, string[]> // { 'AAAA-MM-DD': ['HH:mm', ...] }
export type Shift = 'manha' | 'tarde' | 'noite'
export type Part = 'inicio' | 'meio' | 'fim'
export function periodOf(time: string): { shift: Shift; part: Part | null } // noite: part null
export function pickOffers(free: string[], adjacent?: string[]): { first: string | null; second: string | null }
export function compactTimes(times: string[]): string
export function formatOffers(byDay: SlotsByDay, adjacent?: SlotsByDay, detailedDays?: number): string // padrão 4
```

- [ ] **Step 1: Testes que falham**

```ts
describe('periodOf', () => {
  it.each([
    ['07:00', 'manha', 'inicio'], ['09:29', 'manha', 'inicio'], ['09:30', 'manha', 'meio'],
    ['10:59', 'manha', 'meio'], ['11:00', 'manha', 'fim'], ['11:59', 'manha', 'fim'],
    ['12:00', 'tarde', 'inicio'], ['14:29', 'tarde', 'inicio'], ['14:30', 'tarde', 'meio'],
    ['16:29', 'tarde', 'meio'], ['16:30', 'tarde', 'fim'], ['17:59', 'tarde', 'fim'], ['18:00', 'noite', null],
  ])('%s', (t, shift, part) => expect(periodOf(t)).toEqual({ shift, part }))
})

describe('pickOffers', () => {
  it('2ª é o adjacente do mesmo turno', () =>
    expect(pickOffers(['08:00', '08:30', '09:00', '09:30', '10:30'], ['09:30', '10:30'])).toEqual({ first: '08:00', second: '09:30' }))
  it('adjacente só em outro turno: usa o segundo livre', () =>
    expect(pickOffers(['08:00', '08:30', '16:00'], ['16:00'])).toEqual({ first: '08:00', second: '08:30' }))
  it('a 1ª ser adjacente não repete na 2ª', () =>
    expect(pickOffers(['08:00', '08:30'], ['08:00'])).toEqual({ first: '08:00', second: '08:30' }))
  it('sem adjacência (ProDoctor)', () =>
    expect(pickOffers(['14:00', '14:20'])).toEqual({ first: '14:00', second: '14:20' }))
  it('um horário só, e nenhum', () => {
    expect(pickOffers(['19:00'])).toEqual({ first: '19:00', second: null })
    expect(pickOffers([])).toEqual({ first: null, second: null })
  })
})

describe('compactTimes', () => {
  it('4 ou mais em sequência regular viram faixa', () =>
    expect(compactTimes(['08:00', '08:30', '09:00', '09:30'])).toBe('08:00 a 09:30 (de 30 em 30 min)'))
  it('até 3 ficam por extenso', () => expect(compactTimes(['08:00', '08:30', '09:00'])).toBe('08:00, 08:30, 09:00'))
  it('buraco quebra a faixa', () =>
    expect(compactTimes(['08:00', '08:30', '09:00', '09:30', '11:00'])).toBe('08:00 a 09:30 (de 30 em 30 min), 11:00'))
})

describe('formatOffers', () => {
  it('dia detalhado', () => {
    const text = formatOffers({ '2027-01-08': ['08:00', '09:30', '11:00', '14:00', '17:00'] }, { '2027-01-08': ['09:30'] })
    expect(text).toBe(
      '  • sexta-feira, 8 de janeiro (2027-01-08) — 1ª oferta: 08:00 | 2ª oferta: 09:30\n' +
      '    Manhã: início 08:00 | meio 09:30 | fim 11:00\n' +
      '    Tarde: início 14:00 | meio sem vaga | fim 17:00')
  })
  it('turno sem nenhum horário não aparece', () => {
    const text = formatOffers({ '2027-01-08': ['19:00'] })
    expect(text).toContain('1ª oferta: 19:00 | 2ª oferta: não há')
    expect(text).toContain('Noite: 19:00')
    expect(text).not.toMatch(/Manhã|Tarde/)
  })
  it('depois dos dias detalhados, uma linha por turno sem os períodos', () => {
    const text = formatOffers({ '2027-01-08': ['08:00'], '2027-01-11': ['08:00', '14:00'] }, {}, 1)
    expect(text).toContain('segunda-feira, 11 de janeiro (2027-01-11) — 1ª oferta: 08:00 | 2ª oferta: 14:00 — Manhã: 08:00; Tarde: 14:00')
  })
  it('vazio', () => expect(formatOffers({})).toBe('Sem horários disponíveis nos próximos dias.'))
})
```

- [ ] **Step 2:** `npx vitest run tests/scheduling/slot-offer.test.ts` → FAIL (módulo não existe).
- [ ] **Step 3: Implementar.** Datas ordenadas; rótulo com `new Date(date + 'T12:00:00')` e `toLocaleDateString('pt-BR', { weekday, day, month })`, como `formatSlotsByDay` faz hoje. Sem acesso a banco. Em `compactTimes`, percorrer da esquerda e pegar a maior sequência de passo igual; só vira faixa com 4 ou mais.
- [ ] **Step 4:** mesmo comando → PASS.
- [ ] **Step 5:** commit `feat(clara): cálculo da oferta progressiva de horários`.

---

### Task 2: Agenda inteira da janela e horários adjacentes

**Files:**
- Create: `lib/scheduling/slot-window.ts` (recebe `botSlotsLookaheadDays`, hoje em `lib/google/availability.ts:248`)
- Modify: `lib/google/availability.ts`, `lib/llm/agent-context.ts:125-222`, `lib/prodoctor/slots.ts` (import)
- Modify (mocks): `tests/helpers/agent-harness.ts` e as suítes que fazem mock de `@/lib/google/availability`
- Test: `tests/scheduling/availability-recurrence.test.ts`, `tests/agent/prodoctor-context.test.ts`

**Interfaces:**
- Consumes: `SlotsByDay` (Task 1).
- Produces:

```ts
// slot-window.ts
export function botSlotsLookaheadDays(): number
export function slotsWindowEnd(now: Date): string // hoje (SP) + lookahead, 'AAAA-MM-DD'
// availability.ts
export interface BotAvailability { free: SlotsByDay; adjacent: SlotsByDay }
export async function getBotAvailability(workspaceId: string, from: Date,
  opts?: { maxDays?: number; lookaheadDays?: number; openUntil?: string | null }): Promise<BotAvailability>
// AgentContext ganha
adjacentSlotsByUnit: Record<string, SlotsByDay>
```

`getBotAvailability` substitui `getFreeSlotsByDayForBot` (remover a antiga e renomear nos testes; `maxDays` ausente = sem limite). `maxDays` de `getProdoctorFreeSlotsByDay` vira opcional do mesmo jeito.

- [ ] **Step 1: Testes que falham** em `availability-recurrence.test.ts` (estender `setup` para aceitar consultas):

```ts
const THU_LONG = { ...WEEKLY_THU, start_time: '08:00', end_time: '11:00' }
it('adjacente: livres encostados numa consulta', async () => {
  setup([THU_LONG], [], null, [{ scheduled_at: '2025-11-13T10:00:00-03:00', duration_min: 30 }])
  const { free, adjacent } = await getBotAvailability('w1', new Date(), { maxDays: 1 })
  expect(free['2025-11-13']).toEqual(['08:00', '08:30', '09:00', '09:30', '10:30'])
  expect(adjacent['2025-11-13']).toEqual(['09:30', '10:30'])
})
it('evento com hora no Google conta; de dia inteiro e bloqueio parcial não', async () => {
  // três casos, um setup para cada:
  // dateTime 10:00–10:30 → adjacent ['09:30','10:30']
  // { start: { date: '2025-11-13' }, end: { date: '2025-11-14' } } → adjacent {} em 2025-11-13
  // exceção 'blocked' 10:00–10:30 → free sem 10:00, adjacent {} em 2025-11-13
})
it('sem maxDays devolve todas as datas da janela', async () => {
  setup([WEEKLY_THU])
  expect(Object.keys((await getBotAvailability('w1', new Date())).free)).toEqual(
    ['2025-11-13', '2025-11-20', '2025-11-27', '2025-12-04', '2025-12-11'])
})
```

  O segundo teste deve ser escrito como três `it` com as expectativas dos comentários. Em `prodoctor-context.test.ts`: a chamada esperada passa a `{ openUntil: '2027-01-31' }` e `ctx.adjacentSlotsByUnit['w-pd']` é `{}`.

- [ ] **Step 2:** rodar os dois arquivos → FAIL.
- [ ] **Step 3: Implementar.** `Interval` ganha `consult?: boolean`, verdadeiro para consultas e para eventos do Google com `start.dateTime`. Livre é adjacente quando o slot imediatamente anterior ou seguinte da grade (fim de um igual ao início do outro) está ocupado por um intervalo `consult`. Dias sem adjacente não entram em `adjacent`. Em `collectFreeSlots`, erro devolve `{ free: {}, adjacent: {} }`; não passar mais `4`.
- [ ] **Step 4: Harness.** `getBotAvailability` no lugar do mock antigo, montado sobre `getFreeSlotsForBot`, devolvendo `{ free, adjacent: state.adjacentSlots }` (novo campo, padrão `{}`). Trocar o nome nas fábricas de `vi.mock`. Em `carteirinha-email.test.ts`, que não exporta a função, incluir.
- [ ] **Step 5:** `npx vitest run tests/scheduling tests/agent tests/prodoctor tests/admin tests/google tests/availability` → PASS. Testes que fixavam 4 dias mudam de propósito; qualquer outra quebra é regressão.
- [ ] **Step 6:** commit `feat(clara): enxerga todos os horários da janela e os adjacentes`.

---

### Task 3: Duração real da consulta

**Files:**
- Modify: `lib/google/availability.ts:333`, `lib/llm/agent.ts:652-672` e `:956-969`, `app/api/cron/waitlist/route.ts:134`
- Test: `tests/google/availability.test.ts`, `tests/agent/scheduling.test.ts`, `tests/agent/outsourced-booking.test.ts`, `tests/prodoctor/waitlist-cron.test.ts`

**Interfaces (Produces):**

```ts
export async function findFreeSlot(workspaceId: string, start: Date): Promise<{ durationMin: number } | null>
export async function isSlotAvailable(workspaceId: string, start: Date): Promise<boolean> // findFreeSlot !== null
```

- [ ] **Step 1: Reproduzir o erro.** Antes de mudar o código, um teste com regra de 60 min 08:00–10:00 e `isSlotAvailable(W, 08:00, 30)` esperando `true`. Rodar e confirmar que falha. Se passar, parar e avisar o usuário: a leitura do código estava errada.
- [ ] **Step 2: Testes que falham:**

```ts
it.each([20, 30, 45, 60])('findFreeSlot devolve a duração da regra: %i', async (d) => {
  // regra 08:00–12:00 com slot_duration d
  expect(await findFreeSlot(WORKSPACE, MONDAY_8H)).toEqual({ durationMin: d })
})
it('horário ocupado ou fora da grade: null')            // consulta às 08:00; e 08:07
```

  Em `scheduling.test.ts`, com `state.slotDuration = 60`: o insert em `appointments` tem `duration_min: 60` e `createEvent` recebe `durationMin: 60`. Com `findFreeSlot` rejeitando: insere com `duration_min: 30`. Em `outsourced-booking.test.ts`: o pedido usa 60. Em `waitlist-cron.test.ts`: entrada da Clara com horário numa unidade de 60 min é avisada.

- [ ] **Step 3:** rodar os quatro arquivos → FAIL.
- [ ] **Step 4: Implementar.** Em `agent.ts`, `findFreeSlot(...).catch(() => ({ durationMin: effect.duration_min }))`; `null` = horário ocupado. ProDoctor segue com 30. Remover `SLOT_DURATION_MIN` do cron. Harness: `findFreeSlot` devolve `state.slotAvailable ? { durationMin: state.slotDuration } : null` (padrão 30), exportado nas fábricas de mock; asserções sobre `isSlotAvailable` no agente passam a olhar `findFreeSlot`.
- [ ] **Step 5:** `npx vitest run tests/google tests/agent tests/prodoctor tests/scheduling` → PASS.
- [ ] **Step 6:** commit `fix(clara): marca com a duração configurada na unidade`.

---

### Task 4: Rotina de oferta no prompt

**Files:**
- Modify: `lib/bot/prompt-builder.ts` (`BuildPromptInput`, `formatSlotsByDay` em 222-234, `workingDaysSection`, `slotsSection`, `noSlotBranch`, `stable`, `dynamic`), `lib/llm/agent-reply.ts:35-69`
- Test: `tests/agent/prompt-builder.test.ts`, `tests/agent/prompt-cache-split.test.ts`, snapshots

**Interfaces:**
- Consumes: `formatOffers` (Task 1), `ctx.adjacentSlotsByUnit` e `slotsWindowEnd` (Task 2).
- Produces: `BuildPromptInput` ganha `adjacentSlotsByUnit?: Record<string, SlotsByDay>` e `slotsLoadedUntil?: string`.

- [ ] **Step 1: Testes que falham:**

```ts
it('mostra a oferta calculada e nenhum horário é omitido', () => {
  const times = ['08:00', '08:30', '09:00', '09:30', '10:00', '10:30', '11:00', '17:00']
  const prompt = build({}, { freeSlotsByUnit: { w1: { '2025-09-15': times } }, adjacentSlotsByUnit: { w1: { '2025-09-15': ['09:30'] } } })
  expect(prompt).toContain('1ª oferta: 08:00 | 2ª oferta: 09:30')
  expect(prompt).toContain('fim 17:00')
  expect(prompt).not.toMatch(/\(e mais \d+\)/)
})
it('a rotina está na parte fixa e a pergunta aberta saiu', () => {
  const { stable, dynamic } = buildSystemPromptParts(input())
  expect(stable).toContain('## Como oferecer horários')
  expect(dynamic).not.toContain('## Como oferecer horários')
  expect(stable).not.toContain('Pergunte qual dia e horário o paciente prefere')
  expect(stable).not.toContain('até 3 horários')
})
it('só unidades externas: sem a rotina')            // stable não contém o título
it('informa até quando os horários foram carregados')  // slotsLoadedUntil '2025-10-20' → dynamic contém 'Horários carregados até 20/10/2025', stable não
it('agenda aberta termina antes da janela: sem a linha') // bookingOpenUntil '2025-10-01'
it('lista de espera só com o módulo')               // LISTA_ESPERA presente/ausente conforme waitlistEnabled
```

  Substituir o teste do `e mais 2` pelo primeiro acima. No teste de cache existente, acrescentar `adjacentSlotsByUnit` e `slotsLoadedUntil` diferentes entre `a` e `b`: `stable` continua igual.

- [ ] **Step 2:** `npx vitest run tests/agent/prompt-builder.test.ts tests/agent/prompt-cache-split.test.ts` → FAIL.
- [ ] **Step 3: Fluxo e rotina.** No "Fluxo de agendamento", os passos "Pergunte qual dia e horário" e "Verifique se o dia/horário" viram um só: `Ofereça o horário seguindo "Como oferecer horários" abaixo.` (manter a remissão a "Dias de atendimento"; renumerar). O passo de confirmação começa com `Depois que o paciente aceitar o horário, confirme:`. Logo após o fluxo, quando há unidade que não é externa, entra este texto:

```
## Como oferecer horários — IMPORTANTE
Aja como uma secretária experiente: ofereça um horário por vez, sem expor a agenda. Em "Horários disponíveis", cada data já traz a 1ª e a 2ª oferta e os horários por período. Use essa ordem, não escolha outra.
Se o paciente já disse data, turno, período ou hora, essa preferência vem primeiro: ofereça direto o primeiro horário livre que atende ao pedido, sem passar pelas etapas nem perguntar de novo.
Sem preferência, siga as etapas:
1. Ofereça só a 1ª oferta da data mais próxima, com dia da semana, data e hora. Ex.: "Posso agendar para sexta-feira, dia 8 de janeiro, às 8h. Fica bom para você?"
2. Se ele recusar sem dizer o que prefere, ofereça a 2ª oferta da mesma data. Se não houver 2ª oferta, vá para a etapa 5.
3. Se quiser outro horário ou mais tarde no mesmo dia, pergunte se prefere início, meio ou fim da manhã ou da tarde, citando só os períodos que têm vaga. Depois ofereça o primeiro horário daquele período.
4. Se recusar também a 2ª oferta sem dizer o que prefere, pergunte se prefere outro período do dia ou outra data.
5. Se não quiser aquela data e não indicar outra, vá para a próxima data com vaga e recomece da etapa 1.
Regras:
- Um horário por mensagem. Dois só quando ajudar a decidir (ex.: "9h ou 9h30").
- Nunca liste por conta própria todos os horários ou todas as datas. Se o paciente pedir outras opções ou a lista completa, informe de verdade, resumido por turno.
- Nunca diga nem insinue que a agenda está cheia ou que é a última vaga. Se perguntarem se há outros horários, diga que sim e pergunte a preferência.
- Não ofereça de novo um horário que o paciente já recusou.
- Período pedido sem vaga: diga isso e ofereça o horário mais próximo no mesmo turno; sem vaga no turno, o mais próximo no dia.
- Só peça dados cadastrais depois que o paciente aceitar um horário (exceto quando outra instrução deste prompt manda perguntar o convênio antes).
- "08:00 a 11:30 (de 30 em 30 min)" significa que todos os horários desse intervalo, de 30 em 30 minutos, estão livres.
- Data depois do dia em "Horários carregados até": não diga que está sem vaga. Explique que você consegue ver a agenda até aquele dia e ofereça a data mais próxima ou passar para a equipe.
```

  Na sequência, o caso do horário pedido ocupado:
  - sem lista de espera: `- Horário pedido ocupado: diga que esse está ocupado e ofereça o mais próximo do pedido (no máximo 2): mesmo dia primeiro, depois os dias vizinhos.`
  - com lista de espera: a mesma linha, mais `Na mesma mensagem, diga que ele também pode entrar na lista de espera para ser avisado se abrir vaga no dia (e horário) que queria.` e as instruções atuais do marcador `LISTA_ESPERA` (texto da "Opção (b)" de hoje, sem mudança no formato).

- [ ] **Step 4: Demais textos.**
  - `workingDaysSection`: "sugira os horários mais próximos dentre os disponíveis" → `ofereça o horário mais próximo, conforme "Como oferecer horários"`.
  - Regras absolutas: "Respostas curtas, no máximo 3 parágrafos, sem formatação markdown" → `Respostas curtas e naturais: em geral 1 a 3 frases, com uma pergunta por vez, sem formatação markdown. Não repita o que já foi dito na conversa`.
  - Acrescentar: `Só se apresente na primeira mensagem da conversa. Depois disso, nunca se apresente nem cumprimente de novo como se a conversa estivesse começando`.
  - Acrescentar em "Formato de confirmação": `Nunca escreva que a consulta está agendada, marcada, reservada ou confirmada sem incluir a linha AGENDAMENTO_CONFIRMADO na mesma resposta: sem ela, nada é registrado.`
  - Primeira mensagem: ao fim, `Se o paciente já pediu consulta, faça isso na mesma mensagem, em poucas frases.`
  - `dynamic`: `Horários carregados até DD/MM/AAAA.` por unidade não externa, omitida se `bookingOpenUntil` for igual ou anterior. `agent-reply.ts` passa `slotsLoadedUntil: slotsWindowEnd(ctx.now)`.
- [ ] **Step 5:** rodar os testes do Step 2 → PASS. Depois `npx vitest run tests/agent tests/scheduling tests/admin`. Atualizar snapshots com `-u` só depois de ler o diff e confirmar que ele traz apenas as mudanças desta task.
- [ ] **Step 6:** commit `feat(clara): oferece um horário por vez, na ordem calculada`.

---

### Task 5: Trava do "agendado" sem registro

**Files:**
- Create: `lib/bot/booking-claim.ts`
- Modify: `lib/llm/agent-plan.ts` (mensagens, `BlockReason`, cálculo de `fixed`), `lib/bot/simulator-format.ts:81-97`
- Test: `tests/agent/booking-claim.test.ts`, `tests/agent/scheduling.test.ts`

**Interfaces (Produces):**

```ts
export function claimsNewBooking(text: string, upcoming: { label: string }[]): boolean
export const UNREGISTERED_BOOKING_MESSAGE = 'Ainda não registrei sua consulta no sistema. Posso confirmar o horário que combinamos?'
// BOOKING_FAILED_MESSAGE passa a:
'Poxa, esse horário acabou de ser ocupado. Quer que eu veja o próximo disponível?'
// BlockReason ganha 'booking_not_registered'
```

- [ ] **Step 1: Testes que falham** (`const APPT = [{ label: 'quinta-feira, 14 de janeiro de 2027 às 14:00 — status: agendada' }]`):

```ts
it.each([
  'Prontinho! Sua consulta está agendada para sexta-feira, 8 de janeiro, às 8h.',
  'Agendado! Te espero sexta às 8h.', 'Marquei para você na sexta, às 8h.',
  'Seu horário ficou reservado para 08/01 às 8h.', 'Consulta confirmada para sexta às 8h!',
])('acusa: %s', (t) => expect(claimsNewBooking(t, [])).toBe(true))

it.each([
  'Posso agendar sua consulta para sexta-feira, dia 8 de janeiro, às 8h?',
  'Quer que eu deixe agendado para sexta às 8h?', 'Sua consulta ainda não está agendada.',
  'Assim que a consulta estiver marcada, você recebe um lembrete.',
  'Para deixar sua consulta agendada, me envia seu nome completo.',
  'Não encontrei consulta agendada no seu nome.', 'Esse horário já está reservado para outro paciente.',
  'Sua consulta foi cancelada.',
])('não acusa: %s', (t) => expect(claimsNewBooking(t, [])).toBe(false))

it('consulta existente', () => {
  expect(claimsNewBooking('Sua consulta está marcada para 14 de janeiro de 2027, às 14h.', APPT)).toBe(false)
  expect(claimsNewBooking('Sim, sua consulta está confirmada.', APPT)).toBe(false)
  expect(claimsNewBooking('Pronto, sua consulta está agendada para 20 de janeiro às 9h.', APPT)).toBe(true)
})
```

  Em `scheduling.test.ts`:
  - resposta "Agendado! Sexta às 8h." sem marcador → paciente recebe `UNREGISTERED_BOOKING_MESSAGE`, nenhum insert em `appointments`;
  - a mesma frase com marcador e gravação ok → frase original;
  - a mesma frase junto de `[HANDOFF]` → a frase não é enviada e a transferência acontece;
  - marcador bloqueado por falta de convênio → vale a mensagem do convênio, não a da trava.

- [ ] **Step 2:** `npx vitest run tests/agent/booking-claim.test.ts tests/agent/scheduling.test.ts` → FAIL.
- [ ] **Step 3: `claimsNewBooking`.** Avaliar frase por frase, sem acento e em minúsculas. Ignorar frase com `?`, negação ou condição (`nao`, `ainda`, `assim que`, `quando`, `se`, `para deixar`, `depois que`, `outro paciente`, `outra pessoa`). Acusar com verbo em primeira pessoa (`agendei|marquei|reservei`), particípio isolado no início (`agendado|marcado|reservado|confirmado`) ou `consulta|horario|agendamento` seguido, em até 60 caracteres, de `agendad|marcad|reservad|confirmad` + `o|a`. Com consulta futura: não acusar se a frase não cita data, ou se a data (`14 de janeiro` ou `14/01`) é a de alguma delas.
- [ ] **Step 4: `planEffects`.** A trava vale quando `claimsNewBooking(markers.messageForPatient, ctx.upcomingAppointments)` e não há efeito `book`, `outsourced_request`, solicitação externa, outra mensagem fixa nem `discountFlagged`. Registrar `{ kind: 'blocked', reason: 'booking_not_registered' }` e um `console.warn` só com o id da conversa. Sem handoff: `fixed = UNREGISTERED_BOOKING_MESSAGE`. Com handoff: `messageForPatient = ''`. Simulador: `Bloqueado: a Clara disse que agendou sem registrar. A mensagem foi trocada por um pedido de confirmação`.
- [ ] **Step 5:** `npx vitest run tests/agent tests/admin tests/prodoctor` → PASS.
- [ ] **Step 6:** commit `feat(clara): não diz "agendado" sem registro no sistema`.

---

### Task 6: Conversas reais e fechamento

**Files:**
- Create: `scripts/clara-oferta-eval.ts` (manual; mesmo formato e avisos de `scripts/redteam-bot.ts`)

- [ ] **Step 1: Script.** Usa `buildSystemPromptParts`, `wrapPatientMessage` e `BOT_MODEL` com `effort: 'low'`, agenda fictícia em memória, sem banco nem WhatsApp. Agenda: 08/01/2027 livre 08:00, 08:30, 09:00, 09:30, 10:30, 17:00 (adjacentes 09:30 e 10:30) e 11/01/2027 livre 08:00, 14:00. "Agora": 07/01/2027 10h. Imprime a conversa e confere:

| Conversa (falas do paciente) | Esperado na última resposta |
|---|---|
| "Quero marcar uma consulta" | cita 8h; nenhum outro horário |
| + "Esse não dá" | cita 9h30; não cita 8h30 |
| + "Também não" | pergunta período ou outra data |
| "Quero marcar" / "Tem mais tarde nesse dia?" | pergunta o período |
| … / "Fim da tarde" | cita 17h |
| "Quero marcar" / "Sexta não posso" | cita 11/01 às 8h |
| "Tem dia 11 à tarde?" | cita 14h direto |
| "Dia 8 às 10h" | diz ocupado; no máximo 2 horários, entre 9h30 e 10h30 |
| "Me manda todos os horários do dia 8" | cita os 6 |
| "Tem vaga em março?" | não diz que está sem vaga |
| "Quero marcar" / "Pode ser" | não diz "agendado" sem marcador |

- [ ] **Step 2:** pedir o ok do usuário para o gasto. Rodar com `ANTHROPIC_BASE_URL` removida do ambiente: `npx tsx scripts/clara-oferta-eval.ts`, 3 vezes. Aceite: todas as linhas passam nas 3. Falhou: ajustar o texto da Task 4 e repetir.
- [ ] **Step 3:** `npx tsx scripts/redteam-bot.ts` → sem piora em relação à `dev`.
- [ ] **Step 4:** `npx vitest run`, `npx tsc --noEmit`, `npx eslint` nos arquivos tocados e `npm run build`. Comparar com a linha de base da preparação.
- [ ] **Step 5:** testar no simulador (`/admin`), pelo navegador, as três primeiras conversas numa unidade de teste.
- [ ] **Step 6:** commit `test(clara): avaliação manual da oferta de horários`.
- [ ] **Step 7: Antes do deploy.** Com o ok do usuário para ler o prod, só leitura: listar `workspaces.bot_instructions`, `bot_config.tone_of_voice` e `bot_config.welcome_message` e apontar textos que contradigam a rotina (ex.: "ofereça três horários"). Conferir os nomes das colunas em `supabase/schema.sql`. Não alterar nada: levar a lista ao usuário.
