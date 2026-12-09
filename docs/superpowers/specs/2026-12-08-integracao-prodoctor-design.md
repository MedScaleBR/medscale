# Integração com o ProDoctor — design

Data: 2026-12-08
Referência da API: https://open-api.prodoctor.net/api-docs/index.html (spec OpenAPI em `/swagger/v1/swagger.json`)

## Intenção

Clínicas que usam o ProDoctor Cloud como **agenda oficial** querem que a Clara marque a consulta direto lá, sem a recepção redigitar nada e sem o risco de a Clara oferecer um horário que a recepção já ocupou no ProDoctor.

O cliente (owner/admin da account) escolhe, por unidade, usar o ProDoctor; cola a chave e a senha da API Aberta nas configurações; e essa credencial passa a ser usada em todas as chamadas daquela unidade.

## Objetivos

- Por unidade (workspace), o cliente conecta o ProDoctor com chave + senha, testa a conexão e escolhe o **local** e o **médico** do ProDoctor que correspondem à unidade.
- Numa unidade conectada, os horários que a Clara oferece vêm do ProDoctor (`Agenda/Livres`), não das regras de expediente nem do Google.
- Quando o paciente confirma, a consulta é gravada no ProDoctor (`Agenda/Inserir`) **antes** de a Clara dizer que está marcada. Se o ProDoctor recusar, nada é confirmado ao paciente.
- Cancelamento e remarcação feitos pela Clara desmarcam no ProDoctor (`Agenda/Desmarcar`).
- A consulta continua aparecendo no MedScale (`appointments`) como espelho, para /agenda (somente leitura), receita, lembretes e conversões da Meta seguirem funcionando.

## Fora do escopo (agora)

- Mais de um médico por unidade. Decisão do usuário: **1 médico por unidade**. O modelo de dados não deve impedir vários depois, mas nada de UI nem prompt para isso.
- Trazer para o MedScale consultas que a recepção marca direto no ProDoctor (importação/sincronização da agenda).
- Sincronizar de volta cancelamentos feitos pela recepção no ProDoctor.
- Agenda de Salas e Filas (`AgendaSalasFilas/*`), procedimentos/tabelas do ProDoctor, prontuário, faturamento.

## Anti-objetivos (falha mesmo que "funcione")

- A Clara dizer ao paciente que está marcado e a consulta não existir no ProDoctor.
- Marcar dois pacientes no mesmo horário porque o MedScale usou um horário velho.
- Marcar com o convênio errado no ProDoctor.
- Chave ou senha do ProDoctor aparecer em texto puro no banco, em log, no Sentry ou em resposta de API para o navegador.
- Estourar o limite de 120 req/min do contrato e derrubar a integração da própria clínica (o limite é por contrato, compartilhado com outras integrações dela).

## Fatos da API que moldam o design

- Autenticação: cabeçalhos `X-APIKEY` (chave) e `X-APIPASSWORD` (senha da chave). Contrato inativo → `401` com mensagem própria.
- Fuso: `X-APITIMEZONE: -03:00` e `X-APITIMEZONENAME: America/Sao_Paulo` (são o padrão, mas mandar explícito).
- Limite: 120 requisições por minuto por contrato, leitura + escrita. Excedeu → `429`.
- A chave precisa das permissões "Acessar Agenda", "Incluir na Agenda" e "Alterar na Agenda" no ProDoctor.
- Datas no formato `DD/MM/YYYY`, hora `HH:mm`.
- `POST /api/v1/LocaisProDoctor` e `POST /api/v1/Usuarios`: listam locais e usuários (médicos) para o cliente escolher.
- `POST /api/v1/Convenios`: lista convênios, filtrável por `localProDoctor` e `usuario`.
- `POST /api/v1/Agenda/Livres`: horários livres de um `usuario` num `localProDoctor` para um `periodo` (`dataInicial`/`dataFinal`). Retorna `data`, `hora`. Atenção da doc: um "agendamento vazio" aparece como livre, e nesse caso é preciso **alterar** o vazio (`PUT Agenda/Alterar`), não inserir; `Inserir` devolve erro se existir vazio na mesma data/hora/local/usuário. Recomendação da doc: `Agenda/Detalhar` antes, para saber se há vazio.
- `POST /api/v1/Agenda/Inserir`: `localProDoctor`, `usuario`, `data`, `hora`, `paciente { codigo | nome }`, `convenio { codigo }`, `tipoAgendamento { consulta | retorno ... }`, `telefone`, `email`, `complemento`, `naoEnviarMsgConfirmacao`. Pode responder com alertas suprimíveis (`message.suprimirAlerta`: limite por usuário/convênio, feriado, carteirinha vencida, paciente inativo...), que se suprimem reenviando com `agendamentoAlertas.suprimirAlerta... = true`.
- `PATCH /api/v1/Agenda/Desmarcar`: identifica o agendamento por `localProDoctor` + `usuario` + `data` + `hora`.
- `POST /api/v1/Pacientes` (busca por `termo` + `campo`: nome, CPF, telefone...) e `POST /api/v1/Pacientes/Inserir`.
- Envelope de resposta: `{ payload, message: { model[], system, suprimirAlerta[] } }`.
- Repositório de exemplos oficial: https://github.com/ProDoctorSoftware/api-aberta-exemplos

