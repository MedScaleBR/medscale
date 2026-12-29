-- MedScale — schema completo (modelo multi-tenant: accounts → workspaces → memberships)
-- Execute no Supabase SQL Editor, na ordem exata abaixo.
-- Este arquivo substitui integralmente qualquer versão anterior — não é incremental.
-- A seção 0 abaixo apaga TUDO que já existir (tabelas, policies, triggers,
-- funções) antes de recriar do zero — não rode isto num projeto com dados
-- que você queira manter.

-- ============================================================
-- 0. RESET — apaga tudo que uma execução anterior deste script possa ter
--    criado, para este arquivo poder ser reexecutado do zero a qualquer
--    momento sem erros de "already exists".
-- ============================================================

-- Trigger em auth.users não é apagado pelo drop table das tabelas public
-- abaixo (auth.users não é uma das tabelas que este script possui).
drop trigger if exists on_auth_user_created on auth.users;

-- `cascade` aqui também remove automaticamente todas as policies, índices e
-- triggers de cada tabela — não é preciso dropar isso separadamente.
drop table if exists
  public.bot_presets,
  public.cost_events,
  public.feedback,
  public.tiss_authorization_events,
  public.tiss_authorization_items,
  public.tiss_authorizations,
  public.tiss_guides,
  public.tiss_batches,
  public.finance_suggestion_settings,
  public.finance_suggestion_dismissals,
  public.finance_goals,
  public.finance_projections,
  public.finance_investments,
  public.finance_reserve_movements,
  public.finance_reserves,
  public.finance_categories,
  public.finance_sessions,
  public.finance_entries,
  public.transcriptions,
  public.push_subscriptions,
  public.sales_whatsapp_connection,
  public.sales_leads,
  public.sales_messages,
  public.sales_push_subscriptions,
  public.handoff_hours,
  public.account_handoff_hours,
  public.clinic_confirmations,
  public.handoff_logs,
  public.rate_limit_log,
  public.webhook_logs,
  public.google_tokens,
  public.bot_config,
  public.ad_campaigns,
  public.revenue_settings,
  public.revenue_entries,
  public.procedure_catalog,
  public.return_reminder_opt_outs,
  public.return_reminder_sends,
  public.return_reminders,
  public.waitlist,
  public.availability_exceptions,
  public.availability_rules,
  public.messages,
  public.conversations,
  public.appointments,
  public.patient_insurances,
  public.insurer_procedures,
  public.health_insurers,
  public.patients,
  public.profiles,
  public.account_tasks,
  public.account_notes,
  public.medscale_admins,
  public.invites,
  public.memberships,
  public.workspaces,
  public.accounts
cascade;

drop type if exists public.transcription_status cascade;
drop type if exists public.tiss_guide_status cascade;
drop type if exists public.tiss_batch_status cascade;

drop function if exists public.is_medscale_admin() cascade;
drop function if exists public.sales_record_inbound cascade;
drop function if exists public.sales_apply_status cascade;
drop function if exists public.is_account_owner(uuid) cascade;
drop function if exists public.is_account_admin(uuid) cascade;
drop function if exists public.my_workspace_ids() cascade;
drop function if exists public.my_account_ids() cascade;
drop function if exists public.handle_new_user() cascade;
drop function if exists public.handle_updated_at() cascade;
drop function if exists public.enforce_workspace_account() cascade;
drop function if exists public.trigger_transcription_process(uuid, text) cascade;
drop function if exists public.trigger_transcription_generate(uuid, text) cascade;
drop function if exists public.normalize_category_name(text) cascade;
drop function if exists public.enforce_finance_category_depth() cascade;
drop function if exists public.enforce_finance_entry_category() cascade;
drop function if exists public.provision_finance_categories(uuid, jsonb) cascade;
drop function if exists public.ensure_finance_income_seed(uuid) cascade;
drop function if exists public.enforce_reserve_movement_account() cascade;
drop function if exists public.normalize_finance_projection_period() cascade;
drop function if exists public.normalize_finance_dismissal_period() cascade;
drop function if exists public.enforce_finance_category_ref() cascade;
drop function if exists public.enforce_billing_account() cascade;
drop function if exists public.next_tiss_number(uuid, text) cascade;
drop function if exists public.finalize_tiss_batch(uuid, uuid, bigint, text, text, text, text, bigint, uuid, uuid[]) cascade;
drop function if exists public.mark_tiss_batch_sent(uuid) cascade;
drop function if exists public.enforce_tiss_authorization() cascade;
drop function if exists public.enforce_tiss_authorization_item() cascade;
drop function if exists public.enforce_tiss_authorization_event() cascade;
drop function if exists public.tiss_authorization_assert_ready(text, jsonb, integer) cascade;
drop function if exists public.tiss_authorization_require_billing(uuid) cascade;
drop function if exists public.tiss_authorization_lock(uuid) cascade;
drop function if exists public.tiss_authorization_write_items(uuid, jsonb) cascade;
drop function if exists public.tiss_authorization_log(uuid, text, text, text, jsonb) cascade;
drop function if exists public.tiss_authorization_professionals(uuid) cascade;
drop function if exists public.create_tiss_authorization(uuid, uuid, uuid, text, uuid, uuid, jsonb, text[], jsonb) cascade;
drop function if exists public.update_tiss_authorization(uuid, timestamptz, jsonb, text[], jsonb, date, text) cascade;
drop function if exists public.transition_tiss_authorization(uuid, text, timestamptz) cascade;
drop function if exists public.record_tiss_authorization_response(uuid, timestamptz, text, text, text, date, date, jsonb) cascade;
drop function if exists public.log_tiss_authorization_xml(uuid, text) cascade;

-- ============================================================
-- 1. EXTENSÕES
-- ============================================================
create extension if not exists "uuid-ossp";
create extension if not exists "pgcrypto"; -- gen_random_bytes() para tokens de convite

