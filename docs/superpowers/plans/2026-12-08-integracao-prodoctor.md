# Integração com o ProDoctor — plano de implementação

> **Para agentes:** SUB-SKILL OBRIGATÓRIA: use superpowers:subagent-driven-development (recomendado) ou superpowers:executing-plans para implementar tarefa por tarefa. Os passos usam checkbox (`- [ ]`).

**Objetivo:** numa unidade com ProDoctor ligado, a Clara oferece horários do ProDoctor e marca/desmarca lá antes de confirmar ao paciente; o cliente conecta chave + senha por unidade em /configuracoes.

**Arquitetura:** módulo novo `lib/prodoctor/` (cliente HTTP, conexão, catálogo, horários, pacientes, marcação). O agente da Clara troca a fonte de horários e o ramo de marcação/cancelamento quando `UnitContext.prodoctorEnabled`. Credenciais criptografadas em `prodoctor_connections`, acessadas só pelo admin client em rotas que exigem owner/admin.

**Stack:** Next.js 16.3.1 (App Router), TypeScript, Supabase (Postgres + RLS), Vitest, PGlite (teste de migration).

**Spec:** `docs/superpowers/specs/2026-12-08-integracao-prodoctor-design.md` — leia antes de qualquer tarefa.

## Restrições globais

