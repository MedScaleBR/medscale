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