## Como funciona hoje (o que a mudança toca)

- Cada unidade tem `workspaces.scheduling_mode` (`internal` | `external`), editado em /admin pela equipe MedScale e mostrado em /locais/[id] (`UnitBotSummary`).
- `lib/llm/agent-context.ts` (`buildAgentContext`) calcula `freeSlotsByUnit` chamando `getFreeSlotsByDayForBot` (`lib/google/availability.ts`) para toda unidade não externa, a cada mensagem.
- `lib/llm/agent-plan.ts` interpreta os marcadores (`AGENDAMENTO_CONFIRMADO`, `CANCELAMENTO_CONFIRMADO`, `CONVENIO_ID`, `NOME_PACIENTE`, ...).
- `lib/llm/agent.ts` aplica: confere `isSlotAvailable`, insere em `appointments`, cria receita, tira da lista de espera, cria evento no Google (`createEvent`). Cancelamento: marca `cancelado` e cancela no Google.
- `lib/crypto.ts` (`encryptToken`/`decryptToken`, AES-256-GCM com `TOKEN_ENCRYPTION_KEY`) já protege o token da Meta.
- /configuracoes concentra integrações da account (WhatsApp, Google Agenda com calendário por unidade, Meta Ads com conta por unidade).
- Simulador da Clara (`lib/llm/simulate.ts`, /admin/clara/simulador) roda o mesmo agente sem efeitos reais.

## Abordagens consideradas

1. **Consulta ao vivo no ProDoctor (escolhida).** Horários de `Agenda/Livres` com cache curto; na confirmação, revalida e grava no ProDoctor primeiro, espelha depois. Prós: o ProDoctor dá a palavra final, sem dupla marcação; reaproveita o fluxo da Clara. Contra: a conversa depende do ProDoctor estar no ar.
2. **Sincronização periódica (cron).** Copia a agenda ocupada do ProDoctor para o MedScale e envia as consultas depois. Descartada: janela entre sincronizações permite confirmar um horário que a recepção acabou de ocupar — contradiz "ProDoctor é a agenda oficial".
3. **Google Calendar como ponte.** Descartada: depende de uma sincronização ProDoctor→Google que não controlamos e não grava nada no ProDoctor.

Escolha do usuário: **1**.

## Design

### Dados (migration `supabase/migration_prodoctor.sql`)

Tabela `prodoctor_connections` — uma linha por unidade:

- `workspace_id uuid primary key references workspaces(id) on delete cascade`
- `account_id uuid not null references accounts(id)` (preenchida/validada por trigger, como nas outras tabelas da account)
- `enabled boolean not null default false` — "usar o ProDoctor nesta unidade"
- `api_key_enc text not null`, `api_password_enc text not null` — criptografadas com `encryptToken`
- `api_key_last4 text` — só para a tela mostrar "••••1234"
- `local_codigo int`, `local_nome text`, `usuario_codigo int`, `usuario_nome text`
- `particular_convenio_codigo int` — convênio do ProDoctor usado para particular (no ProDoctor particular costuma ser um "convênio")
- `slots_cache jsonb`, `slots_cached_at timestamptz` — cache de `Agenda/Livres`
- `last_error text`, `last_error_at timestamptz`, `last_ok_at timestamptz`
- `created_at`, `updated_at`, `updated_by`