- Seguir `AGENTS.md`. Antes de criar rota, ler `node_modules/next/dist/docs/` (route handlers, `params` é `Promise`).
- Sem dependências novas.
- Nenhum teste chama a API real do ProDoctor; `fetch` é sempre mockado.
- Chave e senha nunca em texto puro no banco, em `console.*`, no Sentry ou em resposta JSON. Criptografar com `encryptToken`/`decryptToken` de `lib/crypto.ts`.
- Cabeçalhos em toda chamada: `X-APIKEY`, `X-APIPASSWORD`, `X-APITIMEZONE: -03:00`, `X-APITIMEZONENAME: America/Sao_Paulo`, `Content-Type: application/json`.
- Base URL: `https://open-api.prodoctor.net` (constante `PRODOCTOR_BASE_URL`, sobrescrevível por `process.env.PRODOCTOR_BASE_URL`).
- Datas na API: `DD/MM/YYYY`; hora `HH:mm`; fuso `America/Sao_Paulo`.
- Cache de horários: 2 minutos. Timeout por chamada: 8 s. Em `429`, não repetir na mesma requisição.
- Mensagens ao usuário em português; comentários de código em português, no estilo do repositório.
- Commits na branch `feat/integracao-prodoctor`, terminando com `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Não abrir PR.
- Rodar só os testes da tarefa (`npx vitest run <arquivo>`); `npm run lint` só nos arquivos tocados (`npx eslint <arquivos>`).

## Foco da revisão

Casos que a spec implica e que mais provavelmente vão morder; cada um tem teste na tarefa indicada.

1. ProDoctor responde 200 com `message.system`/`message.model` preenchido e `payload` vazio na escrita → tratar como falha, nunca como marcado (Tarefa 2, `envelope com erro em 200 vira ProdoctorValidationError`; Tarefa 6, `Inserir 200 sem payload.agendamento não confirma`).
2. Horário oferecido em cache foi ocupado pela recepção → revalidação sem cache recusa e a Clara manda `BOOKING_FAILED_MESSAGE` (Tarefa 6 e Tarefa 8, `horário sumiu na revalidação`).
3. Mesmo telefone, outra pessoa (mãe/filho) → cria paciente novo, não reaproveita (Tarefa 5, `telefone igual com nome diferente cria paciente`).
4. Desmarcar quando o paciente no ProDoctor naquele horário é outro → não desmarca, handoff (Tarefa 6, `Desmarcar recusa paciente diferente`).
5. Remarcação: desmarcou a antiga e a nova falhou → handoff urgente, consulta antiga marcada `cancelado` (Tarefa 8, `remarcação com falha na nova avisa a equipe`).

---

## Mapa de arquivos

| Arquivo | Responsabilidade |
|---|---|
| `supabase/migration_prodoctor.sql` (novo) | Tabelas `prodoctor_connections`, `prodoctor_insurer_map`, `prodoctor_patients`; colunas ProDoctor em `appointments` |
| `supabase/schema.sql` | Mesmo conteúdo, para reset |
| `types/database.ts` | Tipos das tabelas/colunas novas; `HandoffTriggerReason` ganha `'prodoctor_falha'` |
| `lib/prodoctor/client.ts` (novo) | `prodoctorRequest`, erros tipados, formato de data |
| `lib/prodoctor/connection.ts` (novo) | Ler conexão decriptada, gravar último erro/sucesso |
| `lib/prodoctor/catalog.ts` (novo) | Listar locais, médicos, convênios |
| `lib/prodoctor/slots.ts` (novo) | Horários livres por dia + cache |
| `lib/prodoctor/patients.ts` (novo) | `findOrCreateProdoctorPatient` |
| `lib/prodoctor/booking.ts` (novo) | `bookOnProdoctor`, `cancelOnProdoctor` |
| `lib/prodoctor/notify.ts` (novo) | Handoff + push quando o ProDoctor falha |
| `lib/bot/config.ts` | `UnitContext.prodoctorEnabled`; campos obrigatórios forçados |
| `lib/llm/agent-context.ts` | Horários de unidades ProDoctor; `prodoctorUnavailableUnitIds` |
| `lib/bot/prompt-builder.ts` | Aviso de ProDoctor indisponível |
| `lib/llm/agent-plan.ts` | `ApplyOutcome.prodoctorFailed`; mensagem fixa |
| `lib/llm/agent.ts` | Ramo ProDoctor em `bookAppointment` e `cancelAppointment` |
| `app/api/appointments/[id]/route.ts` | Consulta ProDoctor somente leitura |
| `app/api/cron/waitlist/route.ts` | Pula unidades ProDoctor |
| `app/api/prodoctor/**` (novo) | Rotas de configuração |
| `components/configuracoes/ProdoctorCard.tsx` (novo) | Card + painel da unidade |
| `components/configuracoes/SettingsClient.tsx`, `app/(dashboard)/configuracoes/page.tsx` | Montar o card |
| `components/locais/UnitBotSummary.tsx`, `app/(dashboard)/locais/[id]/page.tsx` | "Agenda: ProDoctor" + aviso |
| `app/(admin)/admin/accounts/[id]/workspaces/page.tsx` | Selo ProDoctor + último erro |
| `scripts/prodoctor-smoke.ts` (novo) | Smoke test manual contra contrato real |

---

### Tarefa 1: Migration, schema e tipos

**Arquivos:**
- Criar: `supabase/migration_prodoctor.sql`
- Modificar: `supabase/schema.sql` (anexar o mesmo DDL junto das tabelas de workspace), `types/database.ts`
- Teste: `tests/prodoctor/migration.test.ts`

**Interfaces — produz:**
- `prodoctor_connections`: `workspace_id uuid pk → workspaces on delete cascade`, `account_id uuid not null → accounts`, `enabled boolean not null default false`, `api_key_enc text not null`, `api_password_enc text not null`, `api_key_last4 text`, `local_codigo int`, `local_nome text`, `usuario_codigo int`, `usuario_nome text`, `particular_convenio_codigo int`, `particular_convenio_nome text`, `slots_cache jsonb`, `slots_cached_at timestamptz`, `last_error text`, `last_error_at timestamptz`, `last_ok_at timestamptz`, `created_at`/`updated_at timestamptz default now()`, `updated_by uuid`.
- Trigger `before insert or update`: `account_id := (select account_id from workspaces where id = new.workspace_id)` e `updated_at := now()`.
- Check: `enabled = false or (local_codigo is not null and usuario_codigo is not null)`.
- `prodoctor_insurer_map(workspace_id uuid → workspaces cascade, insurer_id uuid → health_insurers cascade, convenio_codigo int not null, convenio_nome text, primary key (workspace_id, insurer_id))`.
- `prodoctor_patients(workspace_id uuid → workspaces cascade, patient_id uuid → patients cascade, paciente_codigo int not null, created_at, primary key (workspace_id, patient_id))`.
- `appointments` + `prodoctor_local_codigo int`, `prodoctor_usuario_codigo int`, `prodoctor_paciente_codigo int`.
- RLS ligada nas três tabelas **sem nenhuma policy** (só o service role lê/escreve; as rotas filtram colunas). `revoke all ... from anon, authenticated`.
- `types/database.ts`: Row/Insert/Update das três tabelas e das colunas novas; `HandoffTriggerReason` com `| 'prodoctor_falha'`.

- [ ] **Passo 1: Teste PGlite** no molde de `tests/outsourced/migration.test.ts` (cria `accounts`, `workspaces`, `health_insurers`, `patients`, `appointments` mínimos, papéis `anon`/`authenticated`, aplica a migration duas vezes). Testes:
  - `aplica duas vezes sem erro` (migration idempotente: `if not exists`, `drop ... if exists`).
  - `preenche account_id pelo workspace`.
  - `recusa enabled sem local e médico` (insert com `enabled=true, local_codigo=null` lança).
  - `authenticated não lê prodoctor_connections` (`set role authenticated; select` retorna 0 linhas).
- [ ] **Passo 2:** `npx vitest run tests/prodoctor/migration.test.ts` → FAIL (arquivo não existe).
- [ ] **Passo 3:** escrever a migration, copiar para `schema.sql`, atualizar `types/database.ts`.
- [ ] **Passo 4:** rodar o teste → PASS; `npx tsc --noEmit -p .` sem erros novos.
- [ ] **Passo 5:** commit `ProDoctor: migration das conexões, convênios e pacientes`.

---

### Tarefa 2: Cliente HTTP

**Arquivos:** criar `lib/prodoctor/client.ts`; teste `tests/prodoctor/client.test.ts`

**Interfaces — produz:**
```ts
export interface ProdoctorCredentials { apiKey: string; apiPassword: string }
export class ProdoctorError extends Error { status: number | null }
export class ProdoctorAuthError extends ProdoctorError {}        // 401/403
export class ProdoctorRateLimitError extends ProdoctorError {}   // 429
export class ProdoctorUnavailableError extends ProdoctorError {} // 5xx, timeout, rede, JSON inválido
export class ProdoctorValidationError extends ProdoctorError {   // 400 ou 200 com message.system/model
  alerts: { titulo: string; mensagem: string; tipo: number }[]
}
export async function prodoctorRequest<T>(
  creds: ProdoctorCredentials,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,             // ex.: '/api/v1/Agenda/Livres'
  body?: unknown
): Promise<T>               // devolve envelope.payload
export function toProdoctorDate(isoDate: string): string        // 'AAAA-MM-DD' → 'DD/MM/AAAA'
export function fromProdoctorDate(br: string): string           // 'DD/MM/AAAA' (ou ISO com hora) → 'AAAA-MM-DD'
export function prodoctorErrorText(err: unknown): string        // texto curto pt-BR p/ last_error e tela
```
Regras: `message.suprimirAlerta` não vazio → `ProdoctorValidationError` com `alerts`, mesmo em 200. `message.system.message` ou `message.model[].errors` preenchidos → `ProdoctorValidationError` com essas mensagens concatenadas. Timeout via `AbortSignal.timeout(8000)`. A mensagem do erro nunca inclui cabeçalhos. `prodoctorErrorText`: Auth → "Chave ou senha do ProDoctor recusadas (ou contrato inativo)."; RateLimit → "Limite de requisições do ProDoctor atingido."; Unavailable → "ProDoctor fora do ar ou sem resposta."; Validation → a mensagem do ProDoctor.

- [ ] **Passo 1: Testes** (mock de `global.fetch` com `vi.spyOn`):
  - `envia cabeçalhos de auth e fuso` (confere os 4 cabeçalhos e o JSON do corpo).
  - `devolve payload em 200`.
  - `401 vira ProdoctorAuthError`; `429 vira ProdoctorRateLimitError`; `500 vira ProdoctorUnavailableError`; `fetch rejeitado vira ProdoctorUnavailableError`.
  - `envelope com erro em 200 vira ProdoctorValidationError` (`{ payload: null, message: { system: { message: 'Horário ocupado' } } }` → `.message` contém "Horário ocupado").
  - `suprimirAlerta vira ProdoctorValidationError com alerts`.
  - `erro não expõe a senha` (`String(err)` e `err.message` não contêm a senha).
  - `toProdoctorDate('2026-12-09') === '09/12/2026'`; `fromProdoctorDate('09/12/2026') === '2026-12-09'`; `fromProdoctorDate('2026-12-09T00:00:00') === '2026-12-09'`.
- [ ] **Passo 2:** rodar → FAIL.
- [ ] **Passo 3:** implementar.
- [ ] **Passo 4:** rodar → PASS.
- [ ] **Passo 5:** commit `ProDoctor: cliente HTTP com erros tipados`.

---

### Tarefa 3: Conexão e catálogo

**Arquivos:** criar `lib/prodoctor/connection.ts`, `lib/prodoctor/catalog.ts`; testes `tests/prodoctor/connection.test.ts`, `tests/prodoctor/catalog.test.ts`

**Interfaces — consome:** Tarefa 1 (tabelas), Tarefa 2 (`prodoctorRequest`, `ProdoctorCredentials`, `prodoctorErrorText`).

**Interfaces — produz:**
```ts
// connection.ts
export interface ProdoctorConnection extends ProdoctorCredentials {
  workspaceId: string
  enabled: boolean
  localCodigo: number
  usuarioCodigo: number
  particularConvenioCodigo: number | null
}
/** Conexão ligada e completa, decriptada; null se não existe, desligada, incompleta ou tabela ausente. */
export async function loadProdoctorConnection(supabase: SupabaseAdmin, workspaceId: string): Promise<ProdoctorConnection | null>
export async function recordProdoctorResult(supabase: SupabaseAdmin, workspaceId: string, err: unknown | null): Promise<void>
// err null → last_ok_at = now; senão last_error = prodoctorErrorText(err), last_error_at = now. Nunca lança.
export async function loadProdoctorInsurerMap(supabase: SupabaseAdmin, workspaceId: string): Promise<Map<string, number>> // insurer_id → convenio_codigo

