-- Templates do WhatsApp por WABA — estado do provisionamento automático.
-- O texto de cada template vive em lib/whatsapp/templates/registry.ts; esta
-- tabela guarda só o que a Meta diz sobre ele em cada WABA.
--
-- Rodar avulso no SQL Editor do Supabase (schema.sql é script de reset).
-- Idempotente: pode ser reexecutado.
--
-- Ordem de rollout: esta migration → deploy → `npm run whatsapp:templates`
-- (backfill). Sem linha na tabela, os envios de template daquela account são
-- pulados (ver isTemplateApproved).

-- ============================================================
-- 1. Tabela
-- ============================================================
-- Chave é a WABA, não a account: números 'medscale' compartilham a WABA da
-- MedScale e o template é criado uma vez só.
create table if not exists public.whatsapp_templates (
  id                uuid primary key default gen_random_uuid(),
  waba_id           text not null,
  name              text not null,
  language          text not null default 'pt_BR',
  status            text not null default 'missing' check (status in (
                      'missing','pending','approved','rejected','paused',
                      'disabled','divergent','no_permission','error')),
  category          text,
  meta_template_id  text,
  rejected_reason   text,
  last_error        text,
  last_synced_at    timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  unique (waba_id, name, language)
);

create index if not exists idx_whatsapp_templates_status on public.whatsapp_templates (status);

drop trigger if exists trg_whatsapp_templates_updated_at on public.whatsapp_templates;
create trigger trg_whatsapp_templates_updated_at
  before update on public.whatsapp_templates
  for each row execute procedure public.handle_updated_at();

-- ============================================================
-- 2. RLS
-- ============================================================
-- Leitura: owner/admin das accounts cuja conexão usa essa WABA, e admins
-- MedScale. Member não vê. Sem policy de escrita: só o service role (webhook,
-- crons, backfill e rotas já autorizadas) grava.
alter table public.whatsapp_templates enable row level security;

drop policy if exists "whatsapp_templates: account admins read" on public.whatsapp_templates;
create policy "whatsapp_templates: account admins read" on public.whatsapp_templates
  for select using (
    public.is_medscale_admin()
    or waba_id in (
      select b.waba_id from public.bot_config b
      where b.waba_id is not null
        and b.account_id = any(public.my_account_ids())
        and public.is_account_admin(b.account_id)
    )
  );

-- ============================================================
-- 3. Vínculo account → WABA para o /admin
-- ============================================================
-- O admin MedScale não lê bot_config (tem o token da Meta). Esta função
-- devolve só account_id e waba_id, e nada para quem não é admin MedScale.
create or replace function public.admin_account_wabas()
returns table (account_id uuid, waba_id text)
language sql security definer stable set search_path = public as $$
  select b.account_id, b.waba_id
  from public.bot_config b
  where b.waba_id is not null
    and public.is_medscale_admin()
$$;

revoke execute on function public.admin_account_wabas() from public, anon;
grant execute on function public.admin_account_wabas() to authenticated, service_role;

-- ============================================================
-- 4. Alerta de template vira tarefa no /admin
-- ============================================================
-- source_type novo: 'template_alert' (source_ref = waba:nome:idioma:status:dia).
do $$
declare c record;
begin
  for c in
    select conname from pg_constraint
    where conrelid = 'public.account_tasks'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%source_type%'
  loop
    execute format('alter table public.account_tasks drop constraint %I', c.conname);
  end loop;
end $$;

alter table public.account_tasks
  add constraint account_tasks_source_type_check
  check (source_type in ('cost_alert','feedback','template_alert'));