-- ============================================================
-- 2. ACCOUNTS (contratos / clientes da MedScale)
-- ============================================================
create table public.accounts (
  id              uuid default uuid_generate_v4() primary key,
  name            text not null,                    -- "Grupo Médico São Lucas"
  slug            text not null unique,              -- "grupo-medico-sao-lucas"
  plan            text not null default 'essencial'
                  check (plan in ('essencial','avancado','premium')),
  is_active       boolean not null default true,
  -- Módulos ativos — array de slugs. dashboard, patients, settings são
  -- sempre tratados como ativos pelo app, independente deste array.
  modules         text[] not null default '{dashboard,agenda,patients,settings}',
  max_workspaces  int not null default 1,
  max_members     int not null default 3,
  billing_email   text,
  billing_ref     text,                              -- ID no sistema de cobrança (ex: Stripe)
  created_by      uuid references auth.users(id),     -- admin MedScale que criou
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

-- ============================================================
-- 3. WORKSPACES (clínicas/unidades dentro de um account)
-- ============================================================
create table public.workspaces (
  id              uuid default uuid_generate_v4() primary key,
  account_id      uuid references public.accounts(id) on delete cascade not null,
  name            text not null,                     -- "Unidade Moema"
  slug            text not null,
  address         text,
  city            text,
  state           text,
  zip_code        text,
  -- Campos exibidos pela Clara que variam por unidade. A configuração do bot
  -- (personalidade, regras, FAQ, convênios, conexão WhatsApp) é única por
  -- account (bot_config); só estes campos, mais o expediente
  -- (availability_rules), o horário de handoff (handoff_hours) e o catálogo de
  -- procedimentos (procedure_catalog), continuam por unidade.
  business_hours          text,          -- horário de atendimento presencial
  directions_parking      text,          -- como chegar / estacionamento
  contact_info            text,          -- outros contatos
  consultation_price_from numeric(10,2), -- preço "a partir de" desta unidade
  -- Número de transferência para atendimento humano desta unidade. Opcional —
  -- nem toda unidade tem; sem ele o handoff acontece mesmo assim (pausa o bot,
  -- loga, notifica a equipe por push), só não manda "Contato: ..." ao paciente.
  handoff_number          text,
  -- Calendário Google desta unidade dentro da conexão única da account
  -- (google_tokens é por account). NULL = usar o calendário "primary".
  gcal_calendar_id        text,
  -- Agendamento terceirizado: a unidade depende de uma clínica parceira para
  -- confirmar o horário. Só vale com os dois campos preenchidos. Telefone só
  -- com dígitos e DDI (5571999990000).
  is_outsourced           boolean not null default false,
  external_clinic_phone   text check (external_clinic_phone is null or external_clinic_phone ~ '^55\d{10,11}$'),
  -- Identificação do prestador no faturamento TISS (módulo "billing").
  cnes            text check (cnes is null or cnes ~ '^\d{7}$'),
  cnpj            text check (cnpj is null or cnpj ~ '^\d{14}$'),
  legal_name      text,                              -- razão social
  is_active       boolean not null default true,
  is_default      boolean not null default false,     -- workspace padrão do account
  display_order   int not null default 0,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique(account_id, slug)
);

-- ============================================================
-- 4. MEMBERSHIPS (usuário ↔ account, com papel)
-- ============================================================
create table public.memberships (
  id                uuid default uuid_generate_v4() primary key,
  account_id        uuid references public.accounts(id) on delete cascade not null,
  user_id           uuid references auth.users(id)    on delete cascade not null,
  role              text not null default 'member'
                    check (role in ('owner','admin','member')),
  -- Módulos que este usuário específico pode ver — null = herda do account
  module_overrides  text[],
  -- Workspaces que este usuário pode acessar — null = acesso a todos
  workspace_ids     uuid[],
  invited_by        uuid references auth.users(id),
  invited_at        timestamptz not null default now(),
  accepted_at       timestamptz,
  status            text not null default 'active'
                    check (status in ('pending','active','suspended')),
  -- Opt-in por membro: quer receber notificação push quando um handoff real
  -- acontecer numa workspace da account (ver push_subscriptions + lib/push).
  handoff_push_enabled boolean not null default false,
  unique(account_id, user_id)
);

-- ============================================================
-- 5. CONVITES PENDENTES (por e-mail, antes do cadastro/aceite)
-- ============================================================
create table public.invites (
  id           uuid default uuid_generate_v4() primary key,
  account_id   uuid references public.accounts(id) on delete cascade not null,
  email        text not null,
  role         text not null default 'member'
               check (role in ('owner','admin','member')),
  token        text not null unique default encode(gen_random_bytes(32), 'hex'),
  invited_by   uuid references auth.users(id),
  expires_at   timestamptz not null default (now() + interval '7 days'),
  accepted_at  timestamptz,
  created_at   timestamptz not null default now()
);

-- ============================================================
-- 6. MEDSCALE_ADMINS (admins internos da MedScale — painel /admin)
-- ============================================================
create table public.medscale_admins (
  user_id    uuid references auth.users(id) on delete cascade primary key,
  created_at timestamptz not null default now()
);

-- ============================================================
-- 7. PROFILES (dados pessoais do usuário — não mais dados de clínica)
-- ============================================================
create table public.profiles (
  id                uuid references auth.users(id) on delete cascade primary key,
  full_name         text not null,
  email             text,
  avatar_url        text,
  phone             text,
  crm               text,                             -- registro médico pessoal
  rqe               text,                             -- registro de especialista; aceita mais de um ("12345 / 67890")
  crm_uf            text check (crm_uf is null or crm_uf ~ '^[A-Z]{2}$'), -- UF do conselho (TISS)
  cbo_code          text,                             -- CBO-S do profissional (TISS)
  specialty         text,
  -- Vocabulário próprio para a transcrição da consulta (lib/transcriptions/keywords).
  transcription_keywords text[] not null default '{}',
  last_workspace_id uuid references public.workspaces(id) on delete set null,
  -- Última interação com o balão de feedback (envio OU "agora não"). O
  -- default now() faz o relógio de FEEDBACK_PROMPT_INTERVAL_DAYS começar no
  -- cadastro, pra ninguém ser abordado no primeiro login.
  feedback_prompt_dismissed_at timestamptz default now(),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

-- ============================================================
-- 7A. CRM ADMIN (notas e tarefas de acompanhamento por account, uso
--     exclusivo dos admins internos da MedScale — nunca exposto a membros
--     de account)
-- ============================================================

-- Timeline de interações (ligação, e-mail, reunião, nota livre) registrada
-- por um admin sobre uma account. Append-only por design — só create/delete,
-- sem edição, pra manter a timeline como um log confiável.
create table public.account_notes (
  id          uuid default uuid_generate_v4() primary key,
  account_id  uuid references public.accounts(id) on delete cascade not null,
  type        text not null default 'note'
              check (type in ('note','call','email','meeting')),
  body        text not null,
  created_by  uuid references auth.users(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- Tarefas/lembretes de follow-up (ex: "renovação em 30 dias"). account_id é
-- opcional — uma tarefa pode não estar atrelada a nenhum cliente (ex: tarefa
-- interna do time), por isso não tem "on delete cascade" implícito em nada
-- além do cliente em si sendo removido.
create table public.account_tasks (
  id            uuid default uuid_generate_v4() primary key,
  account_id    uuid references public.accounts(id) on delete cascade,
  title         text not null,
  description   text,
  due_date      date,
  assigned_to   uuid references auth.users(id) on delete set null,
  -- Kanban: todo (A fazer) → doing (Em andamento) → done (Concluídas).
  -- "Entrada" não é status: é calculada (alertas de custo + feedbacks sem tarefa).
  status        text not null default 'todo' check (status in ('todo','doing','done')),
  -- Ordem do cartão dentro da coluna (double precision para inserir entre dois).
  position      double precision not null default 0,
  -- Origem da tarefa quando criada por "Virar tarefa": alerta de custo
  -- (source_ref = "kind:accountId:YYYY-MM") ou feedback (source_ref = id).
  source_type   text check (source_type in ('cost_alert','feedback')),
  source_ref    text,
  created_by    uuid references auth.users(id) on delete set null,
  completed_at  timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

-- Sugestões que o cliente manda pelo balão do workspace. Sentido único: o
-- membro só escreve (policy de insert), quem lê e tria é o admin interno.
-- As FKs são "on delete set null" de propósito — se a account sair, a
-- sugestão continua valendo como sinal de produto.
create table public.feedback (
  id            uuid default uuid_generate_v4() primary key,
  account_id    uuid references public.accounts(id) on delete set null,
  workspace_id  uuid references public.workspaces(id) on delete set null,
  user_id       uuid references auth.users(id) on delete set null,
  message       text not null,
  status        text not null default 'new' check (status in ('new','reviewed')),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

-- Custo variável já incorrido pela MedScale, um evento por linha: uma chamada
-- ao Claude, uma transcrição no Whisper, ou uma janela de 24h do WhatsApp que
-- a MedScale paga à Meta (só quando bot_config.number_source = 'medscale').
-- Não é previsão nem rateio — é o que já foi gasto. Alimenta /admin/costs.
--
-- account_id é NOT NULL e workspace_id é anulável de propósito: a Clara é
-- configurada por account (bot_config.account_id é unique) e
-- conversations.workspace_id fica NULL até o paciente indicar a unidade numa
-- conta multi-unidade. Forçar uma unidade aqui seria inventar atribuição; o
-- painel mostra esse custo num balde "sem unidade" explícito.
create table public.cost_events (
  id            uuid default uuid_generate_v4() primary key,
  account_id    uuid references public.accounts(id)   on delete cascade not null,
  workspace_id  uuid references public.workspaces(id) on delete set null,
  provider      text not null check (provider in (
                  'claude_agendamento',
                  'claude_simulador',
                  'claude_financeiro',
                  'claude_soap',
                  'whisper',
                  'whatsapp_conversation'
                )),
  -- Id do modelo cobrado (ex: 'claude-sonnet-4-5', 'claude-opus-5',
  -- 'whisper-1'). Null para whatsapp_conversation, que não tem modelo.
  model         text,
  input_tokens  int,
  output_tokens int,
  -- Unidade cobrada quando não são tokens: segundos de áudio no whisper,
  -- 1 no whatsapp_conversation (uma janela de 24h).
  quantity      numeric(12,2),
  -- Custo em reais, congelado no momento do evento. É a unidade canônica: o
  -- que a MedScale quer olhar é margem em R$, e a cotação do dia do gasto é a
  -- correta para um custo já incorrido. O valor em USD e a cotação usada ficam
  -- em metadata para auditoria.
  cost_brl      numeric(12,4) not null default 0,
  -- Origem do evento: conversation_id (bot e whatsapp), transcription_id
  -- (whisper e soap). Sem FK: aponta para tabelas diferentes por provider, e
  -- apagar a origem não deve apagar o custo já gasto.
  related_id    uuid,
  -- Só dado técnico (etapa do agente financeiro, cotação, custo em USD).
  -- Nunca conteúdo de paciente — LGPD.
  metadata      jsonb not null default '{}'::jsonb,
  created_at    timestamptz not null default now()
);

-- ============================================================
-- 7B. AGENTE FINANCEIRO (lançamentos PF/PJ via WhatsApp, número dedicado
--     da MedScale — ver FINANCE_PHONE_NUMBER_ID/FINANCE_META_TOKEN)
-- ============================================================

-- Árvore de categorias/subcategorias do financeiro (Bloco A). Por account e
-- por kind (pf/pj). parent_id null = categoria-raiz; preenchido = subcategoria.
-- Profundidade máxima 2 níveis, garantida por trg_enforce_finance_category_depth.
-- Definida antes de finance_entries porque este referencia finance_categories.
create table public.finance_categories (
  id           uuid default uuid_generate_v4() primary key,
  account_id   uuid references public.accounts(id) on delete cascade not null,
  kind         text not null check (kind in ('pf','pj')),
  -- Entrada (receita) ou saída (despesa). Categorias de receita são semeadas
  -- por public.ensure_finance_income_seed. Subcategoria herda o direction do
  -- pai (garantido por trg_enforce_finance_category_depth).
  direction    text not null default 'out' check (direction in ('in','out')),
  -- null = categoria-raiz; preenchido = subcategoria. Profundidade máxima 2
  -- (garantida por trg_enforce_finance_category_depth).
  parent_id    uuid references public.finance_categories(id) on delete cascade,
  name         text not null,
  sort_order   int not null default 0,
  is_archived  boolean not null default false,
  -- Gasto excessivo só vira sugestão em categoria NÃO essencial (o que é
  -- supérfluo para um médico pode ser indispensável para outro). Default true
  -- para não disparar alerta retroativo em categoria que o owner nunca
  -- revisou; ele desmarca as que considera supérfluas. Só faz diferença em
  -- direction = 'out'. Ver lib/finance/suggestions.ts.
  is_essential boolean not null default true,
  created_at   timestamptz not null default now()
);

-- Normalização compartilhada com lib/finance/default-categories.ts
-- (normalizeCategoryName). Determinística/immutable para poder entrar no
-- índice único idx_finance_categories_unique_sibling (seção 9). translate() em
-- vez de unaccent para não depender de extensão.
create or replace function public.normalize_category_name(p_name text)
returns text language sql immutable as $$
  select regexp_replace(
    lower(translate(btrim(coalesce(p_name, '')),
      'áàâãäéèêëíìîïóòôõöúùûüçÁÀÂÃÄÉÈÊËÍÌÎÏÓÒÔÕÖÚÙÛÜÇ',
      'aaaaaeeeeiiiiooooouuuucaaaaaeeeeiiiiooooouuuuc')),
    '\s+', ' ', 'g')
$$;

-- Lançamento individual, criado pelo owner via comando no WhatsApp
-- (/pf, /pj). Por account, não por workspace: um owner com múltiplas
-- clínicas tem uma única visão financeira consolidada.
create table public.finance_entries (
  id                uuid default uuid_generate_v4() primary key,
  account_id        uuid references public.accounts(id) on delete cascade not null,
  -- Unidade do lançamento. NULL = consolidado / account-wide (padrão para PF).
  -- Para PJ a Clara financeira pergunta qual unidade antes de gravar.
  workspace_id      uuid references public.workspaces(id) on delete set null,
  recorded_by_phone text not null,
  type              text not null check (type in ('pf','pj')),
  -- Entrada (receita) ou saída (despesa). Default 'out': todo lançamento
  -- histórico e todo lançamento manual são despesa. 'in' vem do cadastro de
  -- receita ou do espelho do ciclo de receita (revenue_entry_id).
  direction         text not null default 'out' check (direction in ('in','out')),
  description       text,
  amount            numeric(12, 2) not null check (amount > 0),
  category          text,
  -- Categorização estruturada (Bloco A). NULL = sem categoria. subcategory_id,
  -- quando preenchido, tem que ser filha de category_id — coerência garantida
  -- pela trigger trg_enforce_finance_entry_category. FK on delete set null: a
  -- categoria pode ser removida sem apagar o lançamento.
  category_id       uuid references public.finance_categories(id) on delete set null,
  subcategory_id    uuid references public.finance_categories(id) on delete set null,
  raw_message       text not null,
  entry_date        date not null default current_date,
  -- Preenchido quando o lançamento é o espelho de um pagamento confirmado do
  -- ciclo de receita. A FK (on delete cascade) é criada após a tabela
  -- revenue_entries (seção 8). Linha read-only na tela e na API.
  revenue_entry_id  uuid,
  created_at        timestamptz not null default now()
);

-- Contexto de conversa por telefone, para manter estado entre mensagens
-- (ex: confirmação pendente). Lida/gravada só via createAdminClient().
create table public.finance_sessions (
  phone             text primary key,
  account_id        uuid references public.accounts(id) on delete cascade not null,
  pending_entry     jsonb,
  last_message_at   timestamptz not null default now()
);

-- ============================================================
-- 7C. PATRIMÔNIO (reservas, investimentos, projeções, metas, sugestões)
--     Extensão do módulo financeiro: o que o owner TEM guardado, o que
--     PRETENDE gastar e o que QUER juntar. Mesma regra de visibilidade do
--     resto do 7B — exclusivo do owner do account.
-- ============================================================

-- Caixinha nomeada de dinheiro guardado ("Reserva de emergência", "Viagem").
-- O saldo não é uma coluna: é a soma dos movimentos, para o histórico nunca
-- divergir do total.
create table public.finance_reserves (
  id          uuid default uuid_generate_v4() primary key,
  account_id  uuid references public.accounts(id) on delete cascade not null,
  -- Mesma divisão do resto do módulo. Default pf porque reserva é, na
  -- prática, patrimônio pessoal do médico.
  kind        text not null default 'pf' check (kind in ('pf','pj')),
  name        text not null,
  -- Arquivar em vez de apagar: os movimentos continuam valendo para o
  -- histórico de meses passados.
  archived_at timestamptz,
  created_at  timestamptz not null default now()
);

-- Movimento de uma reserva. amount é sempre positivo; o sinal está em `type`.
create table public.finance_reserve_movements (
  id          uuid default uuid_generate_v4() primary key,
  reserve_id  uuid references public.finance_reserves(id) on delete cascade not null,
  -- Duplicado da reserva de propósito: deixa a policy RLS ser
  -- is_account_owner(account_id) direto, sem subquery por linha. Coerência
  -- garantida por trg_enforce_reserve_movement_account (seção 10.2).
  account_id  uuid references public.accounts(id) on delete cascade not null,
  amount      numeric(12,2) not null check (amount > 0),
  type        text not null check (type in ('deposit','withdrawal')),
  -- De onde veio. Espelha o sentinela recorded_by_phone = 'web'.
  source      text not null default 'web' check (source in ('web','whatsapp')),
  note        text,
  -- date, e não timestamptz: o módulo raciocina em dia (ver entry_date), o
  -- que evita bug de fuso em borda de mês.
  occurred_at date not null default current_date,
  created_at  timestamptz not null default now()
);

-- Aplicação financeira. Rendimento é DERIVADO na leitura por
-- lib/finance/investments.ts, nunca gravado: um valor estimado congelado numa
-- data passa a mentir no dia seguinte.
create table public.finance_investments (
  id              uuid default uuid_generate_v4() primary key,
  account_id      uuid references public.accounts(id) on delete cascade not null,
  kind            text not null default 'pf' check (kind in ('pf','pj')),
  name            text not null,
  type            text not null check (type in ('renda_fixa','renda_variavel','cripto','outro')),
  invested_amount numeric(12,2) not null check (invested_amount > 0),
  -- Valor atual INFORMADO pelo owner (obrigatório na prática para renda
  -- variável e cripto, onde não há taxa a projetar).
  current_value   numeric(12,2),
  -- Sem taxa, o rendimento não é calculado nem chutado: a tela mostra "dados
  -- insuficientes".
  rate_type       text check (rate_type in ('fixed_annual','pct_cdi','ipca_plus')),
  rate_value      numeric(8,2),
  start_date      date not null default current_date,
  maturity_date   date,
  notes           text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint finance_investments_maturity_after_start
    check (maturity_date is null or maturity_date >= start_date)
);

-- Quanto o owner planeja gastar numa categoria (ou subcategoria) no mês.
-- category_id e subcategory_id apontam AMBOS para finance_categories: a
-- árvore é uma tabela só, auto-referenciada. on delete cascade, e não
-- set null como em finance_entries: um lançamento sem categoria ainda é um
-- gasto que aconteceu, mas uma projeção sem categoria não significa nada.
create table public.finance_projections (
  id               uuid default uuid_generate_v4() primary key,
  account_id       uuid references public.accounts(id) on delete cascade not null,
  category_id      uuid references public.finance_categories(id) on delete cascade not null,
  subcategory_id   uuid references public.finance_categories(id) on delete cascade,
  -- Sempre o dia 1 do mês, normalizado por
  -- trg_normalize_finance_projection_period (seção 10.2).
  period_month     date not null,
  projected_amount numeric(12,2) not null check (projected_amount >= 0),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

-- Objetivo de quanto juntar.
create table public.finance_goals (
  id                 uuid default uuid_generate_v4() primary key,
  account_id         uuid references public.accounts(id) on delete cascade not null,
  kind               text not null default 'pf' check (kind in ('pf','pj')),
  name               text not null,
  -- manual = o owner dita o alvo. auto = o alvo sai das projeções de gasto e
  -- é RECALCULADO a cada leitura (lib/finance/goals.ts), nunca congelado aqui.
  mode               text not null check (mode in ('manual','auto')),
  target_amount      numeric(12,2) check (target_amount is null or target_amount > 0),
  target_date        date,
  -- Multiplicador da meta automática: quantos meses de despesa projetada o
  -- owner quer ter guardados. 1 = um mês; 6 = reserva de emergência clássica.
  months_of_expenses numeric(5,2) not null default 1 check (months_of_expenses > 0),
  -- null = acompanha o patrimônio inteiro do kind (reservas ativas +
  -- investimentos). Preenchido = acompanha só aquela caixinha.
  linked_reserve_id  uuid references public.finance_reserves(id) on delete set null,
  status             text not null default 'active' check (status in ('active','completed','archived')),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  -- Meta manual sem alvo não tem o que acompanhar; a automática deriva o dela.
  constraint finance_goals_manual_needs_target
    check (mode <> 'manual' or target_amount is not null)
);

-- Alerta de gasto excessivo descartado pelo owner. Vale só até o fim do
-- period_month — no mês seguinte, se o padrão se repetir, o alerta volta.
create table public.finance_suggestion_dismissals (
  id             uuid default uuid_generate_v4() primary key,
  account_id     uuid references public.accounts(id) on delete cascade not null,
  category_id    uuid references public.finance_categories(id) on delete cascade not null,
  subcategory_id uuid references public.finance_categories(id) on delete cascade,
  period_month   date not null,
  dismissed_at   timestamptz not null default now()
);

-- Tolerância por conta. Pode não existir linha: a leitura cai nos defaults do
-- TypeScript (DEFAULT_TOLERANCE em lib/finance/suggestions.ts), evitando um
-- insert de provisionamento em toda conta que nunca abriu a aba.
create table public.finance_suggestion_settings (
  account_id               uuid primary key references public.accounts(id) on delete cascade,
  projection_tolerance_pct numeric(5,2) not null default 0  check (projection_tolerance_pct >= 0),
  history_tolerance_pct    numeric(5,2) not null default 30 check (history_tolerance_pct >= 0),
  updated_at               timestamptz not null default now()
);

-- ============================================================
-- 8. TABELAS DE DADOS OPERACIONAIS
-- ============================================================

-- Pacientes — compartilhados entre as workspaces do mesmo account
create table public.patients (
  id          uuid default uuid_generate_v4() primary key,
  account_id  uuid references public.accounts(id) on delete cascade not null,
  full_name   text not null,
  phone       text not null,               -- formato E.164: +5511999999999
  email       text,
  birth_date  date,
  -- Dados que a Clara coleta quando a unidade pede (workspaces.intake_fields).
  insurance_card_number text,
  cpf         text check (cpf is null or cpf ~ '^\d{11}$'),   -- só dígitos
  sex         text check (sex is null or sex in ('feminino', 'masculino')),   -- exigido pelo ProDoctor
  notes       text,
  tags        text[] default '{}',
  -- Nome do perfil do WhatsApp. Separado de full_name: ver migration_patient_whatsapp_name.sql.
  whatsapp_name text,
  created_by  uuid references auth.users(id),
  created_at  timestamptz not null default now(),
  unique(account_id, phone)
);

-- Catálogo de procedimentos (por workspace) — nome + preço estruturados que
-- alimentam a agenda, o bot e o ciclo de receita. bot_config.procedures (text[])
-- continua existindo em paralelo para o prompt da Clara.
create table public.procedure_catalog (
  id            uuid default uuid_generate_v4() primary key,
  workspace_id  uuid not null references public.workspaces(id) on delete cascade,
  name          text not null,
  code          text,                 -- código interno da clínica (opcional)
  default_price numeric(10,2) not null,
  duration_min  int,                  -- duração em minutos (alimenta o agendador)
  is_active     boolean not null default true,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

-- Faturamento TISS (módulo "billing") — operadoras por account, tabela TUSS
-- por operadora e convênios do paciente. Ver supabase/billing.sql.
create table public.health_insurers (
  id                    uuid primary key default gen_random_uuid(),
  account_id            uuid not null references public.accounts(id) on delete cascade,
  name                  text not null,
  -- ANS e código do prestador só existem com o módulo billing: sem ele o
  -- convênio é só o nome que a Clara informa ao paciente.
  ans_registry          text check (ans_registry ~ '^\d{6}$'),
  provider_code         text,                    -- código do prestador na operadora
  tiss_version          text not null default '4.03.00',
  default_consult_guide text not null default 'consulta'
                        check (default_consult_guide in ('consulta','sp_sadt')),
  batch_weekdays        int[] not null default '{1,2,3,4,5}', -- 0=domingo, fuso SP
  batch_hour            int not null default 18 check (batch_hour between 0 and 23),
  -- O XSD da ANS aceita no máximo 100 guias em guiasTISS.
  max_guides_per_batch  int not null default 100 check (max_guides_per_batch between 1 and 100),
  next_guide_number     bigint not null default 1,
  next_batch_number     bigint not null default 1,
  is_active             boolean not null default true,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);
create unique index if not exists health_insurers_account_ans_unique
  on public.health_insurers (account_id, ans_registry) where ans_registry is not null;

create table public.insurer_procedures (
  id          uuid primary key default gen_random_uuid(),
  insurer_id  uuid not null references public.health_insurers(id) on delete cascade,
  account_id  uuid not null references public.accounts(id) on delete cascade, -- desnormalizado p/ RLS
  tuss_code   text not null,
  description text not null,
  price_cents int  not null check (price_cents >= 0),
  guide_type  text not null check (guide_type in ('consulta','sp_sadt')),
  is_active   boolean not null default true,
  unique (insurer_id, tuss_code)
);

create table public.patient_insurances (
  id          uuid primary key default gen_random_uuid(),
  account_id  uuid not null references public.accounts(id) on delete cascade,
  patient_id  uuid not null references public.patients(id) on delete cascade,
  insurer_id  uuid not null references public.health_insurers(id) on delete restrict,
  card_number text not null,
  plan_name   text,
  valid_until date,
  is_primary  boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (patient_id, insurer_id, card_number)
);

-- Consultas / agendamentos
create table public.appointments (
  id              uuid default uuid_generate_v4() primary key,
  workspace_id    uuid references public.workspaces(id) on delete cascade not null,
  account_id      uuid references public.accounts(id)   on delete cascade not null,
  doctor_id       uuid references auth.users(id)        on delete set null,
  patient_id      uuid references public.patients(id)   on delete set null,
  patient_name    text not null,
  patient_phone   text not null,
  scheduled_at    timestamptz not null,
  duration_min    int not null default 30,
  -- null = não definido (a Clara não conseguiu identificar primeira consulta ou retorno)
  type            text default 'consulta'
                  check (type in ('consulta','retorno','avaliacao','procedimento','outro')),
  source          text not null default 'manual'
                  check (source in ('bot','manual','importado')),
  status          text not null default 'agendado'
                  check (status in ('agendado','confirmado','realizado','cancelado','no_show','pendente_confirmacao_externa')),
  notes           text,
  -- procedure_id + snapshots de nome/preço no momento do agendamento. O
  -- snapshot é imutável: mudar o preço do procedimento depois não altera
  -- agendamentos passados (ver revenue_entries.amount).
  procedure_id    uuid references public.procedure_catalog(id) on delete set null,
  procedure_name  text,
  price           numeric(10,2),
  -- Convênio usado na consulta — snapshot do nome (a lista vive em
  -- bot_config.insurance_plans). NULL = particular. Consulta por convênio não
  -- gera revenue_entry; entra nas telas de receita só como contagem.
  health_plan     text,
  -- Faturamento TISS (módulo "billing"). Numa consulta de convênio,
  -- health_plan continua recebendo o nome da operadora (fica fora do ciclo de
  -- receita); insurer_id guarda a operadora mesmo sem carteirinha.
  billing_type         text not null default 'particular'
                       check (billing_type in ('particular','convenio')),
  insurer_id           uuid references public.health_insurers(id) on delete set null,
  patient_insurance_id uuid references public.patient_insurances(id) on delete set null,
  insurer_procedure_id uuid references public.insurer_procedures(id) on delete set null,
  authorization_number text,
  authorization_date   date,
  gcal_event_id   text,
  reminder_sent   boolean default false,
  -- Agendamento terceirizado: quando a solicitação foi enviada à clínica
  -- parceira e quando a equipe foi avisada do atraso.
  external_requested_at timestamptz,
  external_escalated_at timestamptz,
  -- Motivo da consulta coletado pela Clara (intake_fields 'reason').
  reason          text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

-- Google Calendar é a fonte de verdade da /agenda (ver lib/google/reconcile.ts)
-- — este índice garante que o upsert de reconciliação não duplique a mesma
-- consulta quando duas leituras concorrentes (duas abas, ou o cron em cima de
-- um load manual) importam o mesmo evento do Google ao mesmo tempo.
create unique index appointments_gcal_event_id_key
  on public.appointments (gcal_event_id)
  where gcal_event_id is not null;

-- Guias TISS e lotes XML (módulo "billing"). Só owner/admin (RLS).
create type public.tiss_guide_status as enum ('draft','ready','batched','sent','cancelled');
create type public.tiss_batch_status as enum ('generated','sent','error');

create table public.tiss_batches (
  id            uuid primary key default gen_random_uuid(),
  account_id    uuid not null references public.accounts(id) on delete cascade,
  insurer_id    uuid not null references public.health_insurers(id) on delete restrict,
  batch_number  bigint not null,
  tiss_version  text not null,
  guide_type    text not null check (guide_type in ('consulta','sp_sadt')), -- um lote TISS só tem um tipo de guia
  status        public.tiss_batch_status not null default 'generated',
  xml_path      text,          -- bucket privado 'tiss-batches'; nunca exposto ao client
  hash_md5      text,
  guide_count   int not null default 0,
  total_cents   bigint not null default 0,
  error_message text,          -- só mensagem do validador, sem dados de paciente
  created_by    uuid references public.profiles(id) on delete set null, -- null = cron
  sent_at       timestamptz,
  sent_by       uuid references public.profiles(id) on delete set null,
  created_at    timestamptz not null default now(),
  unique (insurer_id, batch_number)
);

create table public.tiss_guides (
  id                    uuid primary key default gen_random_uuid(),
  account_id            uuid not null references public.accounts(id) on delete cascade,
  workspace_id          uuid not null references public.workspaces(id) on delete cascade,
  appointment_id        uuid not null unique references public.appointments(id) on delete restrict,
  insurer_id            uuid not null references public.health_insurers(id) on delete restrict,
  batch_id              uuid references public.tiss_batches(id) on delete set null,
  guide_type            text not null check (guide_type in ('consulta','sp_sadt')),
  provider_guide_number text not null,
  status                public.tiss_guide_status not null default 'draft',
  payload               jsonb not null,   -- snapshot tipado (lib/billing/types.ts#GuidePayload)
  missing_fields        text[] not null default '{}',
  total_cents           int not null default 0,
  service_date          date not null,    -- data do atendimento no fuso de SP
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  unique (insurer_id, provider_guide_number)
);

-- Transcrição de consultas — áudio gravado, transcrito pelo Whisper, e
-- prontuário SOAP gerado pelo Claude (ver lib/transcriptions/*). Módulo
-- "transcriptions" em accounts.modules, inativo por padrão.
create type public.transcription_status as enum (
  'pending',
  'transcribing',
  'transcribed',
  'generating',
  'draft_ready',
  'signed',
  'error'
);

create table public.transcriptions (
  id                    uuid default uuid_generate_v4() primary key,
  workspace_id          uuid references public.workspaces(id) on delete cascade not null,
  account_id            uuid references public.accounts(id)   on delete cascade not null,
  appointment_id        uuid references public.appointments(id) on delete set null,
  patient_id            uuid references public.patients(id)   on delete restrict not null,
  recorded_by           uuid references auth.users(id)        on delete restrict not null,
  audio_path            text not null,
  duration_seconds      int,
  transcript_text       text,
  medical_record_draft  jsonb,
  medical_record_final  jsonb,
  status                public.transcription_status not null default 'pending',
  consent_confirmed     boolean not null default false,
  source                text not null default 'system' check (source in ('system', 'whatsapp')),
  error_message         text,
  retry_count           int not null default 0,
  signed_at             timestamptz,
  signed_by             uuid references auth.users(id) on delete set null,
  archived_at           timestamptz,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);

-- Conversas do bot WhatsApp
create table public.conversations (
  id              uuid default uuid_generate_v4() primary key,
  -- NULL até a Clara confirmar em qual unidade o paciente quer ser atendido —
  -- a conversa é resolvida por account + telefone (número único). A unidade
  -- real de cada consulta fica em appointments.workspace_id.
  workspace_id    uuid references public.workspaces(id) on delete set null,
  account_id      uuid references public.accounts(id)   on delete cascade not null,
  patient_id      uuid references public.patients(id)   on delete set null,
  patient_phone   text not null,
  status          text not null default 'open' check (status in ('open','resolved','handoff')),
  -- Pausa o bot pra esta conversa (intervenção manual de um humano, ou um
  -- handoff real já em andamento) — enquanto true, o webhook só registra as
  -- mensagens recebidas e não chama o LLM nem responde. Independente de
  -- `status`: resolver a conversa não mexe nisso, só a equipe reativa
  -- explicitamente (ou o próprio handoff, quando aplicável).
  bot_paused      boolean not null default false,
  -- Pausa temporária: a secretária respondeu pelo celular (coexistência). A
  -- Clara fica em silêncio até esse horário.
  bot_paused_until timestamptz,
  appointment_id  uuid references public.appointments(id) on delete set null,
  started_at      timestamptz not null default now(),
  resolved_at     timestamptz,
  archived_at     timestamptz,
  summary         text
);

-- Mensagens individuais
create table public.messages (
  id              uuid default uuid_generate_v4() primary key,
  conversation_id uuid references public.conversations(id) on delete cascade not null,
  role            text not null check (role in ('user','assistant','system')),
  content         text not null,
  whatsapp_id     text,
  sent_at         timestamptz not null default now()
);

-- Expediente (horários de atendimento recorrentes por médico/workspace)
create table public.availability_rules (
  id            uuid default uuid_generate_v4() primary key,
  workspace_id  uuid references public.workspaces(id) on delete cascade not null,
  doctor_id     uuid references auth.users(id) on delete cascade not null,
  day_of_week   int not null check (day_of_week between 0 and 6), -- 0=Dom, 1=Seg...6=Sáb
  start_time    time not null,
  end_time      time not null,
  slot_duration int not null default 30,
  -- Repetição: 1 = toda semana; 2–4 = a cada N semanas a partir de anchor_date
  -- (um dia em que atende; obrigatório quando > 1). Ver lib/scheduling/recurrence.ts.
  interval_weeks smallint not null default 1 check (interval_weeks between 1 and 4),
  anchor_date   date,
  is_active     boolean not null default true,
  created_at    timestamptz not null default now(),
  constraint availability_rules_anchor_required check (interval_weeks = 1 or anchor_date is not null)
);

-- Exceções de expediente (dias bloqueados / horários extras)
create table public.availability_exceptions (
  id            uuid default uuid_generate_v4() primary key,
  workspace_id  uuid references public.workspaces(id) on delete cascade not null,
  doctor_id     uuid references auth.users(id) on delete cascade not null,
  date          date not null,
  type          text not null check (type in ('blocked', 'extra')),
  start_time    time,     -- null = dia inteiro bloqueado
  end_time      time,
  reason        text,
  created_at    timestamptz not null default now()
);

-- Lista de espera
create table public.waitlist (
  id              uuid default uuid_generate_v4() primary key,
  workspace_id    uuid references public.workspaces(id) on delete cascade not null,
  account_id      uuid references public.accounts(id)   on delete cascade not null,
  patient_id      uuid references public.patients(id)   on delete set null,
  patient_name    text not null,
  patient_phone   text not null,
  doctor_id       uuid references auth.users(id) on delete set null,
  preferred_days  text[],                             -- ['segunda','quarta']
  preferred_times text[],                             -- ['manha','tarde']
  notes           text,
  desired_date    date,                               -- dia exato que o paciente pediu (entrada da Clara)
  desired_time    time,                               -- horário exato, se o paciente nomeou um
  source          text not null default 'manual'
                  check (source in ('manual','bot')),
  status          text not null default 'waiting'
                  check (status in ('waiting','scheduled','cancelled','expired')),
  notified_at     timestamptz,                        -- último aviso de vaga (cron/waitlist)
  created_at      timestamptz not null default now()
);

-- Entradas de receita. `status` (previsto/confirmado/cancelado) é mantido por
-- compatibilidade; `payment_status` é o campo canônico do ciclo de receita
-- automático (ver prompts/CICLO_RECEITA_COMO_FUNCIONA.md).
create table public.revenue_entries (
  id              uuid default uuid_generate_v4() primary key,
  workspace_id    uuid references public.workspaces(id) on delete cascade not null,
  account_id      uuid references public.accounts(id)   on delete cascade not null,
  appointment_id  uuid references public.appointments(id) on delete set null,
  patient_id      uuid references public.patients(id)   on delete set null,
  procedure_id    uuid references public.procedure_catalog(id) on delete set null,
  procedure_name  text,                    -- snapshot do nome no momento do lançamento
  amount          numeric(10,2) not null,
  status          text not null default 'previsto'
                  check (status in ('previsto','confirmado','cancelado')),
  payment_status  text not null default 'pending'
                  check (payment_status in ('pending','realized','paid','cancelled','refunded')),
  payment_method  text
                  check (payment_method is null or payment_method in (
                    'pix','cartao_credito','cartao_debito','dinheiro','transferencia','outro'
                  )),
  installments    int not null default 1,
  source          text not null default 'manual'
                  check (source in ('bot','manual','whatsapp_agent')),
  due_date        date,                    -- data esperada de recebimento
  paid_at         timestamptz,             -- quando o pagamento foi confirmado
  notes           text,
  entry_date      date not null default current_date,
  created_at      timestamptz not null default now()
);

-- FK de finance_entries.revenue_entry_id → revenue_entries (definida aqui
-- porque finance_entries é criada antes, na seção 7). on delete cascade: se a
-- receita some, o lançamento-espelho no financeiro some junto. UNIQUE:
-- idempotência do espelho (ver lib/revenue/finance-mirror.ts).
alter table public.finance_entries
  add constraint finance_entries_revenue_entry_id_fkey
  foreign key (revenue_entry_id) references public.revenue_entries(id) on delete cascade;
create unique index idx_finance_entries_revenue_entry
  on public.finance_entries(revenue_entry_id);

-- Preferências do ciclo de receita automático (por workspace) — alimenta o
-- cron daily-revenue-summary e a tela /configuracoes/receita. Exclusivo do
-- owner, como revenue_entries.
create table public.revenue_settings (
  workspace_id                     uuid primary key references public.workspaces(id) on delete cascade,
  account_id                       uuid not null references public.accounts(id) on delete cascade,
  daily_summary_enabled            boolean not null default true,
  daily_summary_hour               int not null default 20 check (daily_summary_hour between 0 and 23),
  daily_summary_only_with_activity boolean not null default false,
  overdue_tolerance_days           int not null default 2 check (overdue_tolerance_days >= 0),
  updated_at                       timestamptz not null default now()
);

-- Campanhas de tráfego pago
create table public.ad_campaigns (
  id              uuid default uuid_generate_v4() primary key,
  workspace_id    uuid references public.workspaces(id) on delete cascade not null,
  account_id      uuid references public.accounts(id)   on delete cascade not null,
  channel         text not null check (channel in ('instagram','google','facebook','tiktok','outro')),
  campaign_name   text,
  period_start    date not null,
  period_end      date not null,
  spend           numeric(10,2) not null default 0,
  impressions     int default 0,
  clicks          int default 0,
  leads           int default 0,
  created_at      timestamptz not null default now()
);

-- Configuração do bot (uma por account — vale para todas as unidades).
-- Contém a personalidade/regras da Clara e a conexão WhatsApp (número único
-- por account). Campos que variam por unidade (endereço, horário,
-- estacionamento, contato, preço, número de handoff) ficam em workspaces.
create table public.bot_config (
  id                      uuid default uuid_generate_v4() primary key,
  account_id              uuid references public.accounts(id) on delete cascade not null unique,
  -- Nome fixo em todo o produto ("Clara", ver lib/bot/constants.ts) — esta
  -- coluna não é mais lida pelo app, mantida só por compatibilidade de schema.
  bot_name                text not null default 'Clara',
  specialty               text,
  procedures              text[] default '{}',
  insurance_plans         text[] default '{}',
  accepts_private         boolean not null default true,
  payment_methods         text[] default '{}',
  pricing_info            text,
  exam_preparation        text,
  policies                text,
  tone_of_voice           text,
  handoff_instructions    text,
  forbidden_actions       text,
  faq                     jsonb not null default '[]'::jsonb,
  handoff_message         text not null default
    'Vou te conectar com nossa equipe agora. Um momento!',
  welcome_message         text not null default
    'Olá! Posso ajudar com agendamentos e informações. Como posso ajudar?',
  -- O bot conversa e agenda 24/7 — esta mensagem NÃO pausa o bot. É usada só
  -- quando o paciente pede humano fora do horário de `handoff_hours`.
  out_of_hours_message    text not null default
    'No momento nossa equipe não está disponível para atendimento humano — já registrei sua mensagem e vamos retornar assim que possível. Enquanto isso, posso continuar te ajudando por aqui!',
  is_active               boolean not null default false,
  -- Conexão WhatsApp da account (número único, atende todas as unidades).
  whatsapp_number         text,
  phone_number_id         text,
  meta_token              text,                        -- criptografado (lib/crypto.ts)
  -- App Secret do App Meta próprio da account (fluxo "número próprio" — só
  -- preenchido quando number_source = 'own'). Necessário porque a assinatura
  -- HMAC (x-hub-signature-256) de cada mensagem recebida é calculada pela Meta
  -- com o App Secret do App que possui o número — o App único da MedScale
  -- (META_APP_SECRET) só assina para números do modelo compartilhado. Ver
  -- validateMetaSignature em app/api/whatsapp/webhook/route.ts.
  meta_app_secret         text,                        -- criptografado (lib/crypto.ts)
  number_source           text not null default 'own'
                          check (number_source in ('own', 'medscale')),
  onboarding_step         text not null default 'pending'
    check (onboarding_step in (
      'pending', 'meta_app_created', 'number_added', 'webhook_set',
      'verified', 'provisioning', 'active'
    )),
  -- Verify token único desta account, usado quando ela traz seu próprio App
  -- Meta (cada App configura seu próprio verify token de webhook).
  webhook_verify_token    uuid not null default uuid_generate_v4() unique,
  -- Pedido de número provisionado pela MedScale (fluxo 'medscale')
  provisioning_request    jsonb,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now()
);

-- Tokens Google (uma conexão por account) — criptografados (lib/crypto.ts).
-- O mapeamento unidade → calendário fica em workspaces.gcal_calendar_id.
create table public.google_tokens (
  id             uuid default uuid_generate_v4() primary key,
  account_id     uuid references public.accounts(id) on delete cascade not null unique,
  doctor_id      uuid references auth.users(id) on delete cascade not null, -- quem conectou
  access_token   text not null,
  refresh_token  text not null,
  token_expiry   timestamptz not null,
  google_email   text,
  connected_at   timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

-- Logs de webhooks Meta (debugging)
create table public.webhook_logs (
  id           uuid default uuid_generate_v4() primary key,
  workspace_id uuid references public.workspaces(id) on delete cascade,
  payload      jsonb not null,
  processed    boolean default false,
  error        text,
  received_at  timestamptz not null default now()
);

-- Rate limiting do webhook do WhatsApp por (account, número) — o número da
-- Clara é único por account. Acesso exclusivo via service role (ver
-- lib/rate-limit/webhook.ts) — RLS habilitado sem policies na seção 13. Sem
-- FK para patients: o número pode ainda não ser de um paciente cadastrado.
create table public.rate_limit_log (
  id            bigserial primary key,
  account_id    uuid        references public.accounts(id) on delete cascade not null,
  phone         text        not null,
  window_start  timestamptz not null default now(),  -- início da janela deslizante atual
  message_count int         not null default 1,
  blocked_at    timestamptz,                          -- 1ª vez que o bloqueio foi ativado nesta janela
  notified      boolean     not null default false,   -- se o aviso já foi enviado nesta janela
  unique (account_id, phone)
);

-- Log de handoffs (auditoria)
create table public.handoff_logs (
  id              uuid default uuid_generate_v4() primary key,
  workspace_id    uuid references public.workspaces(id) on delete cascade not null,
  conversation_id uuid references public.conversations(id) on delete set null,
  patient_phone   text,        -- NULL nos avisos operacionais da clínica parceira (sem paciente)
  trigger_reason  text,        -- 'user_request' | 'bot_uncertain' | 'max_turns' | 'out_of_hours' | 'injection_suspected'
                               -- | 'clinica_externa_ambiguo' | 'clinica_externa_negacao' | 'clinica_externa_timeout'
                               -- | 'cancelamento_terceirizado' | 'clinica_externa_falha_envio' | 'clinica_externa_config'
                               -- | 'external_scheduling'
  handoff_to      text,
  flagged_content text,        -- resposta descartada por suspeita de injection; só aqui (RLS), nunca em log externo
  -- Solicitação de agendamento de unidade com agenda externa ('external_scheduling'):
  -- dados coletados pela Clara. Pendente enquanto resolved_at for nulo.
  summary         jsonb,
  resolved_at     timestamptz,
  resolved_by     uuid references public.profiles(id) on delete set null,
  sent_at         timestamptz not null default now()
);

-- Auditoria da troca com a clínica parceira (agendamento terceirizado). Escrita
-- só por service role (webhook/agent/cron) — sem policy de insert/update.
create table public.clinic_confirmations (
  id              uuid primary key default gen_random_uuid(),
  account_id      uuid not null references public.accounts(id) on delete cascade,
  workspace_id    uuid not null references public.workspaces(id) on delete cascade,
  appointment_id  uuid references public.appointments(id) on delete set null,
  direction       text not null check (direction in ('outbound', 'inbound')),
  raw_text        text not null,
  classification  text check (classification in ('confirmacao', 'negacao', 'ambiguo')),
  whatsapp_id     text unique,
  created_at      timestamptz not null default now()
);

-- Horário de atendimento humano (handoff) — independente de availability_rules
create table public.handoff_hours (
  id            uuid default uuid_generate_v4() primary key,
  workspace_id  uuid references public.workspaces(id) on delete cascade not null,
  day_of_week   int not null check (day_of_week between 0 and 6),
  start_time    time not null,
  end_time      time not null,
  is_active     boolean not null default true,
  created_at    timestamptz not null default now()
);

-- Horário humano Global: fallback das unidades sem horário próprio.
create table public.account_handoff_hours (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.accounts(id) on delete cascade,
  day_of_week int not null check (day_of_week between 0 and 6),
  start_time time not null,
  end_time time not null,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  check (start_time < end_time)
);
create index idx_account_handoff_hours on public.account_handoff_hours(account_id, day_of_week);

-- Web Push subscriptions (VAPID) — uma por browser/dispositivo de cada usuário,
-- por workspace. Usadas por lib/push/send.ts para avisar a equipe quando
-- executeHandoff() roda. Fire-and-forget: subscriptions inválidas (404/410) são
-- apagadas na hora do envio.
create table public.push_subscriptions (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references auth.users(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  endpoint     text not null,
  p256dh       text not null,
  auth         text not null,
  user_agent   text,
  created_at   timestamptz not null default now(),
  unique (workspace_id, endpoint)
);

-- ============================================================
-- 9. ÍNDICES
-- ============================================================
create index idx_memberships_user           on public.memberships(user_id);
create index idx_memberships_account         on public.memberships(account_id);
create index idx_invites_account             on public.invites(account_id);
create index idx_invites_email               on public.invites(email);
create index idx_workspaces_account          on public.workspaces(account_id);
create index idx_patients_account            on public.patients(account_id, phone);
create index idx_appointments_workspace      on public.appointments(workspace_id, scheduled_at);
create index idx_appointments_doctor         on public.appointments(doctor_id, scheduled_at);
create index idx_appointments_pending_external on public.appointments(workspace_id, status) where status = 'pendente_confirmacao_externa';
create index idx_appointments_health_plan    on public.appointments(workspace_id, health_plan) where health_plan is not null;
create index idx_appointments_billing        on public.appointments(account_id, status, scheduled_at) where billing_type = 'convenio';
create index idx_patient_insurances_patient  on public.patient_insurances(patient_id);
create index idx_tiss_guides_status          on public.tiss_guides(account_id, status);
create index idx_tiss_guides_insurer         on public.tiss_guides(insurer_id, status);
create index idx_tiss_batches_insurer        on public.tiss_batches(insurer_id, created_at desc);
create index idx_conversations_workspace     on public.conversations(workspace_id, status);
create unique index conversations_account_phone_key on public.conversations(account_id, patient_phone);
create index idx_conversations_archived_at   on public.conversations(archived_at);
create index idx_messages_conversation       on public.messages(conversation_id, sent_at);
create index idx_availability_workspace      on public.availability_rules(workspace_id, day_of_week);
create index idx_availability_exc_workspace  on public.availability_exceptions(workspace_id, date);
create index idx_waitlist_workspace          on public.waitlist(workspace_id, status);
create unique index uq_waitlist_active_desired on public.waitlist(workspace_id, patient_phone, desired_date)
  where status = 'waiting' and desired_date is not null;
create index idx_waitlist_desired            on public.waitlist(desired_date, status) where desired_date is not null;
create index idx_revenue_workspace           on public.revenue_entries(workspace_id, entry_date);
create index idx_revenue_appointment         on public.revenue_entries(appointment_id);
create index idx_revenue_payment_status      on public.revenue_entries(workspace_id, payment_status, due_date);
create index idx_procedure_catalog_workspace on public.procedure_catalog(workspace_id, is_active);
create index idx_ad_campaigns_workspace      on public.ad_campaigns(workspace_id, period_start);
create index idx_webhook_logs_workspace      on public.webhook_logs(workspace_id, received_at desc);
create index idx_rate_limit_account_phone    on public.rate_limit_log(account_id, phone);
create index idx_handoff_logs_workspace      on public.handoff_logs(workspace_id, sent_at desc);
create index idx_clinic_conf_workspace        on public.clinic_confirmations(workspace_id, created_at desc);
create index idx_clinic_conf_appointment      on public.clinic_confirmations(appointment_id);
create index idx_handoff_hours_workspace     on public.handoff_hours(workspace_id, day_of_week);
create index idx_push_subscriptions_workspace on public.push_subscriptions(workspace_id);
create index idx_push_subscriptions_user      on public.push_subscriptions(user_id);
create index idx_transcriptions_workspace    on public.transcriptions(workspace_id, created_at desc);
create index idx_transcriptions_appointment  on public.transcriptions(appointment_id);
create index idx_transcriptions_patient      on public.transcriptions(patient_id);
create index idx_transcriptions_status       on public.transcriptions(status);
create index idx_transcriptions_archived_at  on public.transcriptions(archived_at);
create index idx_account_notes_account       on public.account_notes(account_id, created_at desc);
create index idx_account_tasks_account       on public.account_tasks(account_id, status);
create index idx_account_tasks_assignee      on public.account_tasks(assigned_to, status, due_date);
create index idx_account_tasks_board         on public.account_tasks(status, position);
create unique index uq_account_tasks_source  on public.account_tasks(source_type, source_ref) where source_type is not null;
create index idx_feedback_status             on public.feedback(status, created_at desc);
create index idx_finance_entries_account     on public.finance_entries(account_id, entry_date desc);
create index idx_finance_entries_type        on public.finance_entries(account_id, type);
create index idx_finance_entries_workspace   on public.finance_entries(account_id, workspace_id, entry_date desc);
create index idx_finance_entries_category    on public.finance_entries(account_id, category_id, entry_date desc);
create index idx_finance_entries_direction   on public.finance_entries(account_id, type, direction, entry_date desc);
create index idx_finance_categories_tree
  on public.finance_categories(account_id, kind, parent_id, sort_order);
create index idx_finance_categories_tree_dir
  on public.finance_categories(account_id, kind, direction, parent_id, sort_order);
-- Impede duas irmãs de mesmo nome (case/acento-insensitive) dentro do mesmo
-- direction; permite mesmo nome em ramos ou direções diferentes. Coalesce
-- porque NULL em unique é sempre distinto.
create unique index idx_finance_categories_unique_sibling
  on public.finance_categories(
    account_id, kind, direction,
    coalesce(parent_id, '00000000-0000-0000-0000-000000000000'::uuid),
    public.normalize_category_name(name)
  );
-- Patrimônio (seção 7C).
create index idx_finance_reserves_account
  on public.finance_reserves(account_id, kind, archived_at);
-- Impede duas caixinhas de mesmo nome no mesmo kind, o que tornaria o fuzzy
-- match do agente do WhatsApp ambíguo. Arquivadas entram no índice de
-- propósito: reusar o nome de uma arquivada confunde o histórico tanto quanto
-- duplicar uma ativa.
create unique index idx_finance_reserves_unique_name
  on public.finance_reserves(account_id, kind, public.normalize_category_name(name));
create index idx_finance_reserve_movements_reserve
  on public.finance_reserve_movements(reserve_id, occurred_at desc);
create index idx_finance_reserve_movements_account
  on public.finance_reserve_movements(account_id, occurred_at desc);
create index idx_finance_investments_account
  on public.finance_investments(account_id, kind, start_date desc);
create index idx_finance_projections_period
  on public.finance_projections(account_id, period_month);
create index idx_finance_goals_account
  on public.finance_goals(account_id, kind, status);
-- Coalesce pelo mesmo motivo de idx_finance_categories_unique_sibling: sem
-- ele, duas projeções da mesma categoria sem subcategoria passariam.
create unique index idx_finance_projections_unique
  on public.finance_projections(
    account_id, category_id,
    coalesce(subcategory_id, '00000000-0000-0000-0000-000000000000'::uuid),
    period_month
  );
create unique index idx_finance_dismissals_unique
  on public.finance_suggestion_dismissals(
    account_id, category_id,
    coalesce(subcategory_id, '00000000-0000-0000-0000-000000000000'::uuid),
    period_month
  );

-- Lookup do webhook do WhatsApp: phone_number_id recebido -> account/bot_config.
create index idx_bot_config_phone_number_id  on public.bot_config(phone_number_id) where phone_number_id is not null;

-- O painel de custo sempre corta por período; conta e unidade são os dois
-- agrupamentos. O último serve a checagem da janela de 24h do WhatsApp, que
-- busca o evento anterior da mesma conversa.
create index idx_cost_events_account   on public.cost_events(account_id, created_at desc);
create index idx_cost_events_workspace on public.cost_events(workspace_id, created_at desc);
create index idx_cost_events_provider  on public.cost_events(provider, created_at desc);
create index idx_cost_events_related   on public.cost_events(provider, related_id, created_at desc);

-- ============================================================
-- 10. TRIGGERS updated_at
-- ============================================================
create or replace function public.handle_updated_at()
returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end; $$;

create trigger trg_accounts_updated_at
  before update on public.accounts
  for each row execute procedure public.handle_updated_at();

create trigger trg_workspaces_updated_at
  before update on public.workspaces
  for each row execute procedure public.handle_updated_at();

create trigger trg_profiles_updated_at
  before update on public.profiles
  for each row execute procedure public.handle_updated_at();

create trigger trg_appointments_updated_at
  before update on public.appointments
  for each row execute procedure public.handle_updated_at();

create trigger trg_health_insurers_updated_at
  before update on public.health_insurers
  for each row execute procedure public.handle_updated_at();

create trigger trg_patient_insurances_updated_at
  before update on public.patient_insurances
  for each row execute procedure public.handle_updated_at();

create trigger trg_tiss_guides_updated_at
  before update on public.tiss_guides
  for each row execute procedure public.handle_updated_at();

create trigger trg_procedure_catalog_updated_at
  before update on public.procedure_catalog
  for each row execute procedure public.handle_updated_at();

create trigger trg_revenue_settings_updated_at
  before update on public.revenue_settings
  for each row execute procedure public.handle_updated_at();

create trigger trg_bot_config_updated_at
  before update on public.bot_config
  for each row execute procedure public.handle_updated_at();

create trigger trg_google_tokens_updated_at
  before update on public.google_tokens
  for each row execute procedure public.handle_updated_at();

create trigger trg_transcriptions_updated_at
  before update on public.transcriptions
  for each row execute procedure public.handle_updated_at();

create trigger trg_account_notes_updated_at
  before update on public.account_notes
  for each row execute procedure public.handle_updated_at();

create trigger trg_account_tasks_updated_at
  before update on public.account_tasks
  for each row execute procedure public.handle_updated_at();

create trigger trg_feedback_updated_at
  before update on public.feedback
  for each row execute procedure public.handle_updated_at();

-- ============================================================
-- 10.1 TRIGGER: account_id sempre derivado de workspace_id
-- ============================================================
-- appointments/conversations/waitlist/ad_campaigns/transcriptions/
-- revenue_entries/revenue_settings carregam workspace_id E account_id. A
-- policy de RLS dessas tabelas testa workspace_id; account_id deixa de ser um
-- valor escolhido pelo cliente ao ser sempre reescrito a partir do workspace
-- (fecha o vetor de "carimbar account_id de outra conta na própria linha" via
-- mass assignment na API).
create or replace function public.enforce_workspace_account()
returns trigger language plpgsql as $$
begin
  if new.workspace_id is not null then
    select w.account_id into new.account_id
    from public.workspaces w
    where w.id = new.workspace_id;
  end if;
  return new;
end;
$$;

create trigger trg_enforce_ws_account before insert or update on public.appointments
  for each row execute procedure public.enforce_workspace_account();
create trigger trg_enforce_ws_account before insert or update on public.conversations
  for each row execute procedure public.enforce_workspace_account();
create trigger trg_enforce_ws_account before insert or update on public.waitlist
  for each row execute procedure public.enforce_workspace_account();
create trigger trg_enforce_ws_account before insert or update on public.ad_campaigns
  for each row execute procedure public.enforce_workspace_account();
create trigger trg_enforce_ws_account before insert or update on public.transcriptions
  for each row execute procedure public.enforce_workspace_account();
create trigger trg_enforce_ws_account before insert or update on public.revenue_entries
  for each row execute procedure public.enforce_workspace_account();
create trigger trg_enforce_ws_account before insert or update on public.revenue_settings
  for each row execute procedure public.enforce_workspace_account();

-- ============================================================
-- 10.1b Clara por unidade: configuração editável só pela equipe MedScale
-- ============================================================
-- Modelos de configuração da Clara (globais da MedScale, /admin/clara/modelos).
-- Aplicar um modelo copia os valores para a unidade; bot_preset_id é só referência.
create table public.bot_presets (
  id               uuid primary key default gen_random_uuid(),
  name             text not null unique,
  description      text,
  scheduling_mode  text not null default 'internal' check (scheduling_mode in ('internal', 'external')),
  intake_fields    text[] not null default '{}'
    check (intake_fields <@ array['full_name','birth_date','insurance','cpf','email','reason','preference']),
  bot_instructions text check (bot_instructions is null or char_length(bot_instructions) <= 1000),
  created_by       uuid references public.profiles(id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

create trigger trg_bot_presets_updated_at
  before update on public.bot_presets
  for each row execute procedure public.handle_updated_at();

insert into public.bot_presets (name, description, scheduling_mode, intake_fields) values
  ('Clínica com agenda própria',
   'A Clara oferece horários e agenda direto pela agenda da MedScale',
   'internal', '{}'),
  ('Médico em clínicas terceiras',
   'O médico atende pela agenda de clínicas parceiras; a Clara coleta os dados e a equipe confirma o horário com a clínica',
   'external', '{full_name,birth_date,insurance,preference}');

-- Colunas aqui (e não no create table) porque referenciam profiles, criada
-- depois de workspaces.
alter table public.workspaces
  add column scheduling_mode text not null default 'internal'
    check (scheduling_mode in ('internal', 'external')),
  add column intake_fields text[] not null default '{}'
    check (intake_fields <@ array['full_name','birth_date','insurance','cpf','email','reason','preference']::text[]),
  add column bot_instructions text
    check (bot_instructions is null or char_length(bot_instructions) <= 1000),
  add column bot_settings_updated_by uuid references public.profiles(id) on delete set null,
  add column bot_settings_updated_at timestamptz,
  add column bot_preset_id uuid references public.bot_presets(id) on delete set null;

-- owner/admin podem dar UPDATE em workspaces, então a RLS não protege estas
-- colunas. Bloqueia JWT de usuário que não seja staff MedScale; service role e
-- SQL Editor passam.
create or replace function public.protect_workspace_bot_settings()
returns trigger language plpgsql as $$
begin
  if (
       new.scheduling_mode is distinct from old.scheduling_mode
    or new.intake_fields is distinct from old.intake_fields
    or new.bot_instructions is distinct from old.bot_instructions
    or new.bot_preset_id is distinct from old.bot_preset_id
    or new.bot_settings_updated_by is distinct from old.bot_settings_updated_by
    or new.bot_settings_updated_at is distinct from old.bot_settings_updated_at
  )
  and coalesce(auth.role(), '') in ('authenticated', 'anon')
  and not public.is_medscale_admin() then
    raise exception 'Somente a equipe MedScale pode alterar a configuração da Clara.'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger workspaces_protect_bot_settings
  before update on public.workspaces
  for each row execute function public.protect_workspace_bot_settings();

-- ============================================================
-- 10.2 TRIGGERS: integridade da árvore de finance_categories (Bloco A)
-- ============================================================
-- Profundidade 2 + coerência account/kind do parent.
create or replace function public.enforce_finance_category_depth()
returns trigger language plpgsql as $$
declare v_parent record;
begin
  if new.parent_id is not null then
    if new.parent_id = new.id then
      raise exception 'finance_categories: categoria não pode ser pai de si mesma';
    end if;
    select account_id, kind, direction, parent_id into v_parent
      from public.finance_categories where id = new.parent_id;
    if not found then
      raise exception 'finance_categories: parent_id % inexistente', new.parent_id;
    end if;
    if v_parent.parent_id is not null then
      raise exception 'finance_categories: profundidade máxima é 2 níveis';
    end if;
    if v_parent.account_id <> new.account_id
       or v_parent.kind <> new.kind
       or v_parent.direction <> new.direction then
      raise exception 'finance_categories: parent_id de outra conta, kind ou direction';
    end if;
    if exists (select 1 from public.finance_categories where parent_id = new.id) then
      raise exception 'finance_categories: categoria com subcategorias não pode virar subcategoria';
    end if;
  end if;
  return new;
end;
$$;

create trigger trg_enforce_finance_category_depth
  before insert or update on public.finance_categories
  for each row execute procedure public.enforce_finance_category_depth();

-- subcategory_id tem que ser filha de category_id; kind da categoria = type;
-- direction da categoria = direction do lançamento.
create or replace function public.enforce_finance_entry_category()
returns trigger language plpgsql as $$
declare v_cat record; v_sub_parent uuid;
begin
  if new.category_id is not null then
    select kind, direction, parent_id into v_cat
      from public.finance_categories where id = new.category_id;
    if not found then raise exception 'finance_entries: category_id inexistente'; end if;
    if v_cat.kind <> new.type then
      raise exception 'finance_entries: kind da categoria difere do type do lançamento';
    end if;
    if v_cat.direction <> new.direction then
      raise exception 'finance_entries: direction da categoria difere do lançamento';
    end if;
  end if;
  if new.subcategory_id is not null then
    if new.category_id is null then
      raise exception 'finance_entries: subcategory_id sem category_id';
    end if;
    select parent_id into v_sub_parent
      from public.finance_categories where id = new.subcategory_id;
    if not found then raise exception 'finance_entries: subcategory_id inexistente'; end if;
    if v_sub_parent is distinct from new.category_id then
      raise exception 'finance_entries: subcategory_id não é filha de category_id';
    end if;
  end if;
  return new;
end;
$$;

create trigger trg_enforce_finance_entry_category
  before insert or update on public.finance_entries
  for each row execute procedure public.enforce_finance_entry_category();

-- ------------------------------------------------------------
-- 10.3 TRIGGERS: integridade do patrimônio (seção 7C)
-- ------------------------------------------------------------

-- O movimento carrega account_id próprio (para a policy ser barata, sem
-- subquery por linha); esta trigger garante que ele nunca divirja do da
-- reserva. Roda BEFORE, então o preenchimento acontece antes do not null.
create or replace function public.enforce_reserve_movement_account()
returns trigger language plpgsql as $$
declare v_account uuid;
begin
  select account_id into v_account
    from public.finance_reserves where id = new.reserve_id;
  if not found then
    raise exception 'finance_reserve_movements: reserve_id % inexistente', new.reserve_id;
  end if;
  -- Preenche quando o insert omite, valida quando informa.
  if new.account_id is null then
    new.account_id := v_account;
  elsif new.account_id <> v_account then
    raise exception 'finance_reserve_movements: account_id diverge do da reserva';
  end if;
  return new;
end;
$$;

create trigger trg_enforce_reserve_movement_account
  before insert or update on public.finance_reserve_movements
  for each row execute procedure public.enforce_reserve_movement_account();

-- period_month sempre no dia 1: sem isso '2026-09-01' e '2026-09-15' seriam
-- dois períodos distintos e furariam o índice único.
create or replace function public.normalize_finance_projection_period()
returns trigger language plpgsql as $$
begin
  new.period_month := date_trunc('month', new.period_month)::date;
  new.updated_at := now();
  return new;
end;
$$;

create trigger trg_normalize_finance_projection_period
  before insert or update on public.finance_projections
  for each row execute procedure public.normalize_finance_projection_period();

-- Mesma normalização para o descarte, sem o updated_at (a tabela não tem).
create or replace function public.normalize_finance_dismissal_period()
returns trigger language plpgsql as $$
begin
  new.period_month := date_trunc('month', new.period_month)::date;
  return new;
end;
$$;

create trigger trg_normalize_finance_dismissal_period
  before insert or update on public.finance_suggestion_dismissals
  for each row execute procedure public.normalize_finance_dismissal_period();

-- Coerência categoria/subcategoria nas duas tabelas que referenciam a árvore:
-- a subcategoria tem que ser filha da categoria, e ambas da mesma conta.
-- Mesmo contrato de enforce_finance_entry_category, generalizado via
-- tg_table_name para servir às duas.
create or replace function public.enforce_finance_category_ref()
returns trigger language plpgsql as $$
declare
  v_cat_account uuid;
  v_sub_parent  uuid;
begin
  select account_id into v_cat_account
    from public.finance_categories where id = new.category_id;
  if not found then
    raise exception '%: category_id inexistente', tg_table_name;
  end if;
  if v_cat_account <> new.account_id then
    raise exception '%: category_id de outra conta', tg_table_name;
  end if;
  if new.subcategory_id is not null then
    select parent_id into v_sub_parent
      from public.finance_categories where id = new.subcategory_id;
    if not found then
      raise exception '%: subcategory_id inexistente', tg_table_name;
    end if;
    if v_sub_parent is distinct from new.category_id then
      raise exception '%: subcategory_id não é filha de category_id', tg_table_name;
    end if;
  end if;
  return new;
end;
$$;

create trigger trg_enforce_finance_projection_category
  before insert or update on public.finance_projections
  for each row execute procedure public.enforce_finance_category_ref();

create trigger trg_enforce_finance_dismissal_category
  before insert or update on public.finance_suggestion_dismissals
  for each row execute procedure public.enforce_finance_category_ref();

-- ============================================================
-- 10.4 FATURAMENTO TISS — integridade de account, numeração atômica e
--      fechamento/envio de lote (ver supabase/billing.sql)
-- ============================================================
-- account_id de insurer_procedures é sempre o da operadora, e o de
-- patient_insurances precisa bater com o do paciente e o da operadora — sem
-- isto um INSERT com account_id forjado passaria pela RLS apontando para a
-- operadora/paciente de outra account.
create or replace function public.enforce_billing_account()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_table_name = 'insurer_procedures' then
    select account_id into new.account_id from public.health_insurers where id = new.insurer_id;
  elsif tg_table_name = 'patient_insurances' then
    if not exists (select 1 from public.health_insurers where id = new.insurer_id and account_id = new.account_id)
       or not exists (select 1 from public.patients where id = new.patient_id and account_id = new.account_id) then
      raise exception 'patient_insurances: paciente e operadora precisam ser da mesma account';
    end if;
  end if;
  return new;
end; $$;

create trigger trg_insurer_procedures_account
  before insert or update on public.insurer_procedures
  for each row execute procedure public.enforce_billing_account();

create trigger trg_patient_insurances_account
  before insert or update on public.patient_insurances
  for each row execute procedure public.enforce_billing_account();

-- Numeração sequencial por operadora (guia e lote). UPDATE ... RETURNING
-- trava a linha: duas guias simultâneas nunca recebem o mesmo número.
create or replace function public.next_tiss_number(p_insurer_id uuid, p_kind text)
returns bigint language plpgsql security definer set search_path = public as $$
declare n bigint;
begin
  if p_kind = 'guide' then
    update public.health_insurers set next_guide_number = next_guide_number + 1
      where id = p_insurer_id returning next_guide_number - 1 into n;
  elsif p_kind = 'batch' then
    update public.health_insurers set next_batch_number = next_batch_number + 1
      where id = p_insurer_id returning next_batch_number - 1 into n;
  else
    raise exception 'invalid kind %', p_kind;
  end if;
  if n is null then raise exception 'insurer not found'; end if;
  return n;
end; $$;

-- Fechamento do lote numa única transação: trava as guias, confere que todas
-- continuam 'ready' e sem lote, grava o lote e marca as guias como 'batched'.
-- Se outra execução (cron duplicado, "Gerar lote agora" simultâneo) pegou
-- alguma guia antes, levanta exceção e nada muda — o chamador apaga o XML
-- que já subiu para o storage.
create or replace function public.finalize_tiss_batch(
  p_account_id   uuid,
  p_insurer_id   uuid,
  p_batch_number bigint,
  p_tiss_version text,
  p_guide_type   text,
  p_xml_path     text,
  p_hash_md5     text,
  p_total_cents  bigint,
  p_created_by   uuid,
  p_guide_ids    uuid[]
)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_batch_id uuid;
  v_locked   int;
begin
  select count(*) into v_locked from (
    select id from public.tiss_guides
    where id = any(p_guide_ids)
      and insurer_id = p_insurer_id
      and account_id = p_account_id
      and status = 'ready'
      and batch_id is null
    for update
  ) g;

  if v_locked <> coalesce(array_length(p_guide_ids, 1), 0) then
    raise exception 'tiss_guides_changed';
  end if;

  insert into public.tiss_batches (
    account_id, insurer_id, batch_number, tiss_version, guide_type, status,
    xml_path, hash_md5, guide_count, total_cents, created_by
  ) values (
    p_account_id, p_insurer_id, p_batch_number, p_tiss_version, p_guide_type, 'generated',
    p_xml_path, p_hash_md5, v_locked, p_total_cents, p_created_by
  ) returning id into v_batch_id;

  update public.tiss_guides
    set status = 'batched', batch_id = v_batch_id
    where id = any(p_guide_ids);

  return v_batch_id;
end; $$;

-- "Marcar como enviado": lote e guias na mesma transação. SECURITY INVOKER —
-- roda com o client do usuário (createClient), então a RLS de admin vale.
create or replace function public.mark_tiss_batch_sent(p_batch_id uuid)
returns boolean language plpgsql security invoker set search_path = public as $$
begin
  update public.tiss_batches
    set status = 'sent', sent_at = now(), sent_by = auth.uid()
    where id = p_batch_id and status = 'generated';
  if not found then return false; end if;

  update public.tiss_guides set status = 'sent'
    where batch_id = p_batch_id and status = 'batched';
  return true;
end; $$;

-- ============================================================
-- 11. TRIGGER: criar profile automaticamente ao cadastrar usuário
-- ============================================================
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer as $$
begin
  insert into public.profiles (id, full_name, email)
  values (
    new.id,
    coalesce(new.raw_user_meta_data->>'full_name', split_part(new.email, '@', 1)),
    new.email
  );
  return new;
end; $$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute procedure public.handle_new_user();

-- ============================================================
-- 12. FUNÇÕES AUXILIARES DE AUTORIZAÇÃO (usadas pelas policies)
-- ============================================================

-- account_ids em que o usuário atual é membro ativo
create or replace function public.my_account_ids()
returns uuid[] language sql security definer stable as $$
  select coalesce(array_agg(account_id), '{}')
  from public.memberships
  where user_id = auth.uid()
    and status = 'active'
$$;

-- workspace_ids que o usuário atual pode acessar (respeita workspace_ids do
-- membership — null nesse campo significa acesso a todos os da account)
create or replace function public.my_workspace_ids()
returns uuid[] language sql security definer stable as $$
  select coalesce(array_agg(w.id), '{}')
  from public.workspaces w
  join public.memberships m on m.account_id = w.account_id
  where m.user_id = auth.uid()
    and m.status  = 'active'
    and w.is_active = true
    and (
      m.workspace_ids is null
      or w.id = any(m.workspace_ids)
    )
$$;

-- papel >= admin do usuário atual num account
create or replace function public.is_account_admin(p_account_id uuid)
returns boolean language sql security definer stable as $$
  select exists (
    select 1 from public.memberships
    where account_id = p_account_id
      and user_id    = auth.uid()
      and status     = 'active'
      and role in ('owner','admin')
  )
$$;

-- é admin interno da MedScale (painel /admin)
create or replace function public.is_medscale_admin()
returns boolean language sql security definer stable as $$
  select exists (
    select 1 from public.medscale_admins
    where user_id = auth.uid()
  )
$$;

-- papel = owner do usuário atual num account. Distinto de is_account_admin
-- (que também aceita 'admin') porque o painel financeiro e finance_entries
-- são exclusivos do owner — dado pessoal, não estendido a sócios/secretárias
-- convidados como 'admin'.
create or replace function public.is_account_owner(p_account_id uuid)
returns boolean language sql security definer stable as $$
  select exists (
    select 1 from public.memberships
    where account_id = p_account_id
      and user_id    = auth.uid()
      and status     = 'active'
      and role       = 'owner'
  )
$$;

-- Provisionamento lazy e idempotente das categorias de uma conta. Chamada no
-- primeiro carregamento de /finance e no agente do WhatsApp. Roda numa única
-- transação (função); advisory lock evita corrida entre dois carregamentos.
-- normalize_category_name (usada aqui) está definida na seção 6, junto do
-- create table public.finance_categories.
-- p_tree: { "pf": [{ "name": "...", "children": ["..."] }, ...], "pj": [...] }
create or replace function public.provision_finance_categories(p_account_id uuid, p_tree jsonb)
returns void language plpgsql as $$
declare
  v_kind        text;
  v_cat         jsonb;
  v_sub         text;
  v_root_id     uuid;
  v_order       int;
  v_suborder    int;
  v_existing    text;
  v_existing_kd text;
begin
  perform pg_advisory_xact_lock(hashtext(p_account_id::text));

  if exists (select 1 from public.finance_categories where account_id = p_account_id) then
    return; -- já provisionada
  end if;

  -- 1. árvore curada
  foreach v_kind in array array['pf','pj'] loop
    v_order := 0;
    for v_cat in select jsonb_array_elements(p_tree -> v_kind) loop
      insert into public.finance_categories (account_id, kind, parent_id, name, sort_order)
      values (p_account_id, v_kind, null, v_cat ->> 'name', v_order)
      returning id into v_root_id;
      v_order := v_order + 1;
      v_suborder := 0;
      for v_sub in select jsonb_array_elements_text(coalesce(v_cat -> 'children', '[]'::jsonb)) loop
        insert into public.finance_categories (account_id, kind, parent_id, name, sort_order)
        values (p_account_id, v_kind, v_root_id, v_sub, v_suborder);
        v_suborder := v_suborder + 1;
      end loop;
    end loop;
  end loop;

  -- 2. derivar do histórico: category texto que não casa com nenhuma raiz
  for v_existing, v_existing_kd in
    select distinct btrim(fe.category), fe.type
    from public.finance_entries fe
    where fe.account_id = p_account_id
      and fe.category is not null and btrim(fe.category) <> ''
  loop
    if not exists (
      select 1 from public.finance_categories c
      where c.account_id = p_account_id and c.kind = v_existing_kd and c.parent_id is null
        and public.normalize_category_name(c.name) = public.normalize_category_name(v_existing)
    ) then
      insert into public.finance_categories (account_id, kind, parent_id, name, sort_order)
      values (
        p_account_id, v_existing_kd, null, v_existing,
        coalesce((select max(sort_order) + 1 from public.finance_categories
                  where account_id = p_account_id and kind = v_existing_kd and parent_id is null), 0)
      );
    end if;
  end loop;

  -- 3. backfill: category texto → category_id da raiz de mesmo kind
  update public.finance_entries fe
  set category_id = c.id
  from public.finance_categories c
  where fe.account_id = p_account_id
    and fe.category_id is null
    and fe.category is not null
    and c.account_id = p_account_id
    and c.parent_id is null
    and c.kind = fe.type
    and public.normalize_category_name(c.name) = public.normalize_category_name(fe.category);
end;
$$;

grant execute on function public.provision_finance_categories(uuid, jsonb) to authenticated, service_role;
grant execute on function public.normalize_category_name(text) to authenticated, service_role;

-- Seed idempotente das categorias-raiz de RECEITA (direction 'in') da conta.
-- Separado de provision_finance_categories porque aquele tem guarda "se já há
-- qualquer categoria, retorna" — contas que já provisionaram despesa não
-- ganhariam receita. Chamado por lib/finance/provision.ts (que roda em
-- /finance, no agente e no espelho do ciclo de receita).
create or replace function public.ensure_finance_income_seed(p_account_id uuid)
returns void language plpgsql as $$
declare v_name text; v_order int;
begin
  perform pg_advisory_xact_lock(hashtext('income-seed:' || p_account_id::text));
  if exists (select 1 from public.finance_categories
             where account_id = p_account_id and direction = 'in') then
    return;
  end if;
  v_order := 0;
  foreach v_name in array array[
    'Consultas particulares','Procedimentos','Convênios','Outras receitas'
  ] loop
    insert into public.finance_categories
      (account_id, kind, direction, parent_id, name, sort_order)
    values (p_account_id, 'pj', 'in', null, v_name, v_order);
    v_order := v_order + 1;
  end loop;
  v_order := 0;
  foreach v_name in array array[
    'Salário / Pró-labore','Aluguéis recebidos','Investimentos','Outras receitas'
  ] loop
    insert into public.finance_categories
      (account_id, kind, direction, parent_id, name, sort_order)
    values (p_account_id, 'pf', 'in', null, v_name, v_order);
    v_order := v_order + 1;
  end loop;
end;
$$;
grant execute on function public.ensure_finance_income_seed(uuid) to authenticated, service_role;

-- ============================================================
-- 12.1 FUNÇÕES — disparo assíncrono do pipeline de transcrição via pg_net.
-- Mesmo padrão de supabase/cron.sql: net.http_post + CRON_SECRET lido do
-- Supabase Vault via public.cron_secret() (definida em cron.sql — rode
-- aquele arquivo antes de ativar o módulo de transcrições, senão estas duas
-- funções existem mas falham em runtime com "function public.cron_secret()
-- does not exist"). p_app_url vem do Node (NEXT_PUBLIC_APP_URL).
-- ============================================================
create or replace function public.trigger_transcription_process(
  p_transcription_id uuid,
  p_app_url text
) returns void language plpgsql security definer as $$
begin
  perform net.http_post(
    url     := p_app_url || '/api/transcriptions/process',
    headers := jsonb_build_object(
      'Content-Type',  'application/json',
      'Authorization', 'Bearer ' || public.cron_secret()
    ),
    body    := jsonb_build_object('transcription_id', p_transcription_id)
  );
end;
$$;

create or replace function public.trigger_transcription_generate(
  p_transcription_id uuid,
  p_app_url text
) returns void language plpgsql security definer as $$
begin
  perform net.http_post(
    url     := p_app_url || '/api/transcriptions/generate-record',
    headers := jsonb_build_object(
      'Content-Type',  'application/json',
      'Authorization', 'Bearer ' || public.cron_secret()
    ),
    body    := jsonb_build_object('transcription_id', p_transcription_id)
  );
end;
$$;

-- ============================================================
-- 13. ROW LEVEL SECURITY
-- ============================================================
alter table public.accounts               enable row level security;
alter table public.workspaces             enable row level security;
alter table public.bot_presets            enable row level security;
alter table public.memberships            enable row level security;
alter table public.invites                enable row level security;
alter table public.medscale_admins        enable row level security;
alter table public.profiles               enable row level security;
alter table public.patients               enable row level security;
alter table public.appointments           enable row level security;
alter table public.conversations          enable row level security;
alter table public.messages               enable row level security;
alter table public.availability_rules     enable row level security;
alter table public.availability_exceptions enable row level security;
alter table public.waitlist               enable row level security;
alter table public.procedure_catalog      enable row level security;
alter table public.revenue_entries        enable row level security;
alter table public.revenue_settings       enable row level security;
alter table public.ad_campaigns           enable row level security;
alter table public.bot_config             enable row level security;
alter table public.google_tokens          enable row level security;
alter table public.webhook_logs           enable row level security;
alter table public.rate_limit_log         enable row level security;
alter table public.handoff_logs           enable row level security;
alter table public.handoff_hours          enable row level security;
alter table public.clinic_confirmations   enable row level security;
alter table public.account_handoff_hours  enable row level security;
alter table public.push_subscriptions     enable row level security;
alter table public.transcriptions         enable row level security;
alter table public.account_notes          enable row level security;
alter table public.account_tasks          enable row level security;
alter table public.health_insurers        enable row level security;
alter table public.insurer_procedures     enable row level security;
alter table public.patient_insurances     enable row level security;
alter table public.tiss_batches           enable row level security;
alter table public.tiss_guides            enable row level security;
alter table public.finance_entries        enable row level security;
alter table public.finance_sessions       enable row level security;
alter table public.finance_categories     enable row level security;
alter table public.finance_reserves              enable row level security;
alter table public.finance_reserve_movements     enable row level security;
alter table public.finance_investments           enable row level security;
alter table public.finance_projections           enable row level security;
alter table public.finance_goals                 enable row level security;
alter table public.finance_suggestion_dismissals enable row level security;
alter table public.finance_suggestion_settings   enable row level security;
alter table public.feedback               enable row level security;
alter table public.cost_events            enable row level security;

-- Accounts: membro lê o(s) próprio(s); admin do account edita
create policy "accounts: members read" on public.accounts
  for select using (id = any(public.my_account_ids()));
create policy "accounts: admin update" on public.accounts
  for update using (public.is_account_admin(id));
create policy "accounts: medscale admin full" on public.accounts
  for all using (public.is_medscale_admin());

-- Workspaces: membros com acesso leem; admin do account gerencia
create policy "workspaces: members read" on public.workspaces
  for select using (id = any(public.my_workspace_ids()));
create policy "workspaces: admin manage" on public.workspaces
  for all using (public.is_account_admin(account_id));
create policy "workspaces: medscale admin full" on public.workspaces
  for all using (public.is_medscale_admin());

-- Memberships: cada um vê as próprias; admin do account gerencia
create policy "memberships: own" on public.memberships
  for select using (user_id = auth.uid());
create policy "memberships: admin manage" on public.memberships
  for all using (public.is_account_admin(account_id));
create policy "memberships: medscale admin full" on public.memberships
  for all using (public.is_medscale_admin());

-- Invites: só o admin do account em questão gerencia. Não existe policy de
-- leitura pública por token — a página de aceite resolve o convite no
-- servidor via service role, exatamente para não expor a tabela inteira
-- (com e-mails e tokens de todo mundo) através da anon key.
create policy "invites: admin manage" on public.invites
  for all using (public.is_account_admin(account_id));
create policy "invites: medscale admin full" on public.invites
  for all using (public.is_medscale_admin());

-- medscale_admins: ninguém acessa via client — só service role (sem policy
-- de select/insert/update/delete para authenticated/anon = acesso negado).

-- Profiles: cada um gerencia o próprio
create policy "profiles: own" on public.profiles
  for all using (id = auth.uid());
-- Sem isto, o admin MedScale não consegue ler nome/e-mail de outros usuários
-- ao listar membros em /admin/accounts/[id] — qualquer leitura de profiles de
-- outro auth.uid() volta vazia.
create policy "profiles: medscale admin full" on public.profiles
  for all using (public.is_medscale_admin());

-- Patients: qualquer membro ativo do account (compartilhado entre workspaces)
create policy "patients: account members" on public.patients
  for all using (account_id = any(public.my_account_ids()));

-- Padrão para as demais tabelas operacionais: workspace_id = um dos meus.
-- Onde a tabela também tem account_id (appointments, waitlist, ad_campaigns,
-- transcriptions), o WITH CHECK é explícito e inclui account_id — sem ele o
-- Postgres reutiliza o USING como WITH CHECK e o account_id novo de um UPDATE
-- não seria validado (a trigger trg_enforce_ws_account já corrige o valor;
-- isto é a segunda camada).
create policy "appointments: workspace members" on public.appointments
  for all
  using (workspace_id = any(public.my_workspace_ids()))
  with check (
    workspace_id = any(public.my_workspace_ids())
    and account_id = any(public.my_account_ids())
  );

-- Conversa sem unidade (a Clara ainda não confirmou qual) é visível para
-- todos os membros da account — ver migration_bot_todas_unidades.sql.
create policy "conversations: workspace members" on public.conversations
  for all
  using (
    workspace_id = any((select public.my_workspace_ids())::uuid[])
    or (workspace_id is null and account_id = any((select public.my_account_ids())::uuid[]))
  )
  with check (
    (workspace_id = any((select public.my_workspace_ids())::uuid[]) and account_id = any((select public.my_account_ids())::uuid[]))
    or (workspace_id is null and account_id = any((select public.my_account_ids())::uuid[]))
  );

create policy "messages: via conversation" on public.messages
  for all using (
    exists (
      select 1 from public.conversations c
      where c.id = conversation_id
        and (
          c.workspace_id = any((select public.my_workspace_ids())::uuid[])
          or (c.workspace_id is null and c.account_id = any((select public.my_account_ids())::uuid[]))
        )
    )
  );

create policy "availability_rules: workspace members" on public.availability_rules
  for all using (workspace_id = any(public.my_workspace_ids()));

create policy "availability_exceptions: workspace members" on public.availability_exceptions
  for all using (workspace_id = any(public.my_workspace_ids()));

create policy "waitlist: workspace members" on public.waitlist
  for all
  using (workspace_id = any(public.my_workspace_ids()))
  with check (
    workspace_id = any(public.my_workspace_ids())
    and account_id = any(public.my_account_ids())
  );

-- Catálogo de procedimentos: leitura/escrita por membro da workspace (o bot e
-- a /agenda leem os preços). O cadastro (create/update) é restrito a owner na
-- camada de API — não é dado sensível como revenue_entries.
create policy "procedure_catalog: workspace members" on public.procedure_catalog
  for all using (workspace_id = any(public.my_workspace_ids()));

-- Exclusivo do owner — mesmo padrão de finance_entries (dado financeiro não
-- é estendido a admin/member, nem via module_overrides).
create policy "revenue_entries: owner only" on public.revenue_entries
  for all using (public.is_account_owner(account_id));

create policy "revenue_settings: owner only" on public.revenue_settings
  for all using (public.is_account_owner(account_id));

create policy "ad_campaigns: workspace members" on public.ad_campaigns
  for all
  using (workspace_id = any(public.my_workspace_ids()))
  with check (
    workspace_id = any(public.my_workspace_ids())
    and account_id = any(public.my_account_ids())
  );

create policy "bot_config: account members" on public.bot_config
  for all using (account_id = any(public.my_account_ids()));

create policy "google_tokens: account members" on public.google_tokens
  for all using (account_id = any(public.my_account_ids()));

create policy "webhook_logs: workspace members" on public.webhook_logs
  for all using (workspace_id = any(public.my_workspace_ids()));

create policy "handoff_logs: workspace members" on public.handoff_logs
  for all using (workspace_id = any(public.my_workspace_ids()));

create policy "clinic_confirmations: workspace members read" on public.clinic_confirmations
  for select using (workspace_id = any(public.my_workspace_ids()));

create policy "handoff_hours: workspace members" on public.handoff_hours
  for all using (workspace_id = any(public.my_workspace_ids()));

create policy "account_handoff_hours: account members read" on public.account_handoff_hours
  for select using (account_id = any(public.my_account_ids()));

create policy "account_handoff_hours: managers write" on public.account_handoff_hours
  for all using (
    exists (select 1 from public.memberships m where m.account_id = account_handoff_hours.account_id
      and m.user_id = auth.uid() and m.status = 'active' and m.role in ('owner', 'admin'))
  ) with check (
    exists (select 1 from public.memberships m where m.account_id = account_handoff_hours.account_id
      and m.user_id = auth.uid() and m.status = 'active' and m.role in ('owner', 'admin'))
  );

-- push_subscriptions: cada usuário só enxerga/gerencia as próprias. O envio
-- (lib/push/send.ts) roda com service_role e ignora esta policy.
create policy "push_subscriptions: own" on public.push_subscriptions
  for all using (user_id = auth.uid()) with check (user_id = auth.uid());

create policy "transcriptions: workspace members" on public.transcriptions
  for all
  using (workspace_id = any(public.my_workspace_ids()))
  with check (
    workspace_id = any(public.my_workspace_ids())
    and account_id = any(public.my_account_ids())
  );

-- account_notes/account_tasks: dado interno de CRM, uso exclusivo dos admins
-- MedScale — sem policy tenant-facing, nunca exposto a membros de account.
create policy "account_notes: medscale admin full" on public.account_notes
  for all using (public.is_medscale_admin());

create policy "account_tasks: medscale admin full" on public.account_tasks
  for all using (public.is_medscale_admin());

-- feedback: sentido único. O membro só insere em nome próprio, numa account
-- da qual é membro; ler e triar é exclusivo dos admins MedScale — nem o autor
-- lê o próprio texto de volta.
create policy "feedback: member insert own" on public.feedback
  for insert with check (
    user_id = auth.uid()
    and account_id = any(public.my_account_ids())
  );

create policy "feedback: medscale admin read"   on public.feedback
  for select using (public.is_medscale_admin());
create policy "feedback: medscale admin update" on public.feedback
  for update using (public.is_medscale_admin());
create policy "feedback: medscale admin delete" on public.feedback
  for delete using (public.is_medscale_admin());

-- finance_entries: dado financeiro pessoal — exclusivo do owner do account,
-- não estendido a admin/member como o restante dos dados operacionais.
create policy "finance_entries: owner only" on public.finance_entries
  for all using (public.is_account_owner(account_id));

-- finance_categories: árvore de categorias do painel financeiro — mesmo padrão
-- exclusivo do owner de finance_entries.
create policy "finance_categories: owner only" on public.finance_categories
  for all using (public.is_account_owner(account_id));

-- Patrimônio (seção 7C): mesma regra exclusiva do owner. O movimento de
-- reserva usa o próprio account_id (duplicado da reserva) para a policy não
-- fazer uma subquery por linha.
create policy "finance_reserves: owner only" on public.finance_reserves
  for all using (public.is_account_owner(account_id));
create policy "finance_reserve_movements: owner only" on public.finance_reserve_movements
  for all using (public.is_account_owner(account_id));
create policy "finance_investments: owner only" on public.finance_investments
  for all using (public.is_account_owner(account_id));
create policy "finance_projections: owner only" on public.finance_projections
  for all using (public.is_account_owner(account_id));
create policy "finance_goals: owner only" on public.finance_goals
  for all using (public.is_account_owner(account_id));
create policy "finance_suggestion_dismissals: owner only" on public.finance_suggestion_dismissals
  for all using (public.is_account_owner(account_id));
create policy "finance_suggestion_settings: owner only" on public.finance_suggestion_settings
  for all using (public.is_account_owner(account_id));

-- finance_sessions: contexto de conversa do bot financeiro — só o webhook
-- (service role) acessa; sem policy tenant-facing.
create policy "finance_sessions: service role only" on public.finance_sessions
  for all using (false);

-- cost_events: custo é informação interna da MedScale sobre a própria margem.
-- Nenhuma clínica vê a própria linha, nem a de outra — só admin interno lê. A
-- escrita acontece exclusivamente via service_role (webhooks e jobs), que
-- bypassa RLS; por isso não existe policy de insert para `authenticated`.
create policy "cost_events: medscale admin read" on public.cost_events
  for select using (public.is_medscale_admin());

-- bot_presets: modelos da Clara, só a equipe MedScale.
create policy "medscale admins manage bot presets" on public.bot_presets
  for all using (public.is_medscale_admin()) with check (public.is_medscale_admin());

-- rate_limit_log: controle de rate limiting do webhook do WhatsApp — só o
-- webhook (service role, que ignora RLS) acessa; deny-all para todo role
-- tenant-facing, mesmo padrão de finance_sessions.
create policy "rate_limit_log: service role only" on public.rate_limit_log
  for all using (false);

-- Necessário para a subscription Realtime da página de detalhe de
-- transcrição (RLS habilitado não é suficiente, a tabela precisa estar na
-- publicação replicada explicitamente).
alter publication supabase_realtime add table public.transcriptions;

-- Faturamento TISS: guias e lotes só owner/admin; operadoras e procedimentos
-- qualquer membro lê (seletor da agenda), só owner/admin escreve; convênio do
-- paciente, qualquer membro.
create policy "health_insurers: members read" on public.health_insurers
  for select using (account_id = any(public.my_account_ids()));
create policy "health_insurers: admin write" on public.health_insurers
  for all using (public.is_account_admin(account_id)) with check (public.is_account_admin(account_id));

create policy "insurer_procedures: members read" on public.insurer_procedures
  for select using (account_id = any(public.my_account_ids()));
create policy "insurer_procedures: admin write" on public.insurer_procedures
  for all using (public.is_account_admin(account_id)) with check (public.is_account_admin(account_id));

create policy "patient_insurances: account members" on public.patient_insurances
  for all using (account_id = any(public.my_account_ids()))
  with check (account_id = any(public.my_account_ids()));

create policy "tiss_guides: admin only" on public.tiss_guides
  for all using (public.is_account_admin(account_id)) with check (public.is_account_admin(account_id));

create policy "tiss_batches: admin only" on public.tiss_batches
  for all using (public.is_account_admin(account_id)) with check (public.is_account_admin(account_id));

-- ============================================================
-- 14. PERMISSÕES (GRANTS) — necessárias ALÉM das policies de RLS
-- ============================================================
-- RLS só entra em ação depois que o Postgres já concedeu o privilégio
-- básico na tabela para o role. Tabelas criadas via SQL Editor (como este
-- script) não ganham os grants automáticos que o Table Editor do Supabase
-- aplica — sem isto, toda operação falha com "permission denied for table X"
-- (código 42501), mesmo autenticado e com a policy de RLS correta.
grant usage on schema public to authenticated;
grant all on all tables in schema public to authenticated;
grant all on all sequences in schema public to authenticated;

alter default privileges in schema public grant all on tables to authenticated;
alter default privileges in schema public grant all on sequences to authenticated;

-- 'service_role' (createAdminClient() em lib/supabase/server.ts) ignora RLS
-- mas ainda precisa destes grants básicos — usado por app/api/cron/*,
-- app/api/admin/accounts/*, app/(auth)/invite/[token], app/api/invites/*,
-- app/api/whatsapp/webhook, lib/llm/agent.ts, lib/bot/*, lib/google/*. Sem
-- isto, todas essas rotas falham com "permission denied for table X".
grant usage on schema public to service_role;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;

alter default privileges in schema public grant all on tables to service_role;
alter default privileges in schema public grant all on sequences to service_role;

revoke execute on function public.trigger_transcription_process(uuid, text) from public, anon, authenticated;
grant execute on function public.trigger_transcription_process(uuid, text) to service_role;
revoke execute on function public.trigger_transcription_generate(uuid, text) from public, anon, authenticated;
grant execute on function public.trigger_transcription_generate(uuid, text) to service_role;

revoke execute on function public.next_tiss_number(uuid, text) from public, anon, authenticated;
grant execute on function public.next_tiss_number(uuid, text) to service_role;
revoke execute on function public.finalize_tiss_batch(uuid, uuid, bigint, text, text, text, text, bigint, uuid, uuid[])
  from public, anon, authenticated;
grant execute on function public.finalize_tiss_batch(uuid, uuid, bigint, text, text, text, text, bigint, uuid, uuid[])
  to service_role;
revoke execute on function public.mark_tiss_batch_sent(uuid) from public, anon;
grant execute on function public.mark_tiss_batch_sent(uuid) to authenticated, service_role;

-- 'anon' propositalmente não recebe grants — nenhuma tabela deste app deve
-- ser lida por usuários não autenticados.

-- ============================================================
-- 15. STORAGE — bucket privado dos XMLs de lote (faturamento TISS)
-- Sem policy para usuários de propósito: upload e download passam só pelo
-- service_role, e o usuário recebe uma signed URL de 5 minutos gerada em
-- /api/billing/batches/[id]/download depois da checagem de papel.
-- Caminho: {account_id}/{insurer_id}/{batch_number}.xml
-- ============================================================
insert into storage.buckets (id, name, public)
values ('tiss-batches', 'tiss-batches', false)
on conflict (id) do nothing;


-- ============================================================
-- 16. AUTORIZAÇÕES TISS (SP/SADT, Internação, Anexo OPME)
-- Mesmo conteúdo de supabase/tiss-authorizations.sql.
-- ============================================================
-- BEGIN TISS AUTHORIZATIONS

-- ============================================================
-- 1. TABELAS
-- ============================================================
-- Cabeçalho da solicitação. A "categoria" é a própria tabela: autorizações
-- nunca entram em tiss_guides, então createBatchesForInsurer não as enxerga.
-- patient_id/insurer_id/parent_id usam NO ACTION (padrão) e não RESTRICT: ao
-- apagar uma account, a cascata remove paciente, operadora e autorizações no
-- mesmo comando, e NO ACTION só confere no fim do comando.
create table if not exists public.tiss_authorizations (
  id                    uuid primary key default gen_random_uuid(),
  account_id            uuid not null references public.accounts(id) on delete cascade,
  workspace_id          uuid not null references public.workspaces(id) on delete cascade,
  patient_id            uuid not null references public.patients(id),
  insurer_id            uuid not null references public.health_insurers(id),
  appointment_id        uuid references public.appointments(id) on delete set null,
  parent_id             uuid references public.tiss_authorizations(id),
  type                  text not null
                        check (type in ('sp_sadt_request','hospitalization_request','opme_request')),
  status                text not null default 'draft'
                        check (status in ('draft','ready','sent','under_review','pending_info',
                                          'authorized','partially_authorized','denied','cancelled')),
  -- next_guide_number da operadora; vira numeroGuiaPrestador (st_texto20),
  -- sequencialTransacao e numeroLote do anexo (st_texto12).
  provider_guide_number text not null check (provider_guide_number ~ '^[0-9]{1,12}$'),
  payload               jsonb not null check (jsonb_typeof(payload) = 'object'),
  missing_fields        text[] not null default '{}',
  -- Resposta da operadora (D6, registrada à mão). Tamanhos do XSD (st_texto20).
  operator_guide_number text check (operator_guide_number is null or char_length(operator_guide_number) between 1 and 20),
  password              text check (password is null or char_length(password) between 1 and 20),
  authorization_date    date,
  password_valid_until  date,
  response_status_code  text check (response_status_code is null or response_status_code in ('1','2','3','4','5','6','7')),
  requested_at          date not null default ((now() at time zone 'America/Sao_Paulo')::date),
  sent_at               timestamptz,
  responded_at          timestamptz,
  created_by            uuid references public.profiles(id) on delete set null,
  updated_by            uuid references public.profiles(id) on delete set null,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  constraint tiss_authorizations_insurer_number_key unique (insurer_id, provider_guide_number),
  constraint tiss_authorizations_parent_by_type check ((type = 'opme_request') = (parent_id is not null)),
  constraint tiss_authorizations_parent_not_self check (parent_id is distinct from id),
  constraint tiss_authorizations_ready_complete check (status <> 'ready' or cardinality(missing_fields) = 0),
  constraint tiss_authorizations_draft_incomplete check (status <> 'draft' or cardinality(missing_fields) > 0)
);

-- Procedimentos (SP/SADT, Internação) ou materiais (OPME) solicitados.
-- Limites = XSD: codigoTabela dm_tabela, codigoProcedimento st_texto10,
-- descricaoProcedimento st_texto150, quantidadeSolicitada st_numerico3,
-- valorSolicitado st_decimal10-2 (até 99.999.999,99), registroANVISA
-- st_texto15, codigoRefFabricante st_texto60, autorizacaoFuncionamento st_texto30.
create table if not exists public.tiss_authorization_items (
  id                      uuid primary key default gen_random_uuid(),
  authorization_id        uuid not null references public.tiss_authorizations(id) on delete cascade,
  account_id              uuid not null references public.accounts(id) on delete cascade,
  position                int  not null check (position between 1 and 999),
  kind                    text not null check (kind in ('procedure','opme')),
  table_code              text not null check (table_code in ('00','18','19','20','22','90','98')),
  code                    text not null check (char_length(code) between 1 and 10),
  description             text not null check (char_length(description) between 1 and 150),
  quantity_requested      int  not null check (quantity_requested between 1 and 999),
  quantity_authorized     int  check (quantity_authorized between 0 and 999),
  manufacturer_option     text check (manufacturer_option in ('1','2','3')),
  requested_value_cents   bigint check (requested_value_cents between 0 and 9999999999),
  authorized_value_cents  bigint check (authorized_value_cents between 0 and 9999999999),
  anvisa_registration     text check (char_length(anvisa_registration) between 1 and 15),
  manufacturer_reference  text check (char_length(manufacturer_reference) between 1 and 60),
  operating_authorization text check (char_length(operating_authorization) between 1 and 30),
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),
  constraint tiss_authorization_items_position_key unique (authorization_id, position),
  constraint tiss_authorization_items_opme_fields check (
    (kind = 'opme' and manufacturer_option is not null)
    or (kind = 'procedure' and manufacturer_option is null and requested_value_cents is null
        and authorized_value_cents is null and anvisa_registration is null
        and manufacturer_reference is null and operating_authorization is null)
  )
);

-- Histórico append-only. data: só números/senha devolvidos pela operadora e
-- metadados (tipo, contagem, hash) — nada de nome, carteirinha ou CID.
create table if not exists public.tiss_authorization_events (
  id               bigint generated always as identity primary key,
  authorization_id uuid not null references public.tiss_authorizations(id) on delete cascade,
  account_id       uuid not null references public.accounts(id) on delete cascade,
  event            text not null check (event in ('created','updated','items_changed','refreshed','ready',
                                                  'sent','response_recorded','cancelled','xml_generated')),
  from_status      text,
  to_status        text,
  actor_id         uuid references public.profiles(id) on delete set null,
  data             jsonb not null default '{}'::jsonb check (jsonb_typeof(data) = 'object'),
  created_at       timestamptz not null default now()
);

create index if not exists idx_tiss_authorizations_account_status
  on public.tiss_authorizations(account_id, status, requested_at desc);
create index if not exists idx_tiss_authorizations_patient on public.tiss_authorizations(patient_id);
create index if not exists idx_tiss_authorizations_parent
  on public.tiss_authorizations(parent_id) where parent_id is not null;
create index if not exists idx_tiss_authorizations_appointment
  on public.tiss_authorizations(appointment_id) where appointment_id is not null;
create index if not exists idx_tiss_authorization_events_authorization
  on public.tiss_authorization_events(authorization_id, id);

-- ============================================================
-- 2. INTEGRIDADE (triggers)
-- ============================================================
-- Insert: paciente, operadora, unidade e agendamento da mesma account; OPME
-- só debaixo de SP/SADT ou Internação do mesmo paciente e operadora.
-- Update: identidade imutável. appointment_id e created_by só podem virar
-- null (on delete set null de appointments/profiles).
create or replace function public.enforce_tiss_authorization()
returns trigger language plpgsql security definer set search_path = '' as $$
declare p public.tiss_authorizations%rowtype;
begin
  if tg_op = 'UPDATE' then
    if (new.id, new.account_id, new.workspace_id, new.patient_id, new.insurer_id, new.parent_id, new.type,
        new.provider_guide_number, new.created_at)
       is distinct from
       (old.id, old.account_id, old.workspace_id, old.patient_id, old.insurer_id, old.parent_id, old.type,
        old.provider_guide_number, old.created_at)
       or (new.appointment_id is distinct from old.appointment_id and new.appointment_id is not null)
       or (new.created_by is distinct from old.created_by and new.created_by is not null) then
      raise exception 'tiss_authorization_immutable' using errcode = '55000';
    end if;
    return new;
  end if;

  if not exists (select 1 from public.workspaces where id = new.workspace_id and account_id = new.account_id)
     or not exists (select 1 from public.patients where id = new.patient_id and account_id = new.account_id)
     or not exists (select 1 from public.health_insurers where id = new.insurer_id and account_id = new.account_id) then
    raise exception 'tiss_authorization_account_mismatch' using errcode = '23514';
  end if;
  if new.appointment_id is not null and not exists (
    select 1 from public.appointments
    where id = new.appointment_id and account_id = new.account_id
      and workspace_id = new.workspace_id and patient_id = new.patient_id
  ) then
    raise exception 'tiss_authorization_appointment_mismatch' using errcode = '23514';
  end if;
  if new.parent_id is not null then
    select * into p from public.tiss_authorizations where id = new.parent_id;
    if not found
       or p.type not in ('sp_sadt_request','hospitalization_request')
       or p.account_id <> new.account_id
       or p.patient_id <> new.patient_id
       or p.insurer_id <> new.insurer_id then
      raise exception 'tiss_authorization_parent_invalid' using errcode = '23514';
    end if;
  end if;
  return new;
end; $$;

-- Item: account sempre a da autorização; 'opme' só em opme_request e
-- 'procedure' só nas outras; o item não troca de autorização.
create or replace function public.enforce_tiss_authorization_item()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_type text; v_account uuid;
begin
  if tg_op = 'UPDATE' and new.authorization_id <> old.authorization_id then
    raise exception 'tiss_authorization_immutable' using errcode = '55000';
  end if;
  select type, account_id into v_type, v_account
    from public.tiss_authorizations where id = new.authorization_id;
  if not found then raise exception 'tiss_authorization_not_found' using errcode = '23503'; end if;
  new.account_id := v_account;
  if (v_type = 'opme_request') <> (new.kind = 'opme') then
    raise exception 'tiss_authorization_item_kind' using errcode = '23514';
  end if;
  return new;
end; $$;

-- Evento: account sempre a da autorização; nenhuma alteração depois de
-- gravado, exceto o "on delete set null" de actor_id quando o usuário some.
create or replace function public.enforce_tiss_authorization_event()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    select account_id into new.account_id from public.tiss_authorizations where id = new.authorization_id;
    return new;
  end if;
  if old.actor_id is not null and new.actor_id is null
     and (new.id, new.authorization_id, new.account_id, new.event, new.from_status, new.to_status, new.data, new.created_at)
         is not distinct from
         (old.id, old.authorization_id, old.account_id, old.event, old.from_status, old.to_status, old.data, old.created_at) then
    return new;
  end if;
  raise exception 'tiss_authorization_events_append_only' using errcode = '55000';
end; $$;

drop trigger if exists trg_tiss_authorizations_enforce on public.tiss_authorizations;
create trigger trg_tiss_authorizations_enforce
  before insert or update on public.tiss_authorizations
  for each row execute procedure public.enforce_tiss_authorization();
drop trigger if exists trg_tiss_authorizations_updated_at on public.tiss_authorizations;
create trigger trg_tiss_authorizations_updated_at
  before update on public.tiss_authorizations
  for each row execute procedure public.handle_updated_at();

drop trigger if exists trg_tiss_authorization_items_enforce on public.tiss_authorization_items;
create trigger trg_tiss_authorization_items_enforce
  before insert or update on public.tiss_authorization_items
  for each row execute procedure public.enforce_tiss_authorization_item();
drop trigger if exists trg_tiss_authorization_items_updated_at on public.tiss_authorization_items;
create trigger trg_tiss_authorization_items_updated_at
  before update on public.tiss_authorization_items
  for each row execute procedure public.handle_updated_at();

drop trigger if exists trg_tiss_authorization_events_enforce on public.tiss_authorization_events;
create trigger trg_tiss_authorization_events_enforce
  before insert or update on public.tiss_authorization_events
  for each row execute procedure public.enforce_tiss_authorization_event();

-- ============================================================
-- 3. RLS — leitura só owner/admin (mesma regra de tiss_guides/tiss_batches);
-- member não lê nada. Escrita só pelos RPCs (não há policy de escrita).
-- ============================================================
alter table public.tiss_authorizations      enable row level security;
alter table public.tiss_authorization_items  enable row level security;
alter table public.tiss_authorization_events enable row level security;

drop policy if exists "tiss_authorizations: admin read" on public.tiss_authorizations;
create policy "tiss_authorizations: admin read" on public.tiss_authorizations
  for select using (public.is_account_admin(account_id));

-- account_id dos itens/eventos é forçado pelo trigger para o da autorização.
drop policy if exists "tiss_authorization_items: admin read" on public.tiss_authorization_items;
create policy "tiss_authorization_items: admin read" on public.tiss_authorization_items
  for select using (public.is_account_admin(account_id));

drop policy if exists "tiss_authorization_events: admin read" on public.tiss_authorization_events;
create policy "tiss_authorization_events: admin read" on public.tiss_authorization_events
  for select using (public.is_account_admin(account_id));

-- ============================================================
-- 4. GRANTS — o schema.sql dá ALL em tabelas novas a authenticated por
-- default privileges; aqui fica só SELECT (a RLS filtra). Sem anon.
-- ============================================================
revoke all on public.tiss_authorizations, public.tiss_authorization_items, public.tiss_authorization_events from anon;
revoke insert, update, delete, truncate on
  public.tiss_authorizations, public.tiss_authorization_items, public.tiss_authorization_events from authenticated;
grant select on
  public.tiss_authorizations, public.tiss_authorization_items, public.tiss_authorization_events to authenticated;
grant all on
  public.tiss_authorizations, public.tiss_authorization_items, public.tiss_authorization_events to service_role;

-- ============================================================
-- 5. RPCs — toda escrita passa por aqui, com o evento na mesma transação
-- ============================================================
create or replace function public.tiss_authorization_require_billing(p_account_id uuid)
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.accounts where id = p_account_id and 'billing' = any(modules)) then
    raise exception 'billing_module_disabled' using errcode = '42501';
  end if;
end; $$;

-- Trava a linha (FOR UPDATE). Outra account: not_found (não revela que
-- existe). Mesma account sem owner/admin: forbidden (P1, como tiss_guides).
-- O lock de um member é desfeito com o rollback do próprio erro.
create or replace function public.tiss_authorization_lock(p_id uuid)
returns public.tiss_authorizations language plpgsql security definer set search_path = '' as $$
declare a public.tiss_authorizations%rowtype;
begin
  if auth.uid() is null then raise exception 'tiss_authorization_forbidden' using errcode = '42501'; end if;
  select * into a from public.tiss_authorizations
    where id = p_id and account_id = any(public.my_account_ids())
    for update;
  if not found then raise exception 'tiss_authorization_not_found' using errcode = 'P0002'; end if;
  if not public.is_account_admin(a.account_id) then
    raise exception 'tiss_authorization_forbidden' using errcode = '42501';
  end if;
  perform public.tiss_authorization_require_billing(a.account_id);
  return a;
end; $$;

-- Substitui todos os itens. O tipo do item vem do tipo da autorização; os
-- CHECKs da tabela validam limites do XSD e o trigger força a account.
create or replace function public.tiss_authorization_write_items(p_authorization_id uuid, p_items jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare v_kind text; v_account uuid;
begin
  select case when type = 'opme_request' then 'opme' else 'procedure' end, account_id
    into v_kind, v_account
    from public.tiss_authorizations where id = p_authorization_id;
  delete from public.tiss_authorization_items where authorization_id = p_authorization_id;
  insert into public.tiss_authorization_items (
    authorization_id, account_id, position, kind, table_code, code, description, quantity_requested,
    manufacturer_option, requested_value_cents, anvisa_registration, manufacturer_reference, operating_authorization
  )
  select p_authorization_id, v_account, x.ord::int, v_kind,
         x.item ->> 'table_code',
         btrim(x.item ->> 'code'),
         btrim(x.item ->> 'description'),
         (x.item ->> 'quantity_requested')::int,
         nullif(x.item ->> 'manufacturer_option', ''),
         (x.item ->> 'requested_value_cents')::bigint,
         nullif(btrim(x.item ->> 'anvisa_registration'), ''),
         nullif(btrim(x.item ->> 'manufacturer_reference'), ''),
         nullif(btrim(x.item ->> 'operating_authorization'), '')
  from jsonb_array_elements(p_items) with ordinality as x(item, ord);
end; $$;

create or replace function public.tiss_authorization_log(p_id uuid, p_event text, p_from text, p_to text, p_data jsonb)
returns void language sql security definer set search_path = '' as $$
  insert into public.tiss_authorization_events (authorization_id, account_id, event, from_status, to_status, actor_id, data)
  select a.id, a.account_id, p_event, p_from, p_to, auth.uid(), coalesce(p_data, '{}'::jsonb)
  from public.tiss_authorizations a where a.id = p_id;
$$;

-- Profissionais solicitantes: membros ativos com CRM da account do workspace.
-- profiles tem RLS "só o próprio"; aqui saem só os campos de identificação do
-- TISS (R3: nada de telefone/e-mail — são digitados na autorização). Só owner/admin.
create or replace function public.tiss_authorization_professionals(p_workspace_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_account uuid;
begin
  select account_id into v_account from public.workspaces
    where id = p_workspace_id and id = any(public.my_workspace_ids());
  if not found or not public.is_account_admin(v_account) then
    raise exception 'tiss_authorization_forbidden' using errcode = '42501';
  end if;
  perform public.tiss_authorization_require_billing(v_account);
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', p.id, 'full_name', p.full_name, 'crm', p.crm, 'crm_uf', p.crm_uf, 'cbo_code', p.cbo_code
    ) order by p.full_name)
    from public.profiles p
    join public.memberships m on m.user_id = p.id
    where m.account_id = v_account and m.status = 'active' and nullif(btrim(p.crm), '') is not null
  ), '[]'::jsonb);
end; $$;

-- Recusa marcar ready se faltarem itens ou os campos que o XSD exige e o
-- Next já lista em missing_fields. Presença apenas: formato continua no XSD.
-- Não roda em draft — rascunho incompleto continua podendo ser salvo.
create or replace function public.tiss_authorization_assert_ready(p_type text, p_payload jsonb, p_item_count integer)
returns void language plpgsql immutable set search_path = '' as $$
begin
  if p_item_count is null or p_item_count <= 0
     or nullif(btrim(p_payload #>> '{beneficiary,card_number}'), '') is null then
    raise exception 'tiss_authorization_not_ready' using errcode = 'P0001';
  end if;
  if p_type = 'opme_request' then
    if nullif(btrim(p_payload #>> '{professional,name}'), '') is null
       or nullif(btrim(p_payload #>> '{professional,phone}'), '') is null
       or nullif(btrim(p_payload #>> '{request,technical_justification}'), '') is null then
      raise exception 'tiss_authorization_not_ready' using errcode = 'P0001';
    end if;
    return;
  end if;
  if nullif(btrim(p_payload #>> '{professional,crm}'), '') is null
     or nullif(btrim(p_payload #>> '{professional,crm_uf}'), '') is null
     or nullif(btrim(p_payload #>> '{professional,cbo_code}'), '') is null
     or (p_type = 'sp_sadt_request' and nullif(btrim(p_payload #>> '{provider,legal_name}'), '') is null) then
    raise exception 'tiss_authorization_not_ready' using errcode = 'P0001';
  end if;
  if p_type = 'hospitalization_request' and (
       nullif(btrim(p_payload #>> '{request,clinical_indication}'), '') is null
       or nullif(btrim(p_payload #>> '{request,hospital,operator_code}'), '') is null
       or nullif(btrim(p_payload #>> '{request,hospital,name}'), '') is null
       or nullif(btrim(p_payload #>> '{request,hospital,suggested_date}'), '') is null
       or (p_payload #>> '{request,daily_count}') is null
     ) then
    raise exception 'tiss_authorization_not_ready' using errcode = 'P0001';
  end if;
end; $$;

-- Cria a solicitação já numerada por next_tiss_number(insurer, 'guide') — o
-- mesmo contador das guias (D4/P4). payload e missing_fields vêm do servidor
-- Next (lib/billing/authorizations); aqui só se garante o que não pode ser
-- forjado: owner/admin, módulo, operadora TISS completa, payload da mesma
-- operadora, pai do OPME, draft sem itens e ready sem o essencial.
create or replace function public.create_tiss_authorization(
  p_workspace_id   uuid,
  p_patient_id     uuid,
  p_insurer_id     uuid,
  p_type           text,
  p_appointment_id uuid,
  p_parent_id      uuid,
  p_payload        jsonb,
  p_missing_fields text[],
  p_items          jsonb
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  w         public.workspaces%rowtype;
  i         public.health_insurers%rowtype;
  v_parent  public.tiss_authorizations%rowtype;
  v_number  bigint;
  v_id      uuid;
  v_missing text[] := coalesce(p_missing_fields, '{}');
  v_status  text;
begin
  if auth.uid() is null then raise exception 'tiss_authorization_forbidden' using errcode = '42501'; end if;
  select * into w from public.workspaces where id = p_workspace_id and id = any(public.my_workspace_ids());
  if not found or not public.is_account_admin(w.account_id) then
    raise exception 'tiss_authorization_forbidden' using errcode = '42501';
  end if;
  perform public.tiss_authorization_require_billing(w.account_id);

  if p_type is null or p_type not in ('sp_sadt_request','hospitalization_request','opme_request')
     or jsonb_typeof(p_payload) is distinct from 'object'
     or jsonb_typeof(p_items) is distinct from 'array'
     or p_payload ->> 'type' is distinct from p_type then
    raise exception 'tiss_authorization_invalid' using errcode = '22023';
  end if;

  if (p_type = 'opme_request') <> (p_parent_id is not null) then
    raise exception 'tiss_authorization_parent_invalid' using errcode = '22023';
  end if;
  if p_parent_id is not null then
    -- FOR SHARE: um cancelamento simultâneo do pai espera esta transação.
    select * into v_parent from public.tiss_authorizations
      where id = p_parent_id and account_id = w.account_id
      for share;
    if not found or v_parent.status = 'cancelled' or v_parent.workspace_id <> w.id then
      raise exception 'tiss_authorization_parent_invalid' using errcode = '22023';
    end if;
  end if;

  -- Trava a linha da operadora (mesmo lock de ensure_tiss_guide_for_appointment)
  -- e confere a identidade TISS antes de consumir número.
  select * into i from public.health_insurers
    where id = p_insurer_id and account_id = w.account_id
    for update;
  if not found or i.ans_registry is null or i.provider_code is null then
    raise exception 'tiss_insurer_incomplete' using errcode = '22023';
  end if;
  if p_payload #>> '{insurer,ans_registry}' is distinct from i.ans_registry
     or p_payload #>> '{insurer,provider_code}' is distinct from i.provider_code then
    raise exception 'tiss_authorization_payload_mismatch' using errcode = '22023';
  end if;

  if jsonb_array_length(p_items) = 0 and not ('items' = any(v_missing)) then
    v_missing := array_append(v_missing, 'items');
  end if;
  if cardinality(v_missing) = 0 then
    perform public.tiss_authorization_assert_ready(p_type, p_payload, jsonb_array_length(p_items));
  end if;
  v_status := case when cardinality(v_missing) = 0 then 'ready' else 'draft' end;

  -- D4/P4: a função existente, sem alteração. Ela repete is_account_admin e o
  -- módulo; auth.uid()/auth.role() vêm dos GUCs da sessão, que o security
  -- definer não troca. Se o insert abaixo falhar, o rollback devolve o número.
  v_number := public.next_tiss_number(i.id, 'guide');

  insert into public.tiss_authorizations (
    account_id, workspace_id, patient_id, insurer_id, appointment_id, parent_id, type, status,
    provider_guide_number, payload, missing_fields, created_by, updated_by
  ) values (
    w.account_id, w.id, p_patient_id, i.id, p_appointment_id, p_parent_id, p_type, v_status,
    v_number::text, p_payload, v_missing, auth.uid(), auth.uid()
  ) returning id into v_id;

  perform public.tiss_authorization_write_items(v_id, p_items);
  perform public.tiss_authorization_log(v_id, 'created', null, v_status,
    jsonb_build_object('type', p_type, 'provider_guide_number', v_number::text));

  return jsonb_build_object('id', v_id, 'status', v_status, 'provider_guide_number', v_number::text);
end; $$;

-- Conteúdo (payload, itens, data da solicitação): só em draft/ready e com o
-- updated_at que o usuário viu (concorrência otimista). Status recalculado.
create or replace function public.update_tiss_authorization(
  p_id                  uuid,
  p_expected_updated_at timestamptz,
  p_payload             jsonb,
  p_missing_fields      text[],
  p_items               jsonb default null,
  p_requested_at        date default null,
  p_event               text default 'updated'
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  a         public.tiss_authorizations%rowtype;
  v_from    text;
  v_missing text[] := coalesce(p_missing_fields, '{}');
  v_status  text;
begin
  if p_event is null or p_event not in ('updated', 'refreshed')
     or jsonb_typeof(p_payload) is distinct from 'object'
     or (p_items is not null and jsonb_typeof(p_items) <> 'array') then
    raise exception 'tiss_authorization_invalid' using errcode = '22023';
  end if;
  a := public.tiss_authorization_lock(p_id);
  if a.status not in ('draft', 'ready') then
    raise exception 'tiss_authorization_not_editable' using errcode = 'P0001';
  end if;
  if a.updated_at is distinct from p_expected_updated_at then
    raise exception 'tiss_authorization_changed' using errcode = 'P0001';
  end if;
  if p_payload ->> 'type' is distinct from a.type then
    raise exception 'tiss_authorization_invalid' using errcode = '22023';
  end if;
  -- Operadora do payload: a que já estava no snapshot ou a atual ("Recarregar dados").
  if (p_payload #>> '{insurer,ans_registry}', p_payload #>> '{insurer,provider_code}')
       is distinct from (a.payload #>> '{insurer,ans_registry}', a.payload #>> '{insurer,provider_code}')
     and not exists (
       select 1 from public.health_insurers
       where id = a.insurer_id
         and ans_registry = p_payload #>> '{insurer,ans_registry}'
         and provider_code = p_payload #>> '{insurer,provider_code}'
     ) then
    raise exception 'tiss_authorization_payload_mismatch' using errcode = '22023';
  end if;

  if p_items is not null then
    perform public.tiss_authorization_write_items(a.id, p_items);
  end if;
  if not exists (select 1 from public.tiss_authorization_items where authorization_id = a.id)
     and not ('items' = any(v_missing)) then
    v_missing := array_append(v_missing, 'items');
  end if;
  if cardinality(v_missing) = 0 then
    perform public.tiss_authorization_assert_ready(
      a.type, p_payload,
      (select count(*)::int from public.tiss_authorization_items where authorization_id = a.id)
    );
  end if;

  v_from := a.status;
  v_status := case when cardinality(v_missing) = 0 then 'ready' else 'draft' end;
  update public.tiss_authorizations set
    payload = p_payload,
    missing_fields = v_missing,
    status = v_status,
    requested_at = coalesce(p_requested_at, requested_at),
    updated_by = auth.uid()
  where id = a.id
  returning * into a;

  perform public.tiss_authorization_log(a.id, p_event, v_from, v_status, '{}'::jsonb);
  if p_items is not null then
    perform public.tiss_authorization_log(a.id, 'items_changed', null, null,
      jsonb_build_object('count', jsonb_array_length(p_items)));
  end if;
  if v_from = 'draft' and v_status = 'ready' then
    perform public.tiss_authorization_log(a.id, 'ready', v_from, v_status, '{}'::jsonb);
  end if;
  return jsonb_build_object('id', a.id, 'status', a.status, 'updated_at', a.updated_at);
end; $$;

-- D3: ready → sent; draft|ready|sent|under_review|pending_info → cancelled.
-- Papel: owner/admin, conferido em tiss_authorization_lock (P1).
create or replace function public.transition_tiss_authorization(
  p_id uuid, p_to text, p_expected_updated_at timestamptz
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare a public.tiss_authorizations%rowtype; v_from text;
begin
  if p_to is null or p_to not in ('sent', 'cancelled') then
    raise exception 'tiss_authorization_invalid_transition' using errcode = '22023';
  end if;
  a := public.tiss_authorization_lock(p_id);
  if a.updated_at is distinct from p_expected_updated_at then
    raise exception 'tiss_authorization_changed' using errcode = 'P0001';
  end if;
  v_from := a.status;
  if p_to = 'sent' and v_from <> 'ready' then
    raise exception 'tiss_authorization_invalid_transition' using errcode = 'P0001';
  end if;
  if p_to = 'cancelled' and v_from not in ('draft', 'ready', 'sent', 'under_review', 'pending_info') then
    raise exception 'tiss_authorization_invalid_transition' using errcode = 'P0001';
  end if;
  update public.tiss_authorizations set
    status = p_to,
    sent_at = case when p_to = 'sent' then now() else sent_at end,
    updated_by = auth.uid()
  where id = a.id
  returning * into a;
  perform public.tiss_authorization_log(a.id, p_to, v_from, p_to, '{}'::jsonb);
  return jsonb_build_object('id', a.id, 'status', a.status, 'updated_at', a.updated_at);
end; $$;

-- D6: resposta registrada à mão. dm_statusSolicitacao → status (D3).
-- R1: owner/admin podem registrar de novo sobre authorized/partially_authorized/
-- denied (correção de digitação); nunca a partir de draft/ready/cancelled.
create or replace function public.record_tiss_authorization_response(
  p_id                    uuid,
  p_expected_updated_at   timestamptz,
  p_status_code           text,
  p_operator_guide_number text,
  p_password              text,
  p_authorization_date    date,
  p_password_valid_until  date,
  p_items                 jsonb default '[]'::jsonb
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  a      public.tiss_authorizations%rowtype;
  v_from text;
  v_to   text;
  v_items jsonb := coalesce(p_items, '[]'::jsonb);
begin
  v_to := case p_status_code
    when '1' then 'authorized'
    when '2' then 'under_review'
    when '3' then 'denied'
    when '4' then 'pending_info'
    when '5' then 'pending_info'
    when '6' then 'cancelled'
    when '7' then 'partially_authorized'
  end;
  if v_to is null or jsonb_typeof(v_items) <> 'array' then
    raise exception 'tiss_authorization_invalid' using errcode = '22023';
  end if;
  a := public.tiss_authorization_lock(p_id);
  if a.updated_at is distinct from p_expected_updated_at then
    raise exception 'tiss_authorization_changed' using errcode = 'P0001';
  end if;
  v_from := a.status;
  if v_from not in ('sent', 'under_review', 'pending_info', 'authorized', 'partially_authorized', 'denied') then
    raise exception 'tiss_authorization_invalid_transition' using errcode = 'P0001';
  end if;
  if exists (
    select 1 from jsonb_array_elements(v_items) x
    where not exists (
      select 1 from public.tiss_authorization_items it
      where it.authorization_id = a.id and it.id::text = x ->> 'id'
    )
  ) then
    raise exception 'tiss_authorization_item_not_found' using errcode = '22023';
  end if;
  if exists (
    select 1
    from jsonb_array_elements(v_items) x
    join public.tiss_authorization_items it
      on it.authorization_id = a.id and it.id::text = x ->> 'id'
    where (x ->> 'quantity_authorized') is not null
      and (x ->> 'quantity_authorized')::int > it.quantity_requested
  ) then
    raise exception 'tiss_authorization_quantity' using errcode = '22023';
  end if;

  update public.tiss_authorization_items it set
    quantity_authorized    = (x.item ->> 'quantity_authorized')::int,
    authorized_value_cents = (x.item ->> 'authorized_value_cents')::bigint
  from jsonb_array_elements(v_items) as x(item)
  where it.authorization_id = a.id and it.id::text = x.item ->> 'id';

  update public.tiss_authorizations set
    status                = v_to,
    response_status_code  = p_status_code,
    operator_guide_number = nullif(btrim(p_operator_guide_number), ''),
    password              = nullif(btrim(p_password), ''),
    authorization_date    = p_authorization_date,
    password_valid_until  = p_password_valid_until,
    responded_at          = now(),
    updated_by            = auth.uid()
  where id = a.id
  returning * into a;

  perform public.tiss_authorization_log(a.id, 'response_recorded', v_from, v_to, jsonb_build_object(
    'status_code', p_status_code,
    'operator_guide_number', a.operator_guide_number,
    'password', a.password,
    'authorization_date', a.authorization_date,
    'password_valid_until', a.password_valid_until
  ));
  return jsonb_build_object('id', a.id, 'status', a.status, 'updated_at', a.updated_at);
end; $$;

-- O XML não é guardado (D5); o download só deixa rastro do hash gerado.
create or replace function public.log_tiss_authorization_xml(p_id uuid, p_hash text)
returns void language plpgsql security definer set search_path = '' as $$
declare a public.tiss_authorizations%rowtype;
begin
  if coalesce(p_hash, '') !~ '^[a-f0-9]{32}$' then
    raise exception 'tiss_authorization_invalid' using errcode = '22023';
  end if;
  a := public.tiss_authorization_lock(p_id);
  if a.status = 'draft' then
    raise exception 'tiss_authorization_incomplete' using errcode = 'P0001';
  end if;
  if a.status = 'cancelled' then
    raise exception 'tiss_authorization_cancelled' using errcode = 'P0001';
  end if;
  perform public.tiss_authorization_log(a.id, 'xml_generated', null, null, jsonb_build_object('hash', p_hash));
end; $$;

revoke all on function public.tiss_authorization_assert_ready(text, jsonb, integer) from public, anon, authenticated;
revoke all on function public.tiss_authorization_require_billing(uuid) from public, anon, authenticated;
revoke all on function public.tiss_authorization_lock(uuid) from public, anon, authenticated;
revoke all on function public.tiss_authorization_write_items(uuid, jsonb) from public, anon, authenticated;
revoke all on function public.tiss_authorization_log(uuid, text, text, text, jsonb) from public, anon, authenticated;
revoke all on function public.enforce_tiss_authorization() from public, anon, authenticated;
revoke all on function public.enforce_tiss_authorization_item() from public, anon, authenticated;
revoke all on function public.enforce_tiss_authorization_event() from public, anon, authenticated;

revoke all on function public.tiss_authorization_professionals(uuid) from public, anon;
grant execute on function public.tiss_authorization_professionals(uuid) to authenticated;
revoke all on function public.create_tiss_authorization(uuid, uuid, uuid, text, uuid, uuid, jsonb, text[], jsonb) from public, anon;
grant execute on function public.create_tiss_authorization(uuid, uuid, uuid, text, uuid, uuid, jsonb, text[], jsonb) to authenticated;
revoke all on function public.update_tiss_authorization(uuid, timestamptz, jsonb, text[], jsonb, date, text) from public, anon;
grant execute on function public.update_tiss_authorization(uuid, timestamptz, jsonb, text[], jsonb, date, text) to authenticated;
revoke all on function public.transition_tiss_authorization(uuid, text, timestamptz) from public, anon;
grant execute on function public.transition_tiss_authorization(uuid, text, timestamptz) to authenticated;
revoke all on function public.record_tiss_authorization_response(uuid, timestamptz, text, text, text, date, date, jsonb) from public, anon;
grant execute on function public.record_tiss_authorization_response(uuid, timestamptz, text, text, text, date, date, jsonb) to authenticated;
revoke all on function public.log_tiss_authorization_xml(uuid, text) from public, anon;
grant execute on function public.log_tiss_authorization_xml(uuid, text) to authenticated;

-- END TISS AUTHORIZATIONS

-- Ajuste incremental para instalações que já executaram billing.sql.
-- O mesmo bloco está em billing.sql e schema.sql.
-- BEGIN BILLING AUTHENTICATED OPERATIONS

-- Apenas os dados profissionais necessários para o snapshot. A RLS de
-- profiles continua privada; membros não recebem estes dados pelo RPC.
create or replace function public.tiss_professional_for_appointment(p_appointment_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare a public.appointments%rowtype;
begin
  select * into a from public.appointments where id = p_appointment_id;
  if not found then return null; end if;
  if auth.role() is distinct from 'service_role' and (
    not public.is_account_admin(a.account_id)
    or not (a.workspace_id = any(public.my_workspace_ids()))
  ) then raise exception 'billing_forbidden' using errcode = '42501'; end if;
  if not exists (select 1 from public.accounts where id = a.account_id and 'billing' = any(modules)) then
    raise exception 'billing_module_disabled' using errcode = '42501';
  end if;
  return (select jsonb_build_object(
    'full_name', p.full_name, 'crm', p.crm, 'crm_uf', p.crm_uf, 'cbo_code', p.cbo_code
  ) from public.profiles p where p.id = a.doctor_id and exists (
    select 1 from public.memberships m where m.user_id = p.id and m.account_id = a.account_id
  ));
end; $$;
revoke all on function public.tiss_professional_for_appointment(uuid) from public, anon;
grant execute on function public.tiss_professional_for_appointment(uuid) to authenticated, service_role;

-- Membros podem disparar a geração ao concluir uma consulta acessível.
-- Nenhum payload, carteirinha, CID ou nome sai desta função. O lock do
-- agendamento e a inserção ficam na mesma transação, inclusive a numeração.
create or replace function public.ensure_tiss_guide_for_appointment(p_appointment_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  a public.appointments%rowtype;
  i public.health_insurers%rowtype;
  pi public.patient_insurances%rowtype;
  pr public.insurer_procedures%rowtype;
  w public.workspaces%rowtype;
  prof public.profiles%rowtype;
  v_insurer_id uuid;
  v_guide_id uuid;
  v_number bigint;
  v_type text;
  v_date date;
  v_name text;
  v_cid text;
  v_payload jsonb;
  v_missing text[] := '{}';
  v_status public.tiss_guide_status;
begin
  select * into a from public.appointments
    where id = p_appointment_id and (
      auth.role() = 'service_role' or workspace_id = any(public.my_workspace_ids())
    ) for update;
  if not found then return jsonb_build_object('status', 'skipped', 'reason', 'not_found'); end if;
  if a.billing_type <> 'convenio' then return jsonb_build_object('status', 'skipped', 'reason', 'not_convenio'); end if;
  if a.status <> 'realizado' then return jsonb_build_object('status', 'skipped', 'reason', 'not_realizado'); end if;
  if not exists (select 1 from public.accounts where id = a.account_id and 'billing' = any(modules)) then
    return jsonb_build_object('status', 'skipped', 'reason', 'module_off');
  end if;
  select id into v_guide_id from public.tiss_guides where appointment_id = a.id;
  if found then return jsonb_build_object('status', 'exists', 'guideId', v_guide_id); end if;

  select * into pi from public.patient_insurances
    where id = a.patient_insurance_id and account_id = a.account_id and patient_id = a.patient_id;
  select * into pr from public.insurer_procedures where id = a.insurer_procedure_id and account_id = a.account_id;
  v_insurer_id := coalesce(a.insurer_id, pi.insurer_id, pr.insurer_id);
  select * into i from public.health_insurers where id = v_insurer_id and account_id = a.account_id;
  if not found then return jsonb_build_object('status', 'skipped', 'reason', 'no_insurer'); end if;
  if i.ans_registry is null or i.provider_code is null then
    return jsonb_build_object('status', 'skipped', 'reason', 'no_insurer');
  end if;
  if pi.insurer_id is distinct from i.id then pi := null; end if;
  if pr.insurer_id is distinct from i.id then pr := null; end if;
  select * into w from public.workspaces where id = a.workspace_id and account_id = a.account_id;
  if not found then return jsonb_build_object('status', 'skipped', 'reason', 'not_found'); end if;
  select * into prof from public.profiles p where p.id = a.doctor_id and exists (
    select 1 from public.memberships m where m.user_id = p.id and m.account_id = a.account_id
  );
  select full_name into v_name from public.patients where id = a.patient_id and account_id = a.account_id;
  select medical_record_final #>> '{soap,A,cid10}' into v_cid from public.transcriptions
    where appointment_id = a.id and account_id = a.account_id and workspace_id = a.workspace_id
      and status = 'signed' order by signed_at desc limit 1;
  v_type := coalesce(pr.guide_type, i.default_consult_guide);
  v_date := (a.scheduled_at at time zone 'America/Sao_Paulo')::date;
  v_payload := jsonb_build_object(
    'insurer', jsonb_build_object('ans_registry', i.ans_registry, 'provider_code', i.provider_code, 'tiss_version', i.tiss_version),
    'provider', jsonb_build_object('cnes', nullif(btrim(w.cnes), ''), 'cnpj', nullif(btrim(w.cnpj), ''), 'legal_name', nullif(btrim(w.legal_name), '')),
    'professional', jsonb_build_object('name', coalesce(prof.full_name, ''), 'crm', nullif(btrim(prof.crm), ''), 'crm_uf', nullif(btrim(prof.crm_uf), ''), 'cbo_code', nullif(btrim(prof.cbo_code), '')),
    'beneficiary', jsonb_build_object('card_number', nullif(btrim(pi.card_number), ''), 'name', coalesce(v_name, a.patient_name), 'valid_until', pi.valid_until),
    'service', jsonb_build_object(
      'date', v_date, 'guide_type', v_type, 'is_return', a.type = 'retorno',
      'tuss_code', nullif(btrim(pr.tuss_code), ''), 'description', nullif(btrim(pr.description), ''), 'price_cents', coalesce(pr.price_cents, 0),
      'authorization_number', nullif(btrim(a.authorization_number), ''), 'authorization_date', a.authorization_date, 'cid10', nullif(btrim(v_cid), '')
    )
  );
  -- Mesmas regras de computeMissingFields em lib/billing/guides.ts;
  -- consulta e SP/SADT da versão 4.03.00 não exigem CID.
  if v_payload #>> '{beneficiary,card_number}' is null then v_missing := array_append(v_missing, 'beneficiary.card_number'); end if;
  if coalesce(v_payload #>> '{provider,cnes}', '') !~ '^\d{7}$' then v_missing := array_append(v_missing, 'provider.cnes'); end if;
  if v_type = 'sp_sadt' and v_payload #>> '{provider,legal_name}' is null then v_missing := array_append(v_missing, 'provider.legal_name'); end if;
  if coalesce(v_payload #>> '{professional,crm}', '') !~ '\d' then v_missing := array_append(v_missing, 'professional.crm'); end if;
  if coalesce(v_payload #>> '{professional,crm_uf}', '') <> all(array['AC','AL','AP','AM','BA','CE','DF','ES','GO','MA','MT','MS','MG','PA','PB','PR','PE','PI','RJ','RN','RS','RO','RR','SC','SP','SE','TO']) then
    v_missing := array_append(v_missing, 'professional.crm_uf');
  end if;
  if coalesce(v_payload #>> '{professional,cbo_code}', '') !~ '^\d{6}$' then v_missing := array_append(v_missing, 'professional.cbo_code'); end if;
  if v_payload #>> '{service,tuss_code}' is null then v_missing := array_append(v_missing, 'service.tuss_code'); end if;
  if v_type = 'sp_sadt' and v_payload #>> '{service,description}' is null then v_missing := array_append(v_missing, 'service.description'); end if;
  if a.type is null then v_missing := array_append(v_missing, 'service.consultation_type'); end if;
  if v_type = 'sp_sadt' and v_payload #>> '{service,authorization_number}' is not null and a.authorization_date is null then
    v_missing := array_append(v_missing, 'service.authorization_date');
  end if;
  v_status := case when cardinality(v_missing) = 0 then 'ready'::public.tiss_guide_status else 'draft'::public.tiss_guide_status end;
  update public.health_insurers set next_guide_number = next_guide_number + 1
    where id = i.id returning next_guide_number - 1 into v_number;
  insert into public.tiss_guides (
    account_id, workspace_id, appointment_id, insurer_id, guide_type, provider_guide_number,
    status, payload, missing_fields, total_cents, service_date
  ) values (a.account_id, a.workspace_id, a.id, i.id, v_type, v_number::text,
    v_status, v_payload, v_missing, coalesce(pr.price_cents, 0), v_date) returning id into v_guide_id;
  return jsonb_build_object('status', 'created', 'guideId', v_guide_id, 'guideStatus', v_status,
    'accountId', a.account_id, 'guideType', v_type, 'hasMissingFields', cardinality(v_missing) > 0);
end; $$;
revoke all on function public.ensure_tiss_guide_for_appointment(uuid) from public, anon;
grant execute on function public.ensure_tiss_guide_for_appointment(uuid) to authenticated, service_role;

-- Numeração de lotes manuais: autorização dentro da função, inclusive
-- quando chamada diretamente via PostgREST, sem a rota Next.js.
create or replace function public.next_tiss_number(p_insurer_id uuid, p_kind text)
returns bigint language plpgsql security definer set search_path = '' as $$
declare n bigint; v_account_id uuid;
begin
  select account_id into v_account_id from public.health_insurers where id = p_insurer_id;
  if not found then raise exception 'insurer not found'; end if;
  if auth.role() is distinct from 'service_role' and not public.is_account_admin(v_account_id) then
    raise exception 'billing_forbidden' using errcode = '42501';
  end if;
  if not exists (select 1 from public.accounts where id = v_account_id and 'billing' = any(modules)) then
    raise exception 'billing_module_disabled' using errcode = '42501';
  end if;
  if p_kind = 'guide' then
    update public.health_insurers set next_guide_number = next_guide_number + 1 where id = p_insurer_id returning next_guide_number - 1 into n;
  elsif p_kind = 'batch' then
    update public.health_insurers set next_batch_number = next_batch_number + 1 where id = p_insurer_id returning next_batch_number - 1 into n;
  else raise exception 'invalid kind'; end if;
  return n;
end; $$;
revoke all on function public.next_tiss_number(uuid, text) from public, anon;
grant execute on function public.next_tiss_number(uuid, text) to authenticated, service_role;

-- Retira a assinatura antiga para não deixar um caminho sem conferência
-- dos snapshots. O novo RPC usa RLS e locks em ordem determinística.
drop function if exists public.finalize_tiss_batch(uuid, uuid, bigint, text, text, text, text, bigint, uuid, uuid[]);
create or replace function public.finalize_tiss_batch(
  p_account_id uuid, p_insurer_id uuid, p_batch_number bigint, p_tiss_version text,
  p_guide_type text, p_xml_path text, p_hash_md5 text, p_total_cents bigint,
  p_created_by uuid, p_guide_ids uuid[], p_expected_updated_at jsonb
) returns uuid language plpgsql security invoker set search_path = '' as $$
declare v_batch_id uuid; v_locked int; v_total bigint;
begin
  if auth.role() is distinct from 'service_role' and (
    not public.is_account_admin(p_account_id) or p_created_by is distinct from auth.uid()
  ) then raise exception 'billing_forbidden' using errcode = '42501'; end if;
  if not exists (select 1 from public.accounts where id = p_account_id and 'billing' = any(modules)) then
    raise exception 'billing_module_disabled' using errcode = '42501';
  end if;
  if not exists (select 1 from public.health_insurers where id = p_insurer_id and account_id = p_account_id and tiss_version = p_tiss_version) then
    raise exception 'billing_insurer_mismatch';
  end if;
  if coalesce(cardinality(p_guide_ids), 0) = 0
    or p_xml_path is distinct from p_account_id::text || '/' || p_insurer_id::text || '/' || p_batch_number::text || '.xml'
    or coalesce(p_hash_md5, '') !~ '^[a-f0-9]{32}$' then raise exception 'billing_invalid_batch'; end if;
  select count(*), coalesce(sum(total_cents), 0) into v_locked, v_total from (
    select id, total_cents from public.tiss_guides where id = any(p_guide_ids)
      and insurer_id = p_insurer_id and account_id = p_account_id
      and guide_type = p_guide_type and status = 'ready' and batch_id is null
      and updated_at = (p_expected_updated_at ->> id::text)::timestamptz
    order by id for update
  ) g;
  if v_locked <> cardinality(p_guide_ids) then raise exception 'tiss_guides_changed'; end if;
  if v_total <> p_total_cents then raise exception 'billing_total_mismatch'; end if;
  insert into public.tiss_batches (
    account_id, insurer_id, batch_number, tiss_version, guide_type, status,
    xml_path, hash_md5, guide_count, total_cents, created_by
  ) values (p_account_id, p_insurer_id, p_batch_number, p_tiss_version, p_guide_type,
    'generated', p_xml_path, p_hash_md5, v_locked, v_total, p_created_by) returning id into v_batch_id;
  update public.tiss_guides set status = 'batched', batch_id = v_batch_id where id = any(p_guide_ids);
  return v_batch_id;
end; $$;
revoke all on function public.finalize_tiss_batch(uuid, uuid, bigint, text, text, text, text, bigint, uuid, uuid[], jsonb) from public, anon;
grant execute on function public.finalize_tiss_batch(uuid, uuid, bigint, text, text, text, text, bigint, uuid, uuid[], jsonb) to authenticated, service_role;

-- END BILLING AUTHENTICATED OPERATIONS

-- ============================================================
-- CONVÊNIOS E PARTICULAR POR UNIDADE (ver migration_convenios_por_unidade.sql)
-- ============================================================
alter table public.workspaces add column accepts_private boolean not null default true;

create table public.health_insurer_workspaces (
  insurer_id   uuid not null references public.health_insurers(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  account_id   uuid not null references public.accounts(id) on delete cascade, -- desnormalizado p/ RLS
  created_at   timestamptz not null default now(),
  primary key (insurer_id, workspace_id)
);
create index idx_health_insurer_workspaces_workspace on public.health_insurer_workspaces (workspace_id);

create or replace function public.enforce_insurer_workspace_account()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  select account_id into new.account_id from public.health_insurers where id = new.insurer_id;
  if not exists (
    select 1 from public.workspaces where id = new.workspace_id and account_id = new.account_id
  ) then
    raise exception 'Unidade e convênio de accounts diferentes' using errcode = '42501';
  end if;
  return new;
end $$;

create trigger trg_health_insurer_workspaces_account
  before insert or update on public.health_insurer_workspaces
  for each row execute procedure public.enforce_insurer_workspace_account();

alter table public.health_insurer_workspaces enable row level security;
create policy "health_insurer_workspaces: members read" on public.health_insurer_workspaces
  for select using (account_id = any(public.my_account_ids()));
create policy "health_insurer_workspaces: admin write" on public.health_insurer_workspaces
  for all using (public.is_account_admin(account_id)) with check (public.is_account_admin(account_id));
grant all on public.health_insurer_workspaces to authenticated, service_role;

-- ============================================================
-- Clara: convênio antes da unidade, foto da carteirinha e aviso por e-mail
-- (mesmo conteúdo de migration_clara_carteirinha_email.sql)
-- ============================================================
-- ============================================================
alter table public.bot_config
  add column if not exists ask_insurance_first boolean not null default false;

-- owner/admin dão UPDATE em bot_config (tela da Clara); esta coluna é só da MedScale.
create or replace function public.protect_bot_config_medscale_columns()
returns trigger language plpgsql as $$
begin
  if new.ask_insurance_first is distinct from old.ask_insurance_first
  and coalesce(auth.role(), '') in ('authenticated', 'anon')
  and not public.is_medscale_admin() then
    raise exception 'Somente a equipe MedScale pode alterar a configuração da Clara.'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists bot_config_protect_medscale_columns on public.bot_config;
create trigger bot_config_protect_medscale_columns
  before update on public.bot_config
  for each row execute function public.protect_bot_config_medscale_columns();

-- ============================================================
-- 2. Foto da carteirinha
-- ============================================================
alter table public.workspaces drop constraint if exists workspaces_intake_fields_check;
alter table public.workspaces add constraint workspaces_intake_fields_check
  check (intake_fields <@ array['full_name','birth_date','insurance','insurance_card_photo','cpf','email','reason','preference']::text[]);

alter table public.bot_presets drop constraint if exists bot_presets_intake_fields_check;
alter table public.bot_presets add constraint bot_presets_intake_fields_check
  check (intake_fields <@ array['full_name','birth_date','insurance','insurance_card_photo','cpf','email','reason','preference']::text[]);

-- Modelo "Médico em clínicas terceiras" passa a pedir a foto.
update public.bot_presets
   set intake_fields = array_append(intake_fields, 'insurance_card_photo')
 where name = 'Médico em clínicas terceiras'
   and not ('insurance_card_photo' = any(intake_fields));

create table if not exists public.conversation_attachments (
  id                uuid primary key default gen_random_uuid(),
  account_id        uuid not null references public.accounts(id) on delete cascade,
  workspace_id      uuid references public.workspaces(id) on delete set null,
  conversation_id   uuid not null references public.conversations(id) on delete cascade,
  kind              text not null check (kind in ('insurance_card')),
  storage_path      text not null,
  mime_type         text not null,
  size_bytes        int  not null,
  whatsapp_media_id text,
  created_at        timestamptz not null default now(),
  deleted_at        timestamptz
);

create index if not exists idx_conv_attachments_conversation
  on public.conversation_attachments (conversation_id);
create index if not exists idx_conv_attachments_retention
  on public.conversation_attachments (created_at) where deleted_at is null;

alter table public.conversation_attachments enable row level security;

-- Mesma visibilidade de conversations. INSERT/UPDATE só pelo service role
-- (webhook e cron): não há policy de escrita para usuários.
drop policy if exists "conversation_attachments: workspace members read" on public.conversation_attachments;
create policy "conversation_attachments: workspace members read" on public.conversation_attachments
  for select using (
    exists (
      select 1 from public.conversations c
       where c.id = conversation_id
         and (
           c.workspace_id = any((select public.my_workspace_ids())::uuid[])
           or (c.workspace_id is null and c.account_id = any((select public.my_account_ids())::uuid[]))
         )
    )
  );

grant select on public.conversation_attachments to authenticated;
grant all on public.conversation_attachments to service_role;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('insurance-cards', 'insurance-cards', false, 10485760,
        array['image/jpeg','image/png','application/pdf'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- ============================================================
-- 3. Aviso da solicitação por e-mail
-- ============================================================
alter table public.workspaces
  add column if not exists notification_emails text[] not null default '{}';

alter table public.workspaces drop constraint if exists workspaces_notification_emails_check;
alter table public.workspaces add constraint workspaces_notification_emails_check
  check (cardinality(notification_emails) <= 5);

alter table public.handoff_logs add column if not exists email_sent_at timestamptz;

-- notification_emails entra no trigger que protege as colunas da Clara.
create or replace function public.protect_workspace_bot_settings()
returns trigger language plpgsql as $$
begin
  if (
       new.scheduling_mode is distinct from old.scheduling_mode
    or new.intake_fields is distinct from old.intake_fields
    or new.bot_instructions is distinct from old.bot_instructions
    or new.bot_preset_id is distinct from old.bot_preset_id
    or new.notification_emails is distinct from old.notification_emails
    or new.bot_settings_updated_by is distinct from old.bot_settings_updated_by
    or new.bot_settings_updated_at is distinct from old.bot_settings_updated_at
  )
  and coalesce(auth.role(), '') in ('authenticated', 'anon')
  and not public.is_medscale_admin() then
    raise exception 'Somente a equipe MedScale pode alterar a configuração da Clara.'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

-- ============================================================
-- AGENDA ABERTA ATÉ (ver migration_agenda_aberta_ate.sql)
-- ============================================================
-- Último dia em que a Clara oferece ou marca horário na unidade. Nulo = sem limite.
alter table public.workspaces add column if not exists booking_open_until date;

-- ============================================================
-- CONVERSAS COMERCIAIS (/admin/conversas) — ver migration_sales_conversas.sql
-- ============================================================
-- Conversas comerciais da MedScale (número interno de leads) lidas e
-- respondidas pelos sócios em /admin/conversas. Totalmente separado da Clara:
-- nenhuma tabela de account/workspace é tocada. Acesso só para
-- is_medscale_admin(); o webhook grava com service role. Idempotente.

create table if not exists public.sales_whatsapp_connection (
  singleton            boolean primary key default true check (singleton),
  waba_id              text not null,
  phone_number_id      text not null unique,
  display_phone_number text,
  verified_name        text,
  meta_token           text not null,
  whatsapp_pin         text,
  templates_seeded_at  timestamptz,
  connected_at         timestamptz not null default now(),
  connected_by         uuid references auth.users(id) on delete set null
);

create table if not exists public.sales_leads (
  id                   uuid primary key default gen_random_uuid(),
  phone                text not null unique,
  profile_name         text,
  display_name         text,
  stage                text not null default 'novo'
                       check (stage in ('novo','em_conversa','demo_marcada','fechou','perdido')),
  notes                text,
  last_message_at      timestamptz,
  last_inbound_at      timestamptz,
  last_message_preview text,
  unread_count         int not null default 0,
  created_at           timestamptz not null default now()
);
create index if not exists idx_sales_leads_last_message on public.sales_leads(last_message_at desc nulls last);

create table if not exists public.sales_messages (
  id                 uuid primary key default gen_random_uuid(),
  lead_id            uuid not null references public.sales_leads(id) on delete cascade,
  direction          text not null check (direction in ('in','out')),
  type               text not null check (type in ('text','image','audio','video','document','template','outro')),
  body               text,
  media_path         text,
  media_mime         text,
  media_filename     text,
  template_name      text,
  template_language  text,
  template_variables jsonb,
  whatsapp_id        text unique,
  status             text not null default 'enviando'
                     check (status in ('recebida','enviando','enviada','entregue','lida','falhou')),
  error              text,
  sent_by            uuid references auth.users(id) on delete set null,
  created_at         timestamptz not null default now()
);
create index if not exists idx_sales_messages_lead on public.sales_messages(lead_id, created_at);

create table if not exists public.sales_push_subscriptions (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references auth.users(id) on delete cascade,
  endpoint   text not null unique,
  p256dh     text not null,
  auth       text not null,
  user_agent text,
  created_at timestamptz not null default now()
);

-- Mensagem recebida: grava a mensagem e atualiza o lead numa transação.
-- Reenvio da Meta (mesmo whatsapp_id) não grava nada e devolve zero linhas.
-- O lead é procurado pelo telefone exato e, para celular brasileiro, também
-- pela forma com/sem o 9 (mesmo DDD e mesmos 8 dígitos finais): a Meta varia
-- entre as duas e a "Nova conversa" grava com o 9.
create or replace function public.sales_record_inbound(
  p_phone text,
  p_profile_name text,
  p_whatsapp_id text,
  p_type text,
  p_body text,
  p_media_mime text,
  p_media_filename text,
  p_preview text,
  p_at timestamptz
) returns table (message_id uuid, lead_id uuid)
language plpgsql as $$
  #variable_conflict use_column
declare
  v_lead uuid;
  v_msg uuid;
  v_variants text[] := array[p_phone];
begin
  if exists (select 1 from public.sales_messages where whatsapp_id = p_whatsapp_id) then
    return;
  end if;

  if p_phone ~ '^55[0-9]{2}9?[0-9]{8}$' then
    v_variants := array[
      substr(p_phone, 1, 4) || '9' || right(p_phone, 8),
      substr(p_phone, 1, 4) || right(p_phone, 8)
    ];
  end if;

  select l.id into v_lead
    from public.sales_leads l
   where l.phone = any(v_variants)
   order by (l.phone = p_phone) desc, l.created_at
   limit 1;

  if v_lead is not null then
    update public.sales_leads l
       set profile_name = coalesce(p_profile_name, l.profile_name)
     where l.id = v_lead;
  else
    insert into public.sales_leads (phone, profile_name)
    values (p_phone, p_profile_name)
    on conflict (phone) do update
      set profile_name = coalesce(excluded.profile_name, public.sales_leads.profile_name)
    returning id into v_lead;
  end if;

  insert into public.sales_messages (lead_id, direction, type, body, media_mime, media_filename, whatsapp_id, status, created_at)
  values (v_lead, 'in', p_type, p_body, p_media_mime, p_media_filename, p_whatsapp_id, 'recebida', p_at)
  on conflict (whatsapp_id) do nothing
  returning id into v_msg;

  if v_msg is null then
    return;
  end if;

  update public.sales_leads l
     set last_inbound_at      = greatest(coalesce(l.last_inbound_at, p_at), p_at),
         last_message_at      = greatest(coalesce(l.last_message_at, p_at), p_at),
         last_message_preview = p_preview,
         unread_count         = l.unread_count + 1,
         stage = case
           when l.stage = 'novo' and exists (
             select 1 from public.sales_messages m where m.lead_id = l.id and m.direction = 'out'
           ) then 'em_conversa'
           else l.stage
         end
   where l.id = v_lead;

  message_id := v_msg;
  lead_id := v_lead;
  return next;
end;
$$;

-- Status vindo da Meta. Nunca regride (lida não volta para entregue) e
-- falhou só vale antes de entregue.
create or replace function public.sales_apply_status(p_whatsapp_id text, p_status text, p_error text)
returns void language plpgsql as $$
begin
  update public.sales_messages m
     set status = p_status,
         error  = case when p_status = 'falhou' then p_error else m.error end
   where m.whatsapp_id = p_whatsapp_id
     and m.direction = 'out'
     and (
       (p_status = 'falhou' and m.status in ('enviando','enviada'))
       or (p_status <> 'falhou' and m.status <> 'falhou' and
           array_position(array['enviando','enviada','entregue','lida'], p_status)
           > array_position(array['enviando','enviada','entregue','lida'], m.status))
     );
end;
$$;

revoke all on function public.sales_record_inbound(text,text,text,text,text,text,text,text,timestamptz) from public, anon, authenticated;
grant execute on function public.sales_record_inbound(text,text,text,text,text,text,text,text,timestamptz) to service_role;
revoke all on function public.sales_apply_status(text,text,text) from public, anon, authenticated;
grant execute on function public.sales_apply_status(text,text,text) to service_role;

alter table public.sales_whatsapp_connection enable row level security;
alter table public.sales_leads               enable row level security;
alter table public.sales_messages            enable row level security;
alter table public.sales_push_subscriptions  enable row level security;

drop policy if exists "sales_whatsapp_connection: admin" on public.sales_whatsapp_connection;
-- O token fica cifrado, mas mesmo assim a tela só lê colunas públicas pela
-- página do servidor; a policy libera para admin como as demais.
create policy "sales_whatsapp_connection: admin" on public.sales_whatsapp_connection
  for all using (public.is_medscale_admin()) with check (public.is_medscale_admin());

drop policy if exists "sales_leads: admin" on public.sales_leads;
create policy "sales_leads: admin" on public.sales_leads
  for all using (public.is_medscale_admin()) with check (public.is_medscale_admin());

drop policy if exists "sales_messages: admin" on public.sales_messages;
create policy "sales_messages: admin" on public.sales_messages
  for all using (public.is_medscale_admin()) with check (public.is_medscale_admin());

drop policy if exists "sales_push_subscriptions: own admin" on public.sales_push_subscriptions;
create policy "sales_push_subscriptions: own admin" on public.sales_push_subscriptions
  for all using (public.is_medscale_admin() and user_id = auth.uid())
  with check (public.is_medscale_admin() and user_id = auth.uid());

grant select, insert, update, delete on public.sales_whatsapp_connection, public.sales_leads,
  public.sales_messages, public.sales_push_subscriptions to authenticated;
grant all on public.sales_whatsapp_connection, public.sales_leads,
  public.sales_messages, public.sales_push_subscriptions to service_role;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('sales-media', 'sales-media', false, 104857600, array[
  'image/jpeg','image/png','image/webp',
  'audio/aac','audio/mp4','audio/mpeg','audio/amr','audio/ogg',
  'video/mp4','video/3gpp',
  'application/pdf','text/plain','application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation'
])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "sales-media: admin read" on storage.objects;
create policy "sales-media: admin read" on storage.objects
  for select using (bucket_id = 'sales-media' and public.is_medscale_admin());
drop policy if exists "sales-media: admin insert" on storage.objects;
create policy "sales-media: admin insert" on storage.objects
  for insert with check (bucket_id = 'sales-media' and public.is_medscale_admin());

do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'sales_leads') then
    alter publication supabase_realtime add table public.sales_leads;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'sales_messages') then
    alter publication supabase_realtime add table public.sales_messages;
  end if;
end $$;

-- ProDoctor (mesmo DDL de migration_prodoctor.sql)
-- Integração com o ProDoctor: conexão por unidade, mapa de convênios e de pacientes.
-- Idempotente. Ver docs/superpowers/specs/2026-12-08-integracao-prodoctor-design.md
-- Sem policies de propósito: só o service role lê/escreve (as rotas filtram colunas;
-- api_key_enc e api_password_enc nunca podem chegar ao navegador).

create table if not exists public.prodoctor_connections (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  account_id uuid not null references public.accounts(id) on delete cascade,
  enabled boolean not null default false,
  api_key_enc text not null,
  api_password_enc text not null,
  api_key_last4 text,
  local_codigo int,
  local_nome text,
  usuario_codigo int,
  usuario_nome text,
  particular_convenio_codigo int,
  particular_convenio_nome text,
  slots_cache jsonb,
  slots_cached_at timestamptz,
  last_error text,
  last_error_at timestamptz,
  last_ok_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid,
  constraint prodoctor_connections_enabled_ready
    check (enabled = false or (local_codigo is not null and usuario_codigo is not null))
);

create or replace function public.prodoctor_connections_before_write()
returns trigger language plpgsql as $$
begin
  new.account_id := (select account_id from public.workspaces where id = new.workspace_id);
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists trg_prodoctor_connections_before_write on public.prodoctor_connections;
create trigger trg_prodoctor_connections_before_write
  before insert or update on public.prodoctor_connections
  for each row execute function public.prodoctor_connections_before_write();

create table if not exists public.prodoctor_insurer_map (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  insurer_id uuid not null references public.health_insurers(id) on delete cascade,
  convenio_codigo int not null,
  convenio_nome text,
  primary key (workspace_id, insurer_id)
);

create table if not exists public.prodoctor_patients (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  patient_id uuid not null references public.patients(id) on delete cascade,
  paciente_codigo int not null,
  created_at timestamptz not null default now(),
  primary key (workspace_id, patient_id)
);

-- Nome (normalizado) e nascimento de quem gerou o vínculo: um mesmo telefone
-- pode marcar para mãe e filho, então o vínculo só vale para a mesma pessoa.
alter table public.prodoctor_patients add column if not exists nome_normalizado text;
alter table public.prodoctor_patients add column if not exists data_nascimento date;

alter table public.appointments add column if not exists prodoctor_local_codigo int;
alter table public.appointments add column if not exists prodoctor_usuario_codigo int;
alter table public.appointments add column if not exists prodoctor_paciente_codigo int;

alter table public.prodoctor_connections enable row level security;
alter table public.prodoctor_insurer_map enable row level security;
alter table public.prodoctor_patients enable row level security;

revoke all on public.prodoctor_connections from anon, authenticated;
revoke all on public.prodoctor_insurer_map from anon, authenticated;
revoke all on public.prodoctor_patients from anon, authenticated;

-- ProDoctor: agenda importada (mesmo DDL de migration_prodoctor_agenda.sql)
-- Idempotente. Depende de migration_prodoctor.sql.
--
-- As importadas NUNCA vão para appointments nem para patients: lembrete,
-- no-show, receita, dashboard, TISS, Meta e Clara leem appointments, e uma
-- importada ali mandaria mensagem a quem nunca falou com a clínica pela MedScale.
-- LGPD: guarda só nome, código e horário do paciente.

alter table public.prodoctor_connections
  add column if not exists agenda_sync_enabled boolean not null default false,
  add column if not exists agenda_sync_started_at timestamptz,
  add column if not exists agenda_synced_at timestamptz;

create table if not exists public.prodoctor_agenda_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  account_id uuid not null references public.accounts(id) on delete cascade,
  local_codigo int not null,
  usuario_codigo int not null,
  starts_at timestamptz not null,
  paciente_codigo int,
  paciente_nome text not null,
  -- código do paciente ou, sem cadastro, o nome normalizado
  paciente_chave text not null,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  unique (workspace_id, local_codigo, usuario_codigo, starts_at, paciente_chave)
);

create index if not exists idx_prodoctor_agenda_events_unit
  on public.prodoctor_agenda_events (workspace_id, starts_at);

-- account_id sempre o da unidade (o corpo do insert não decide).
create or replace function public.prodoctor_agenda_events_before_write()
returns trigger language plpgsql as $$
begin
  new.account_id := (select account_id from public.workspaces where id = new.workspace_id);
  return new;
end $$;

drop trigger if exists trg_prodoctor_agenda_events_before_write on public.prodoctor_agenda_events;
create trigger trg_prodoctor_agenda_events_before_write
  before insert or update on public.prodoctor_agenda_events
  for each row execute function public.prodoctor_agenda_events_before_write();

-- Desligar a sincronização ou a conexão, trocar o local ou o médico, ou apagar
-- a conexão: as importadas da unidade somem (as consultas da MedScale ficam).
create or replace function public.prodoctor_connections_clear_agenda()
returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    delete from public.prodoctor_agenda_events where workspace_id = old.workspace_id;
    return old;
  end if;
  if not new.enabled
     or not new.agenda_sync_enabled
     or new.local_codigo is distinct from old.local_codigo
     or new.usuario_codigo is distinct from old.usuario_codigo then
    delete from public.prodoctor_agenda_events where workspace_id = new.workspace_id;
  end if;
  return new;
end $$;

drop trigger if exists trg_prodoctor_connections_clear_agenda on public.prodoctor_connections;
create trigger trg_prodoctor_connections_clear_agenda
  after update or delete on public.prodoctor_connections
  for each row execute function public.prodoctor_connections_clear_agenda();

-- Leitura só nas unidades que a pessoa enxerga; escrita só pelo service role.
alter table public.prodoctor_agenda_events enable row level security;

drop policy if exists "prodoctor_agenda_events: leitura da unidade" on public.prodoctor_agenda_events;
create policy "prodoctor_agenda_events: leitura da unidade"
  on public.prodoctor_agenda_events for select
  using (workspace_id = any(public.my_workspace_ids()));

revoke all on public.prodoctor_agenda_events from anon, authenticated;
grant select on public.prodoctor_agenda_events to authenticated;

-- Teleconsulta pelo ProDoctor (migration_prodoctor_teleconsulta.sql).
alter table public.prodoctor_connections
  add column if not exists teleconsulta_enabled boolean not null default false;

-- null: consulta sem modalidade informada (as antigas e as das outras unidades).
alter table public.appointments
  add column if not exists modality text check (modality in ('presencial', 'teleconsulta'));

-- Lembrete de retorno (mesmo DDL de migration_lembrete_retorno.sql).
create table if not exists public.return_reminders (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  account_id uuid not null references public.accounts(id) on delete cascade,
  patient_name text not null,
  patient_phone text not null,
  -- 55 + DDD + 8 dígitos finais (lib/phone.ts): a Meta às vezes omite o nono dígito.
  phone_key text not null,
  -- phone_key + nome normalizado: mãe e filho no mesmo telefone são pacientes diferentes.
  patient_key text not null,
  prodoctor_paciente_codigo int,
  due_date date not null,
  -- Primeiro dia em que o aviso pode sair.
  send_from date not null,
  -- O paciente aceitou ser lembrado pelo WhatsApp. Sem isso nada é enviado.
  consent boolean not null default false,
  consent_at timestamptz,
  status text not null default 'pending' check (status in ('pending', 'closed', 'cancelled', 'opted_out')),
  -- Por que a última rodada do cron não enviou (ver lib/returns/config.ts).
  hold_reason text,
  last_checked_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint return_reminders_consent_date check (consent = false or consent_at is not null)
);

-- Um retorno em aberto por paciente em cada unidade.
create unique index if not exists uq_return_reminders_pending
  on public.return_reminders (workspace_id, patient_key) where status = 'pending';
create index if not exists idx_return_reminders_due
  on public.return_reminders (send_from, due_date) where status = 'pending' and consent;
create index if not exists idx_return_reminders_phone
  on public.return_reminders (account_id, phone_key);

-- Uma linha por tentativa, gravada ANTES do envio. A chave única é o que impede
-- o mesmo aviso de sair duas vezes.
create table if not exists public.return_reminder_sends (
  id uuid primary key default gen_random_uuid(),
  reminder_id uuid not null references public.return_reminders(id) on delete cascade,
  account_id uuid not null references public.accounts(id) on delete cascade,
  patient_key text not null,
  attempt smallint not null check (attempt in (1, 2)),
  -- reserved: reservado, sem resultado (ou resultado incerto) — nunca reenviado.
  -- failed: a Meta recusou, então com certeza não saiu — pode tentar de novo.
  -- undelivered: aceito, mas a Meta avisou depois que não entregou.
  status text not null default 'reserved' check (status in ('reserved', 'sent', 'failed', 'undelivered')),
  error_code int,
  whatsapp_id text,
  reserved_at timestamptz not null default now(),
  sent_at timestamptz,
  unique (reminder_id, attempt)
);
create index if not exists idx_return_reminder_sends_patient
  on public.return_reminder_sends (account_id, patient_key, reserved_at);
create index if not exists idx_return_reminder_sends_whatsapp
  on public.return_reminder_sends (whatsapp_id) where whatsapp_id is not null;

-- Quem pediu para não receber lembretes de retorno. Vale para a account toda e
-- não afeta o lembrete de consulta já marcada.
create table if not exists public.return_reminder_opt_outs (
  account_id uuid not null references public.accounts(id) on delete cascade,
  phone_key text not null,
  source text not null check (source in ('button', 'clara', 'team')),
  created_at timestamptz not null default now(),
  primary key (account_id, phone_key)
);

-- account_id sempre o da unidade (o corpo do insert não decide).
create or replace function public.return_reminders_before_write()
returns trigger language plpgsql as $$
begin
  new.account_id := (select account_id from public.workspaces where id = new.workspace_id);
  return new;
end $$;

drop trigger if exists trg_return_reminders_before_write on public.return_reminders;
create trigger trg_return_reminders_before_write
  before insert or update on public.return_reminders
  for each row execute function public.return_reminders_before_write();

-- Reserva uma tentativa. Devolve o id do envio, ou null se ele não pode sair.
-- Duas rodadas ao mesmo tempo: só uma recebe o id.
create or replace function public.claim_return_reminder_send(p_reminder_id uuid, p_attempt int)
returns uuid language plpgsql set search_path = '' as $$
declare
  r public.return_reminders;
  v_id uuid;
begin
  if p_attempt is null or p_attempt not in (1, 2) then return null; end if;

  select * into r from public.return_reminders where id = p_reminder_id for update;
  if not found or r.status <> 'pending' or not r.consent then return null; end if;

  -- O mesmo paciente registrado em duas unidades: uma reserva por vez.
  perform pg_advisory_xact_lock(hashtext(r.account_id::text || r.patient_key));

  if exists (select 1 from public.return_reminder_opt_outs o
             where o.account_id = r.account_id and o.phone_key = r.phone_key) then
    return null;
  end if;

  if p_attempt = 2 and not exists (
    select 1 from public.return_reminder_sends s
    where s.reminder_id = r.id and s.attempt = 1 and s.status in ('sent', 'undelivered')
  ) then
    return null;
  end if;

  -- No mínimo 7 dias entre dois avisos ao mesmo paciente, mesmo que o retorno
  -- tenha sido trocado ou registrado em outra unidade.
  if exists (select 1 from public.return_reminder_sends s
             where s.account_id = r.account_id and s.patient_key = r.patient_key
               and s.status <> 'failed' and s.reserved_at > now() - interval '7 days') then
    return null;
  end if;

  insert into public.return_reminder_sends as s (reminder_id, account_id, patient_key, attempt)
  values (r.id, r.account_id, r.patient_key, p_attempt)
  on conflict (reminder_id, attempt) do update
    set status = 'reserved', reserved_at = now(), error_code = null
    where s.status = 'failed' and s.reserved_at < now() - interval '20 hours'
  returning s.id into v_id;
  return v_id;
end $$;

revoke execute on function public.claim_return_reminder_send(uuid, int) from public, anon, authenticated;
grant execute on function public.claim_return_reminder_send(uuid, int) to service_role;

-- Leitura só nas unidades que a pessoa enxerga; escrita só pelo service role.
alter table public.return_reminders enable row level security;
alter table public.return_reminder_sends enable row level security;
alter table public.return_reminder_opt_outs enable row level security;

drop policy if exists "return_reminders: leitura da unidade" on public.return_reminders;
create policy "return_reminders: leitura da unidade"
  on public.return_reminders for select
  using (workspace_id = any(public.my_workspace_ids()));

drop policy if exists "return_reminder_sends: leitura da unidade" on public.return_reminder_sends;
create policy "return_reminder_sends: leitura da unidade"
  on public.return_reminder_sends for select
  using (exists (select 1 from public.return_reminders r
                 where r.id = reminder_id and r.workspace_id = any(public.my_workspace_ids())));

revoke all on public.return_reminders from anon, authenticated;
revoke all on public.return_reminder_sends from anon, authenticated;
revoke all on public.return_reminder_opt_outs from anon, authenticated;
grant select on public.return_reminders to authenticated;
grant select on public.return_reminder_sends to authenticated;