// catalog.ts
export interface CatalogItem { codigo: number; nome: string }
export async function listLocais(creds: ProdoctorCredentials): Promise<CatalogItem[]>     // POST /api/v1/LocaisProDoctor { quantidade: 5000, somenteAtivos: true }
export async function listUsuarios(creds: ProdoctorCredentials): Promise<CatalogItem[]>   // POST /api/v1/Usuarios { quantidade: 5000, somenteAtivos: true }
export async function listConvenios(creds: ProdoctorCredentials, filtro: { localCodigo?: number; usuarioCodigo?: number }): Promise<CatalogItem[]> // POST /api/v1/Convenios
```
Os nomes das listas no payload: confira no swagger (`components.schemas` das respostas dessas rotas) e use o campo de array correspondente; ordenar por `nome`.

- [ ] **Passo 1: Testes:**
  - `loadProdoctorConnection devolve credenciais decriptadas` (linha com `api_key_enc = encryptToken('k')` → `apiKey === 'k'`; `TOKEN_ENCRYPTION_KEY` de teste em `beforeEach`).
  - `loadProdoctorConnection devolve null desligada`, `... null sem médico`, `... null com erro de tabela`.
  - `recordProdoctorResult grava last_error sem lançar` (update falhando não lança).
  - `listConvenios envia filtro de local e médico` (corpo contém `localProDoctor: { codigo: 3 }`, `usuario: { codigo: 7 }`).
  - `listLocais ordena por nome`.
- [ ] **Passo 2:** FAIL. **Passo 3:** implementar. **Passo 4:** PASS.
- [ ] **Passo 5:** commit `ProDoctor: conexão decriptada e catálogo`.

---

### Tarefa 4: Horários livres com cache

**Arquivos:** criar `lib/prodoctor/slots.ts`; teste `tests/prodoctor/slots.test.ts`

**Interfaces — consome:** `ProdoctorConnection`, `prodoctorRequest`, `toProdoctorDate`, `fromProdoctorDate`, `recordProdoctorResult`; `botSlotsLookaheadDays()` de `lib/google/availability.ts`.

**Interfaces — produz:**
```ts
export const PRODOCTOR_SLOTS_TTL_MS = 2 * 60 * 1000
/** { 'AAAA-MM-DD': ['HH:mm', ...] } a partir de amanhã (fuso SP), até `maxDays` dias com vaga,
 *  sem passar de `openUntil` (null = sem limite) nem de botSlotsLookaheadDays(). Usa cache. Lança erros do cliente. */
