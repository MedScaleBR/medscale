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