RLS: leitura e escrita só para owner/admin da account; as colunas `*_enc` nunca saem para o navegador (a API de leitura seleciona colunas explicitamente). O agente lê com o admin client.

Tabela `prodoctor_insurer_map`: `workspace_id`, `insurer_id references health_insurers(id) on delete cascade`, `convenio_codigo int`, `convenio_nome text`, PK (`workspace_id`, `insurer_id`).

Em `appointments`: `prodoctor_paciente_codigo int`, `prodoctor_synced boolean` (ou equivalente) — o par local/usuário vem da conexão e a data/hora do próprio `scheduled_at`, o que basta para `Desmarcar`. Guardar também `prodoctor_local_codigo` e `prodoctor_usuario_codigo` na consulta, para desmarcar certo mesmo se a unidade trocar de médico depois.

Tabela `prodoctor_patients(workspace_id, patient_id, paciente_codigo)`, PK (`workspace_id`, `patient_id`) — por unidade, porque unidades diferentes podem usar contratos ProDoctor diferentes, com códigos diferentes para o mesmo paciente.

"A unidade usa ProDoctor" = existe `prodoctor_connections` com `enabled = true` e local + médico escolhidos. Isso tem precedência sobre `scheduling_mode` (minha escolha: não mexer no enum do /admin; a equipe MedScale continua controlando `internal`/`external`, e o cliente liga o ProDoctor por cima de uma unidade `internal`). Ligar o ProDoctor numa unidade `external` não é permitido pela tela.

### Cliente HTTP (`lib/prodoctor/`)

- `client.ts`: `prodoctorFetch(conn, path, body)` com os cabeçalhos de auth e fuso, timeout (~8 s), parse do envelope, erros tipados (`ProdoctorAuthError` 401, `ProdoctorRateLimitError` 429, `ProdoctorValidationError` com `message.model`/`message.system`, `ProdoctorUnavailableError` 5xx/timeout). Nunca loga cabeçalhos nem corpo com a senha; `beforeSend` do Sentry não deve receber a conexão.
- `catalog.ts`: listar locais, usuários (médicos), convênios (filtrados por local + usuário).
- `slots.ts`: `getProdoctorFreeSlotsByDay(conn, from, { maxDays, openUntil })` → mesmo formato de `getFreeSlotsByDayForBot` (`{ 'AAAA-MM-DD': ['HH:mm'] }`). Cache em `slots_cache` por **2 minutos**; período pedido = amanhã até `botSlotsLookaheadDays()` (respeitando `booking_open_until` da unidade). Corta em `maxDays` dias com vaga, como hoje.
- `patients.ts`: `findOrCreatePatient(conn, patient)` — usa o código já guardado para aquele paciente MedScale naquela unidade; senão:
  1. CPF coletado → busca por CPF; um resultado → usa.
  2. Busca por telefone → só reaproveita o resultado cujo **nome e data de nascimento** batem com os coletados (normalizar acentos/caixa). Telefone igual com outra pessoa (ex.: mãe marcando para o filho no mesmo WhatsApp) **não** é reaproveitado.
  3. Nenhum reaproveitável → `Pacientes/Inserir` com nome, nascimento, telefone (celular), e-mail e CPF quando houver.
  4. Mais de um que bate nome + nascimento → **vai para a equipe** (evita prontuário errado).
  *(Minha decisão, a partir da revisão.)*
- `booking.ts`: `bookOnProdoctor(...)` e `cancelOnProdoctor(...)`.

### Fluxo da Clara numa unidade ProDoctor