export async function getProdoctorFreeSlotsByDay(
  supabase: SupabaseAdmin, conn: ProdoctorConnection, now: Date,
  opts: { maxDays: number; openUntil: string | null }
): Promise<Record<string, string[]>>
/** Revalidação sem cache: o horário (data+hora SP) ainda está livre? Lança erros do cliente. */
export async function isProdoctorSlotFree(conn: ProdoctorConnection, start: Date): Promise<boolean>
export async function invalidateProdoctorSlots(supabase: SupabaseAdmin, workspaceId: string): Promise<void>
```
Chamada: `POST /api/v1/Agenda/Livres` com `{ quantidade: 5000, periodo: { dataInicial, dataFinal }, usuario: { codigo }, localProDoctor: { codigo } }`. O cache guarda o resultado bruto do período (`slots_cache = { from, to, byDay }`); serve se `slots_cached_at` < TTL e o período pedido estiver contido. Horários ordenados, sem duplicatas; filtra os que caem em local/médico diferentes (defensivo).

- [ ] **Passo 1: Testes** (fetch mockado; `now = 2026-12-08T12:00-03:00`):
  - `agrupa por dia e respeita maxDays`.
  - `começa amanhã` (horário de hoje no retorno é descartado).
  - `corta em openUntil`.
  - `usa o cache dentro de 2 minutos` (segunda chamada não chama fetch).
  - `ignora cache vencido`.
  - `isProdoctorSlotFree consulta só o dia e não usa cache` (período `09/12/2026`–`09/12/2026`; `true` se `hora === '14:00'` estiver no retorno).
  - `erro do cliente propaga`.
- [ ] **Passo 2:** FAIL. **Passo 3:** implementar. **Passo 4:** PASS.
- [ ] **Passo 5:** commit `ProDoctor: horários livres com cache de 2 minutos`.

---

### Tarefa 5: Paciente no ProDoctor

**Arquivos:** criar `lib/prodoctor/patients.ts`; teste `tests/prodoctor/patients.test.ts`

**Interfaces — produz:**
```ts
export interface ProdoctorPatientInput {
  patientId: string; fullName: string; birthDate: string /* AAAA-MM-DD */
  phone: string /* E.164 sem + ou como guardado em patients.phone */; cpf: string | null; email: string | null
}
export type FindPatientResult = { kind: 'found' | 'created'; codigo: number } | { kind: 'ambiguous' }
export async function findOrCreateProdoctorPatient(
  supabase: SupabaseAdmin, conn: ProdoctorConnection, input: ProdoctorPatientInput
): Promise<FindPatientResult>
```
Ordem (spec, "patients.ts"): (1) `prodoctor_patients` do par workspace+paciente; (2) CPF → `POST /api/v1/Pacientes { termo: cpf, campo: <CPF> }`, um resultado → usa; (3) telefone (DDD+número, sem 55) → só resultados com nome normalizado igual (sem acento, minúsculas, espaços colapsados) **e** `dataNascimento` igual; um → usa; mais de um → `ambiguous`; (4) senão `POST /api/v1/Pacientes/Inserir` com `paciente: { nome, dataNascimento (DD/MM/AAAA), cpf, correioEletronico, telefone1: { tipoTelefone: { codigo: <celular> }, numero } }`. Valores do enum `campo` e o código do tipo "celular": pegar no swagger (`CampoBuscaPaciente`, `/api/v1/Dominios/TiposTelefone`) e fixar como constantes comentadas. Sempre grava `prodoctor_patients` ao achar/criar.

- [ ] **Passo 1: Testes:**
  - `usa código já guardado sem chamar a API`.
  - `acha por CPF`.
  - `telefone igual com nome e nascimento iguais reaproveita` (nome com acento/caixa diferente ainda bate).
  - `telefone igual com nome diferente cria paciente` (mãe/filho) — confere chamada a `Pacientes/Inserir`.
  - `dois resultados que batem devolve ambiguous` e não insere.
  - `grava prodoctor_patients após criar`.
- [ ] **Passo 2:** FAIL. **Passo 3:** implementar. **Passo 4:** PASS.
- [ ] **Passo 5:** commit `ProDoctor: busca ou cadastro do paciente`.

---

### Tarefa 6: Marcar e desmarcar no ProDoctor

**Arquivos:** criar `lib/prodoctor/booking.ts`; teste `tests/prodoctor/booking.test.ts`

**Interfaces — consome:** Tarefas 2–5.

**Interfaces — produz:**
```ts
export type ProdoctorBookResult =
  | { ok: true; pacienteCodigo: number }
  | { ok: false; reason: 'slot_taken' }
  | { ok: false; reason: 'needs_team'; detail: string }   // texto pt-BR para a equipe
