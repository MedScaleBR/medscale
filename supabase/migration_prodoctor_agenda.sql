-- Agenda do ProDoctor na /agenda: consultas marcadas lá, importadas só para leitura.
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
