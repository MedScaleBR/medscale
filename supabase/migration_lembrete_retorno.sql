-- Lembrete de retorno: o médico registra "retorno em 3 meses" e, perto da data,
-- a Clara manda um template oferecendo marcar (app/api/cron/return-reminders).
-- Idempotente. Aplicar ANTES do deploy.
--
-- O registro não depende de patients nem de appointments: paciente que só existe
-- no ProDoctor entra pelo código de lá.
-- LGPD: sem motivo, diagnóstico ou observação. Só nome, telefone, data e aceite.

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