1. **Contexto** (`buildAgentContext`): para unidades ProDoctor, `freeSlotsByUnit` vem de `getProdoctorFreeSlotsByDay` em vez de `collectFreeSlots`. Se o ProDoctor falhar (timeout, 401, 429), a unidade fica sem horários nessa mensagem e o prompt recebe um aviso para a Clara dizer que vai confirmar com a equipe e emitir handoff — nunca inventar horário. Os "dias de atendimento" do prompt continuam vindo do expediente cadastrado, se houver.
2. **Prompt**: unidade ProDoctor se comporta como `internal` (a Clara oferece e confirma horário). Exige nome completo, data de nascimento e convênio/particular antes de `AGENDAMENTO_CONFIRMADO` (mesmo mecanismo do ⚠️ das unidades externas / `requiredIntakeFields`).
3. **Confirmação** (`agent.ts`, ramo de booking): para unidade ProDoctor, em vez de `isSlotAvailable` + insert + Google:
   1. Resolve convênio: `CONVENIO_ID` → `prodoctor_insurer_map`; `PARTICULAR` → `particular_convenio_codigo`. Sem mapeamento → handoff com resumo, sem marcar.
   2. Revalida o horário chamando `Agenda/Livres` só daquele dia (ignora cache). Se sumiu → a resposta ao paciente diz que o horário acabou de ser ocupado e oferece os próximos livres (mesmo comportamento de hoje quando `isSlotAvailable` falha).
   3. `findOrCreatePatient`.
   4. `Agenda/Detalhar` no horário; se houver agendamento vazio, `Agenda/Alterar` preenchendo-o; senão `Agenda/Inserir`. Campos: local, usuário, data, hora, paciente, convênio, `tipoAgendamento` (consulta/retorno a partir de `resolveBotAppointmentType`; indefinido → consulta), telefone celular, e-mail, `complemento` = "Agendado pela Clara (MedScale)" + motivo se houver.
   5. Alertas suprimíveis: suprimir automaticamente só os inofensivos (`suprimirAlertaMensagemEnviadaConfirmada`, `suprimirAlertaAlteracao`). Limite de consultas, bloqueio de retorno, feriado, carteirinha vencida e paciente inativo → **não suprimir**; vai para a equipe com o texto do alerta.
   6. Só com sucesso no ProDoctor: insere o espelho em `appointments` (status `agendado`, `source: 'bot'`, campos ProDoctor preenchidos) e segue o resto como hoje (receita particular, lista de espera, analytics, conversão Meta). **Não cria evento no Google.**
   7. Falha do ProDoctor em qualquer passo → nenhuma linha em `appointments`, a Clara não confirma; handoff para a equipe com o motivo legível e `last_error` gravado na conexão.
   8. Invalida `slots_cache` da unidade.
4. **Cancelamento/remarcação**: consulta espelho com dados ProDoctor → `Agenda/Desmarcar` primeiro; com sucesso, marca `cancelado`. Falha → não marca, handoff. Remarcação = desmarca + marca, nessa ordem; se marcar falhar depois de desmarcar, handoff urgente (paciente ficou sem consulta).
5. **Confirmação e lembretes** (decisão do usuário): o MedScale continua mandando o lembrete pelo WhatsApp da Clara (`cron/reminders` sem mudança). A marcação no ProDoctor vai com `naoEnviarMsgConfirmacao: true` para o paciente não receber duas mensagens. Confirmações feitas pelo fluxo do MedScale não são enviadas ao ProDoctor (fora do escopo).
6. **Edição pela /agenda** (decisão do usuário): consulta espelho de unidade ProDoctor fica **somente leitura** no MedScale — sem cancelar, mudar horário ou status pela /agenda nem pela API `app/api/appointments/[id]` (a rota recusa com mensagem "Altere esta consulta no ProDoctor"; a tela esconde as ações e mostra o aviso). Motivo: o ProDoctor identifica a consulta só por local + médico + data + hora; se o espelho divergir, um `Desmarcar` posterior da Clara pode atingir a consulta de outro paciente. Além disso, antes de `Desmarcar`, chamar `Agenda/Detalhar` e só desmarcar se o `paciente.codigo` bater com o guardado no espelho; senão, handoff.
7. **Lista de espera** (decisão do usuário): a Clara continua podendo colocar o paciente na lista (`LISTA_ESPERA`) e a equipe vê em /lista-espera, mas o aviso automático de vaga (`app/api/cron/waitlist`) **pula** unidades ProDoctor nesta versão, porque ele lê expediente + Google, não o ProDoctor. Ler o ProDoctor no cron fica para depois.
8. **Simulador**: lê horários reais do ProDoctor (é leitura) mas nunca chama Inserir/Alterar/Desmarcar/Pacientes/Inserir; descreve o efeito como "marcaria no ProDoctor".