export async function bookOnProdoctor(supabase: SupabaseAdmin, conn: ProdoctorConnection, input: {
  start: Date; patient: ProdoctorPatientInput; convenioCodigo: number
  tipo: 'consulta' | 'retorno'; reason: string | null
}): Promise<ProdoctorBookResult>

export type ProdoctorCancelResult = { ok: true } | { ok: false; detail: string }
export async function cancelOnProdoctor(conn: Pick<ProdoctorConnection, 'apiKey' | 'apiPassword'>, appt: {
  localCodigo: number; usuarioCodigo: number; pacienteCodigo: number; start: Date
}): Promise<ProdoctorCancelResult>
```
`bookOnProdoctor`, em ordem: `isProdoctorSlotFree` (false → `slot_taken`) → `findOrCreateProdoctorPatient` (`ambiguous` → `needs_team` "Paciente com cadastro duplicado no ProDoctor") → `POST Agenda/Detalhar` no horário; se vier agendamento sem paciente → `PUT Agenda/Alterar`, senão `POST Agenda/Inserir`. Corpo: `localProDoctor`, `usuario`, `data`, `hora`, `paciente: { codigo }`, `convenio: { codigo }`, `tipoAgendamento: { consulta|retorno: true }`, `telefone`, `email`, `naoEnviarMsgConfirmacao: true`, `complemento: 'Agendado pela Clara (MedScale)' + (reason ? ' — ' + reason : '')`, `agendamentoAlertas: { suprimirAlertaMensagemEnviadaConfirmada: true, suprimirAlertaAlteracao: true }` (só esses dois). Sucesso só se `payload.agendamento` vier preenchido. `ProdoctorValidationError` com `alerts` → `needs_team` com os textos dos alertas. Qualquer outro erro → `needs_team` com `prodoctorErrorText`. Sempre `recordProdoctorResult` e `invalidateProdoctorSlots` no fim. Nunca lança.
`cancelOnProdoctor`: `POST Agenda/Detalhar`; paciente diferente de `pacienteCodigo` ou nenhum agendamento → `{ ok:false, detail:'No ProDoctor, esse horário está com outro paciente (ou vazio).' }`; senão `PATCH Agenda/Desmarcar` com `localProDoctor`, `usuario`, `data`, `hora`. Nunca lança.
Formato de `Detalhar` (request e onde vem o paciente): conferir no swagger (`AgendamentoIDRequest`, resposta de `/api/v1/Agenda/Detalhar`).

- [ ] **Passo 1: Testes:**
  - `horário sumiu na revalidação devolve slot_taken` e não chama Inserir.
  - `insere com convênio, tipo e naoEnviarMsgConfirmacao` (confere o corpo).
  - `agendamento vazio usa Alterar em vez de Inserir`.
  - `Inserir 200 sem payload.agendamento não confirma` → `needs_team`.
  - `alerta de feriado não é suprimido` → `needs_team` com o texto do alerta.
  - `paciente ambíguo vai para a equipe`.
  - `401 grava last_error e devolve needs_team`.
  - `Desmarcar recusa paciente diferente` (Detalhar devolve outro código → não chama Desmarcar).
  - `Desmarcar envia local, médico, data e hora`.
- [ ] **Passo 2:** FAIL. **Passo 3:** implementar. **Passo 4:** PASS.
- [ ] **Passo 5:** commit `ProDoctor: marcar e desmarcar com revalidação`.

---

### Tarefa 7: Clara enxerga a unidade ProDoctor

**Arquivos:** modificar `lib/bot/config.ts`, `lib/llm/agent-context.ts`, `lib/bot/prompt-builder.ts`, `tests/helpers/agent-harness.ts` (`UNIT.prodoctorEnabled = false`); testes `tests/agent/prodoctor-context.test.ts`, `tests/agent/prompt-builder.test.ts` (novo caso)

**Interfaces — produz:**
- `UnitContext.prodoctorEnabled: boolean` — em `getAccountUnits`, uma consulta extra `prodoctor_connections.select('workspace_id').eq('account_id', ...).eq('enabled', true)`; erro da consulta → todos `false`. Unidade com `isOutsourced` ou `schedulingMode === 'external'` → sempre `false`.
- Unidade ProDoctor: `botSettings.intakeFields` = união com `['full_name', 'birth_date', 'insurance']` (mantém a ordem canônica de `INTAKE_FIELDS`). Assim o prompt e `missingIntakeFields` exigem nome, nascimento e convênio sem código novo.
- `AgentContext.prodoctorUnavailableUnitIds: string[]` — em `buildAgentContext`, unidade ProDoctor busca horários com `loadProdoctorConnection` + `getProdoctorFreeSlotsByDay(supabase, conn, now, { maxDays: 4, openUntil: u.bookingOpenUntil ?? null })`; conexão null ou erro → `{}` e id entra na lista (e `recordProdoctorResult`). Unidades não ProDoctor seguem por `collectFreeSlots`.
- `UnitInfo` do prompt ganha `prodoctorUnavailable?: boolean`; na linha da unidade, quando true: `'Agenda indisponível agora: não ofereça nem confirme horário desta unidade. Diga que a equipe vai confirmar o horário por aqui e use [HANDOFF].'`. Passar a flag de onde o prompt é montado (`agent-reply.ts` `buildAgentPrompt`).

- [ ] **Passo 1: Testes:**
  - `getAccountUnits marca prodoctorEnabled e força nome, nascimento e convênio`.
  - `getAccountUnits ignora ProDoctor em unidade externa`.
  - `getAccountUnits segue sem a tabela` (erro na consulta → `false`).
  - `contexto usa horários do ProDoctor na unidade ligada` (mock de `@/lib/prodoctor/slots`; `collectFreeSlots`/`getFreeSlotsByDayForBot` não chamado para ela).
  - `ProDoctor fora do ar deixa a unidade sem horários e marca indisponível`.
  - prompt: `unidade ProDoctor indisponível recebe o aviso` e o snapshot padrão (`prompt-default-snapshot`) não muda.
- [ ] **Passo 2:** FAIL. **Passo 3:** implementar. **Passo 4:** PASS + `npx vitest run tests/agent` inteiro verde.
- [ ] **Passo 5:** commit `Clara: horários e dados obrigatórios nas unidades ProDoctor`.

---

### Tarefa 8: Clara marca e cancela no ProDoctor

**Arquivos:** modificar `lib/llm/agent.ts` (`bookAppointment`, `cancelAppointment`, `applyEffects`), `lib/llm/agent-plan.ts`; criar `lib/prodoctor/notify.ts`; teste `tests/agent/prodoctor-booking.test.ts`

**Interfaces — consome:** `bookOnProdoctor`, `cancelOnProdoctor`, `loadProdoctorConnection`, `loadProdoctorInsurerMap`, `UnitContext.prodoctorEnabled`.

**Interfaces — produz:**
- `agent-plan.ts`: `ApplyOutcome.prodoctorFailed: boolean`; `export const PRODOCTOR_FAILED_MESSAGE = 'Não consegui concluir a marcação no sistema da clínica agora. Já avisei a equipe, que vai confirmar com você por aqui.'`; em `resolveFinalMessage`, `prodoctorFailed` vem logo depois de `bookingFailed` (e antes de `cancellationFailed`).
- `lib/prodoctor/notify.ts`: `export async function escalateProdoctorFailure(input: { accountId: string; workspaceId: string; conversationId: string; detail: string; urgent?: boolean }): Promise<void>` — conversa `status: 'handoff', bot_paused: true, workspace_id`; insere `handoff_logs` com `trigger_reason: 'prodoctor_falha'` e o `detail`; push para a unidade (mesmo helper de `lib/outsourced/notify.ts`) com corpo `'ProDoctor: ' + detail` (prefixo `'URGENTE — '` se `urgent`). Nunca lança.
- `bookAppointment`, quando `unitById.get(effect.workspace_id)?.prodoctorEnabled`: carrega conexão (null → `escalate` + `prodoctorFailed`); resolve convênio (`effect.insurer` → mapa; sem insurer → `particularConvenioCodigo`; ausente → `escalate` "Convênio X sem correspondente no ProDoctor"); tipo = `resolveBotAppointmentType` (`'retorno'` → retorno, resto → consulta); `bookOnProdoctor`. `slot_taken` → retorna `false` (vira `BOOKING_FAILED_MESSAGE`). `needs_team` → `escalate`, `prodoctorFailed = true`, sem linha em `appointments`. `ok` → mesmo insert de hoje + `prodoctor_local_codigo`, `prodoctor_usuario_codigo`, `prodoctor_paciente_codigo`; segue receita/lista de espera/analytics/conversão; **sem** `createEvent`. Para o retorno com 3 estados, troque o retorno de `bookAppointment` para `Promise<'ok' | 'slot_taken' | 'prodoctor_failed'>` e ajuste o `case 'book'`.
- `cancelAppointment`: selecionar também as três colunas ProDoctor; se `prodoctor_paciente_codigo` não nulo → `cancelOnProdoctor` (credenciais via `loadProdoctorConnection` da unidade; null → falha) **antes** de marcar `cancelado`; falha → `escalate` e retorna `false`.
- Remarcação (`cancel` com consulta antiga + `book` novo na mesma resposta): a ordem atual dos efeitos é mantida; se o cancel ProDoctor deu certo e o book seguinte falhou (`slot_taken` ou `prodoctor_failed`), chamar `escalate` com `urgent: true` e detail "Remarcação: a consulta antiga foi desmarcada no ProDoctor e a nova não foi marcada."

- [ ] **Passo 1: Testes** (harness de `tests/helpers/agent-harness.ts`, mock de `@/lib/prodoctor/booking` e `@/lib/prodoctor/connection`; resposta do Claude com `AGENDAMENTO_CONFIRMADO`):
  - `marca no ProDoctor e grava espelho com os códigos` (insert em `appointments` tem `prodoctor_paciente_codigo`; `createEvent` não chamado).
  - `horário sumiu na revalidação` → mensagem enviada = `BOOKING_FAILED_MESSAGE`, nenhum insert.
  - `falha do ProDoctor não confirma e chama a equipe` → mensagem = `PRODOCTOR_FAILED_MESSAGE`, `escalateProdoctorFailure` chamado, nenhum insert.
  - `convênio sem correspondente vai para a equipe`.
  - `particular usa o convênio particular da conexão`.
  - `cancelamento desmarca no ProDoctor antes de cancelar`; `cancelamento recusado pelo ProDoctor não marca cancelado`.
  - `remarcação com falha na nova avisa a equipe` (`urgent: true`).
  - `unidade sem ProDoctor continua no fluxo do Google` (regressão).
- [ ] **Passo 2:** FAIL. **Passo 3:** implementar. **Passo 4:** PASS + `npx vitest run tests/agent` verde.
- [ ] **Passo 5:** commit `Clara: marca e desmarca no ProDoctor antes de confirmar`.

---

### Tarefa 9: /agenda somente leitura e lista de espera

**Arquivos:** modificar `app/api/appointments/[id]/route.ts` (PATCH e DELETE), `app/api/cron/waitlist/route.ts`, componente da /agenda que mostra as ações da consulta (localizar com `grep -rn "api/appointments/" components app/(dashboard)/agenda`); testes `tests/prodoctor/appointments-readonly.test.ts`, `tests/prodoctor/waitlist-cron.test.ts`

**Interfaces — produz:**
- `lib/prodoctor/connection.ts`: `export const PRODOCTOR_READONLY_ERROR = 'Esta consulta está no ProDoctor. Altere ou cancele por lá.'` e `export const PRODOCTOR_LOCKED_FIELDS = ['patient_name', 'patient_phone', 'scheduled_at', 'duration_min', 'status'] as const`.
- PATCH: se `current.prodoctor_paciente_codigo != null` e o corpo tem qualquer campo de `PRODOCTOR_LOCKED_FIELDS` → 400 `PRODOCTOR_READONLY_ERROR` (notas, preço, procedimento e convênio continuam editáveis). DELETE: mesma consulta → 400.
- Tela: consulta com `prodoctor_paciente_codigo` esconde cancelar/remarcar/mudar status e mostra o texto `PRODOCTOR_READONLY_ERROR`.
- Cron: depois de carregar as entradas, ler `prodoctor_connections.select('workspace_id').in('workspace_id', workspaceIds).eq('enabled', true)` (erro → conjunto vazio) e descartar entradas dessas unidades antes de `partitionWaitlist`.

- [ ] **Passo 1: Testes** (molde de `tests/outsourced/appointments-status-guard.test.ts`):
  - `PATCH recusa mudar horário de consulta ProDoctor`; `PATCH recusa cancelar`; `PATCH aceita notas`; `DELETE recusa`; `consulta sem ProDoctor segue editável`.
  - `cron da lista de espera pula unidade ProDoctor` (`getAvailableSlots` não chamado para ela).
- [ ] **Passo 2:** FAIL. **Passo 3:** implementar. **Passo 4:** PASS.
- [ ] **Passo 5:** commit `ProDoctor: consulta somente leitura na agenda e fora do aviso da lista de espera`.

---

### Tarefa 10: Rotas de configuração

**Arquivos:** criar `app/api/prodoctor/connections/route.ts` (GET), `app/api/prodoctor/connections/[workspaceId]/route.ts` (PUT), `app/api/prodoctor/test/route.ts` (POST), `app/api/prodoctor/catalog/[workspaceId]/route.ts` (GET), `app/api/prodoctor/insurer-map/[workspaceId]/route.ts` (GET, PUT); criar `lib/prodoctor/validate.ts`; testes `tests/prodoctor/routes.test.ts`

**Interfaces — produz:**
- Todas: `requireWorkspaceSession` + `requireRole(session, ['owner', 'admin'])`; workspace do caminho tem que ser da `session.accountId` e ativo (404 senão); admin client para ler/gravar.
- `GET /api/prodoctor/connections` → `{ units: Array<{ workspaceId, name, schedulingMode, isOutsourced, connected: boolean, enabled, apiKeyLast4, localCodigo, localNome, usuarioCodigo, usuarioNome, particularConvenioCodigo, particularConvenioNome, lastError, lastErrorAt, lastOkAt }> }` — **nunca** `*_enc`.
- `PUT /api/prodoctor/connections/[workspaceId]` corpo `{ apiKey?: string; apiPassword?: string; localCodigo?, localNome?, usuarioCodigo?, usuarioNome?, particularConvenioCodigo?, particularConvenioNome?, enabled?: boolean }`. Sem conexão salva, `apiKey` e `apiPassword` obrigatórios. Strings vazias = manter as salvas. `enabled: true` recusado (400) se unidade `external`/terceirizada ou sem local+médico. Grava `api_key_last4`, `updated_by`. Responde o mesmo formato de um item do GET.
- `POST /api/prodoctor/test` corpo `{ workspaceId: string; apiKey?: string; apiPassword?: string }` → usa as digitadas ou as salvas; chama `listLocais`; `{ ok: true, locais: CatalogItem[] }` ou `{ ok: false, error: prodoctorErrorText(err) }` (200 nos dois casos).
- `GET /api/prodoctor/catalog/[workspaceId]?kind=locais|usuarios|convenios` → `{ items: CatalogItem[] }`; `convenios` filtra pelo local/médico salvos. Credenciais salvas obrigatórias (400 senão).
- `GET/PUT /api/prodoctor/insurer-map/[workspaceId]` → `{ items: Array<{ insurerId, insurerName, convenioCodigo: number | null, convenioNome: string | null }> }` (todos os `health_insurers` da account); PUT recebe a mesma lista e substitui (`convenioCodigo null` = remove).
- `lib/prodoctor/validate.ts`: `parseConnectionBody(body: unknown): { ok: true; value } | { ok: false; error: string }` e `parseInsurerMapBody` — limites: chave/senha até 200 caracteres, códigos inteiros positivos, nomes até 200.

- [ ] **Passo 1: Testes:**
  - `member recebe 403`; `workspace de outra account recebe 404`.
  - `GET não devolve chave nem senha` (`JSON.stringify(res)` não contém `_enc` nem o valor).
  - `PUT criptografa e guarda os 4 últimos`.
  - `PUT sem chave numa unidade nova recusa`; `PUT com chave vazia mantém a salva`.
  - `PUT recusa ligar em unidade externa`; `PUT recusa ligar sem médico`.
  - `test devolve erro legível em 401`.
  - `insurer-map substitui o mapeamento`.
- [ ] **Passo 2:** FAIL. **Passo 3:** implementar. **Passo 4:** PASS.
- [ ] **Passo 5:** commit `ProDoctor: rotas de conexão, teste e convênios`.

---

### Tarefa 11: Telas

**Arquivos:** criar `components/configuracoes/ProdoctorCard.tsx`; modificar `components/configuracoes/SettingsClient.tsx` (montar o card dentro de `canManageIntegrations`, depois de `MetaIntegrationsCard`), `components/locais/UnitBotSummary.tsx`, `app/(dashboard)/locais/[id]/page.tsx`, `app/(admin)/admin/accounts/[id]/workspaces/page.tsx`

**Interfaces — consome:** rotas da Tarefa 10.

Comportamento (layout no esboço da spec, seção "Telas"; estilo dos cards vizinhos):
- Card lista as unidades com status (Conectado · médico · local / Não conectado / Erro: `lastError`). Botão abre o painel da unidade (inline, sem modal novo).
- Painel: chave e senha (`type="password"`, placeholder "••••1234 — deixe em branco para manter" quando já salvas); "Testar conexão"; selects de local e médico (preenchidos após teste ok ou a partir do catálogo salvo); select "Particular é o convênio"; lista de convênios do MedScale → select de convênios do ProDoctor com opção "— não atende pelo ProDoctor"; switch "Usar o ProDoctor nesta unidade" desabilitado sem local+médico e escondido (com explicação) em unidade externa/terceirizada; "Salvar". Texto de ajuda: "No ProDoctor, crie a chave da API Aberta e dê a ela as permissões Acessar, Incluir e Alterar na Agenda."
- Erros exibidos com `friendlyErrorMessage`.
- /locais/[id]: `UnitBotSummary` recebe `prodoctor: { usuarioNome: string } | null` e mostra "Agenda: ProDoctor (usuarioNome)"; acima de `AvailabilitySettings`, quando ligado: "Os horários que a Clara oferece nesta unidade vêm do ProDoctor. O expediente abaixo só serve para informar os dias de atendimento." A página lê `prodoctor_connections` com o **admin client**, selecionando só `enabled, usuario_nome` (a tabela não tem policy).
- /admin workspaces: selo "ProDoctor" e `last_error` (admin client, mesmas colunas seguras).

- [ ] **Passo 1:** implementar.
- [ ] **Passo 2:** `npx tsc --noEmit -p .` e `npx eslint` nos arquivos tocados → sem erros.
- [ ] **Passo 3:** `npm run dev` e conferir no navegador: card aparece para owner, não para member; salvar com chave falsa mostra erro do teste; switch bloqueado sem médico.
- [ ] **Passo 4:** commit `ProDoctor: card de configuração e avisos nas unidades`.

---

### Tarefa 12: Smoke test e roteiro

**Arquivos:** criar `scripts/prodoctor-smoke.ts`, `docs/prodoctor-smoke.md`

- `scripts/prodoctor-smoke.ts` (rodar com `npx tsx scripts/prodoctor-smoke.ts`): lê `PRODOCTOR_API_KEY`, `PRODOCTOR_API_PASSWORD`, `PRODOCTOR_LOCAL`, `PRODOCTOR_USUARIO`, `PRODOCTOR_CONVENIO`, `PRODOCTOR_CONFIRM=sim`. Sem `PRODOCTOR_CONFIRM=sim`, só lê (locais, médicos, convênios, livres dos próximos 7 dias) e imprime. Com confirmação: cria paciente "TESTE MEDSCALE <timestamp>", marca no primeiro horário livre via `bookOnProdoctor` (com um `supabase` stub em memória), imprime o resultado, tenta marcar o mesmo horário de novo (espera `slot_taken` ou erro), desmarca com `cancelOnProdoctor`, desmarca de novo (registra o que o ProDoctor responde). Nunca imprime a senha.
- `docs/prodoctor-smoke.md`: passo a passo para o teste acompanhado (fora do expediente, avisar a recepção, conferir na tela do ProDoctor, apagar o paciente de teste depois) e checklist de deploy: aplicar `supabase/migration_prodoctor.sql` no dev e no prod **antes** do deploy; `TOKEN_ENCRYPTION_KEY` já existe no Vercel; ligar só depois do smoke.

- [ ] **Passo 1:** escrever os dois arquivos.
- [ ] **Passo 2:** `npx tsx scripts/prodoctor-smoke.ts` sem variáveis → sai com mensagem dizendo o que falta (sem stack trace).
- [ ] **Passo 3:** commit `ProDoctor: smoke test manual e roteiro de implantação`.

---

## Verificação final

- [ ] `npx vitest run tests/prodoctor tests/agent tests/outsourced tests/waitlist` → tudo verde.
- [ ] `npx tsc --noEmit -p .` → sem erros.
- [ ] `npx eslint lib/prodoctor app/api/prodoctor components/configuracoes/ProdoctorCard.tsx lib/llm lib/bot` → sem erros.
- [ ] `npm run build` → ok.