### Telas

**/configuracoes → card "ProDoctor"** (owner/admin), uma linha por unidade ativa:

```
ProDoctor                                         
Use a agenda do ProDoctor como agenda oficial da Clara.

Unidade Pituba        ● Conectado · Dr. Fulano · Local Pituba     [Editar]
Unidade Lauro         ○ Não conectado                              [Conectar]
```

Conectar/Editar abre um painel da unidade:

```
Chave da API      [______________]   (já salva: ••••1234 — deixe em branco p/ manter)
Senha da chave    [______________]
                  [Testar conexão]   ✓ Conectado ao contrato
Local ProDoctor   [Pituba          ▼]
Médico            [Dr. Fulano      ▼]
Particular é o convênio  [PARTICULAR ▼]
Convênios
  Unimed (MedScale)      →  [UNIMED SALVADOR ▼]
  Bradesco (MedScale)    →  [— não atende pelo ProDoctor ▼]
[ ] Usar o ProDoctor nesta unidade          [Salvar]
Último erro: 401 — chave sem permissão "Incluir na Agenda" (03/12 14:02)
```

- "Testar conexão" chama `LocaisProDoctor` com as credenciais digitadas, sem salvar. Mensagem clara para 401 (chave/senha erradas ou contrato inativo) e para falta de permissão.
- O switch "Usar o ProDoctor" só liga com local + médico escolhidos.
- Texto curto orientando: no ProDoctor, crie a chave em Configurações > API Aberta e dê as permissões Acessar/Incluir/Alterar na Agenda.

**/locais/[id]**: o `UnitBotSummary` mostra "Agenda: ProDoctor (Dr. Fulano)" quando ligado; o bloco "Expediente presencial" ganha um aviso de que os horários oferecidos vêm do ProDoctor.

**/admin** (equipe MedScale): na lista de unidades da account, um selo "ProDoctor" e o último erro, para suporte.

### Rotas

- `GET /api/prodoctor/connections` — estado por unidade, sem segredos.
- `PUT /api/prodoctor/connections/[workspaceId]` — salva (criptografa chave/senha se vierem preenchidas), local, médico, particular, enabled.
- `POST /api/prodoctor/test` — testa credenciais (digitadas ou salvas).
- `GET /api/prodoctor/catalog/[workspaceId]?kind=locais|usuarios|convenios` — listas para os selects.
- `PUT /api/prodoctor/insurer-map/[workspaceId]`.
Todas: sessão + owner/admin + workspace da account + rate limit existente.

### Limite de requisições

Por mensagem do paciente, no máximo 1 chamada por unidade ProDoctor (e 0 com cache quente). Por marcação, ~4–6 chamadas. Em `429`, não tentar de novo na mesma requisição: tratar como indisponível (handoff na confirmação, sem horários no contexto).

## Restrições

- Seguir `AGENTS.md`; Next.js 16.3.1 (ler docs em `node_modules/next/dist/docs/` antes de rotas novas).
- Migration aplicada à mão no Supabase (dev e prod) antes do deploy; `schema.sql` atualizado junto.
- Testes Vitest focados: cliente HTTP (envelope, erros), conversão de slots, findOrCreatePatient, ramo de booking/cancelamento ProDoctor no agente (com o cliente mockado), validação das rotas. Nenhum teste chama a API real.
- Sem novas dependências.
- **Teste real** (decisão do usuário): vários comportamentos não estão na doc (horário ocupado, agendamento vazio em `Detalhar`, convênio sem carteirinha, `Desmarcar` repetido). O mapeamento de erros é escrito de forma defensiva — qualquer resposta não reconhecida em escrita = falha → não confirma, handoff. Antes de ligar para um cliente: smoke test num contrato de teste do ProDoctor ou, na falta, num cliente que aceite teste acompanhado fora do expediente (marcar, conferir no ProDoctor, desmarcar). O plano inclui um roteiro para esse teste e um script de smoke que só roda com credenciais passadas por variável de ambiente.

## Decisões deixadas ao construtor

- Nome exato de arquivos/funções dentro de `lib/prodoctor/`.
- Detalhes visuais do card, seguindo o padrão dos outros cards de /configuracoes.
- Forma do aviso de "ProDoctor indisponível" no prompt.
