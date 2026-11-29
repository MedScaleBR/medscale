# Conversas comerciais no /admin — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Os 3 sócios leem e respondem, em `/admin/conversas`, o número de WhatsApp comercial interno (leads), com funil, anotações, mídia, templates e push no iPhone, sem que a Clara toque esse número.

**Architecture:** Módulo isolado `lib/sales/*` com tabelas próprias (`sales_*`, RLS só `is_medscale_admin()`). O webhook único da Meta desvia o `phone_number_id` do número comercial para `handleSalesWebhook` antes de qualquer código da Clara. Envio pelo painel passa por um núcleo único (`sendFromPanel`) usado pelas rotas de mensagem, retry e nova conversa. A tela lê e edita dados direto pelo client do Supabase (RLS de admin) e usa rotas só onde há Meta ou service role.

**Tech Stack:** Next.js 16.3.1 (App Router), TypeScript, Supabase (Postgres, Storage, Realtime), Meta WhatsApp Cloud API (Graph), web-push, Vitest, Tailwind, lucide-react.

**Spec:** `docs/superpowers/specs/2026-11-28-admin-conversas-comercial-design.md`

## Global Constraints

- Sem coexistência: o número comercial é registrado só na Cloud API (com PIN).
- Nenhum código da Clara (`lib/llm/agent`, `lib/bot/*`, `bot_config`, `webhook_logs`) roda para o número comercial.
- RLS de todas as tabelas `sales_*` e do bucket `sales-media`: só `public.is_medscale_admin()`.
- Push comercial só para usuários em `medscale_admins`; nunca consulta `memberships`.
- Janela de 24h checada no servidor; fora dela só template.
- Limites de mídia: imagem 5 MB (jpeg/png); áudio 16 MB (aac, mp4, mpeg, amr, ogg); vídeo 16 MB (mp4, 3gpp); documento 100 MB.
- Etapas: `novo | em_conversa | demo_marcada | fechou | perdido`.
- Textos da interface em português do Brasil, comentários de código em português (padrão do repo).
- Commits na branch `feat/admin-conversas`, mensagem terminando com `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Não abrir PR (o usuário abre).
- Antes do primeiro teste: `npm ci` (o checkout está sem `node_modules`).

## Ajustes ao spec decididos no plano

Registrar no spec na Task 1:

1. **Push**: `push_subscriptions` exige `workspace_id` e a rota `/api/push/subscribe` exige sessão de workspace; admin da MedScale não necessariamente tem workspace. Por isso a tabela própria `sales_push_subscriptions` (`user_id`, `endpoint` único) e a rota `/api/admin/sales/push`. Isso também isola de vez o push comercial do push das clínicas.
2. **Upload de mídia**: funções da Vercel aceitam no máximo ~4,5 MB de corpo. O navegador sobe o arquivo direto no bucket por URL assinada de upload e a rota de envio recebe só o caminho.
3. **Contador do menu**: conta leads com `unread_count > 0` ("conversas não lidas"), porque `getNavCounts` só faz `count` com `head: true`.
4. **Retry de template**: `sales_messages` ganha `template_language` e `template_variables jsonb`.
5. **Gravação atômica**: entrada de mensagem e status passam por funções SQL (`sales_record_inbound`, `sales_apply_status`) para não haver corrida no `unread_count` nem regressão de status.

## File Structure

**Criar**
- `supabase/migration_sales_conversas.sql`: tabelas, funções SQL, RLS, bucket, realtime.
- `lib/sales/rules.ts`: regras puras (janela, status, mídia, prévia, busca, telefone).
- `lib/sales/templates.ts`: templates iniciais, suporte e renderização de templates.
- `lib/sales/meta.ts`: chamadas à Meta do módulo (envio, upload de mídia, lista de templates).
- `lib/sales/connection.ts`: leitura da conexão com cache do `phone_number_id`.
- `lib/sales/push.ts`: `sendSalesPush`.
- `lib/sales/webhook.ts`: `handleSalesWebhook`.
- `lib/sales/outbound.ts`: `sendFromPanel` e `retrySend`.
- `app/api/admin/sales/whatsapp/connect/route.ts`: POST conectar, DELETE desconectar.
- `app/api/admin/sales/whatsapp/templates/route.ts`: POST recriar templates iniciais.
- `app/api/admin/sales/templates/route.ts`: GET templates aprovados.
- `app/api/admin/sales/uploads/route.ts`: POST URL assinada de upload.
- `app/api/admin/sales/messages/route.ts`: POST enviar.
- `app/api/admin/sales/messages/[id]/retry/route.ts`: POST tentar de novo.
- `app/api/admin/sales/conversations/route.ts`: POST nova conversa.
- `app/api/admin/sales/media/[id]/route.ts`: GET redireciona para URL assinada.
- `app/api/admin/sales/push/route.ts`: POST/DELETE inscrição de push.
- `app/(admin)/admin/conversas/page.tsx`
- `components/admin/conversas/` (`SalesInbox.tsx`, `LeadList.tsx`, `LeadConversation.tsx`, `MessageBubble.tsx`, `Composer.tsx`, `TemplatePicker.tsx`, `LeadPanel.tsx`, `NewConversationDialog.tsx`, `ConnectCard.tsx`, `PushSetup.tsx`, `use-audio-recorder.ts`, `types.ts`)
- `public/admin.webmanifest`, `scripts/admin-icons.mjs`, `public/admin-icon-192.png`, `public/admin-icon-512.png`
- Testes em `tests/sales/`.

**Modificar**
- `supabase/schema.sql`, `types/database.ts`
- `app/api/whatsapp/webhook/route.ts`: desvio do número comercial.
- `app/api/whatsapp/embedded-signup/route.ts`: recusa o número comercial.
- `lib/meta/whatsapp-templates.ts`: `ensureWhatsAppTemplates` aceita a lista de templates.
- `components/configuracoes/WhatsAppConnectButton.tsx`: endpoint, destino e coexistência configuráveis.
- `lib/push/client.ts`: caminho da rota de inscrição configurável.
- `lib/admin/nav-counts.ts`, `components/admin/AdminNav.tsx`, `app/(admin)/admin/layout.tsx`

---

### Task 1: Migration, schema e tipos

**Files:**
- Create: `supabase/migration_sales_conversas.sql`
- Modify: `supabase/schema.sql` (anexar o mesmo conteúdo numa seção nova no fim)
- Modify: `types/database.ts`
- Modify: `docs/superpowers/specs/2026-11-28-admin-conversas-comercial-design.md` (seção "Ajustes do plano")

**Interfaces:**
- Produces: tabelas `sales_whatsapp_connection`, `sales_leads`, `sales_messages`, `sales_push_subscriptions`; funções `sales_record_inbound(...) returns table(message_id uuid, lead_id uuid)`, `sales_apply_status(p_whatsapp_id text, p_status text, p_error text) returns void`; bucket `sales-media`; tipos `SalesStage`, `SalesMessageDirection`, `SalesMessageType`, `SalesMessageStatus` em `types/database.ts`.

- [ ] **Step 1: Instalar dependências**

Run: `npm ci`
Expected: termina sem erro.

- [ ] **Step 2: Escrever a migration**

`supabase/migration_sales_conversas.sql`:

```sql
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
declare
  v_lead uuid;
  v_msg uuid;
begin
  if exists (select 1 from public.sales_messages where whatsapp_id = p_whatsapp_id) then
    return;
  end if;

  insert into public.sales_leads (phone, profile_name)
  values (p_phone, p_profile_name)
  on conflict (phone) do update
    set profile_name = coalesce(excluded.profile_name, public.sales_leads.profile_name)
  returning id into v_lead;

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
revoke all on function public.sales_apply_status(text,text,text) from public, anon, authenticated;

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
```

- [ ] **Step 3: Espelhar no `schema.sql`**

Anexar o conteúdo acima ao fim de `supabase/schema.sql` sob o cabeçalho:

```sql
-- ============================================================
-- CONVERSAS COMERCIAIS (/admin/conversas) — ver migration_sales_conversas.sql
-- ============================================================
```

Também adicionar `public.sales_whatsapp_connection, public.sales_leads, public.sales_messages, public.sales_push_subscriptions` à lista de `drop table` do topo (linha ~40, junto de `public.push_subscriptions`) e `drop function if exists public.sales_record_inbound cascade; drop function if exists public.sales_apply_status cascade;` junto dos outros `drop function` (linha ~77).

- [ ] **Step 4: Tipos**

Em `types/database.ts`, perto dos outros tipos do topo:

```ts
export type SalesStage = 'novo' | 'em_conversa' | 'demo_marcada' | 'fechou' | 'perdido'
export type SalesMessageDirection = 'in' | 'out'
export type SalesMessageType = 'text' | 'image' | 'audio' | 'video' | 'document' | 'template' | 'outro'
export type SalesMessageStatus = 'recebida' | 'enviando' | 'enviada' | 'entregue' | 'lida' | 'falhou'
```

Em `Database['public']['Tables']` (ordem alfabética, no padrão de `account_notes`):

```ts
      sales_whatsapp_connection: {
        Row: {
          singleton: boolean
          waba_id: string
          phone_number_id: string
          display_phone_number: string | null
          verified_name: string | null
          meta_token: string
          whatsapp_pin: string | null
          templates_seeded_at: string | null
          connected_at: string
          connected_by: string | null
        }
        Insert: Partial<Database['public']['Tables']['sales_whatsapp_connection']['Row']> & {
          waba_id: string
          phone_number_id: string
          meta_token: string
        }
        Update: Partial<Database['public']['Tables']['sales_whatsapp_connection']['Row']>
        Relationships: []
      }
      sales_leads: {
        Row: {
          id: string
          phone: string
          profile_name: string | null
          display_name: string | null
          stage: SalesStage
          notes: string | null
          last_message_at: string | null
          last_inbound_at: string | null
          last_message_preview: string | null
          unread_count: number
          created_at: string
        }
        Insert: Partial<Database['public']['Tables']['sales_leads']['Row']> & { phone: string }
        Update: Partial<Database['public']['Tables']['sales_leads']['Row']>
        Relationships: []
      }
      sales_messages: {
        Row: {
          id: string
          lead_id: string
          direction: SalesMessageDirection
          type: SalesMessageType
          body: string | null
          media_path: string | null
          media_mime: string | null
          media_filename: string | null
          template_name: string | null
          template_language: string | null
          template_variables: string[] | null
          whatsapp_id: string | null
          status: SalesMessageStatus
          error: string | null
          sent_by: string | null
          created_at: string
        }
        Insert: Partial<Database['public']['Tables']['sales_messages']['Row']> & {
          lead_id: string
          direction: SalesMessageDirection
          type: SalesMessageType
        }
        Update: Partial<Database['public']['Tables']['sales_messages']['Row']>
        Relationships: [
          {
            foreignKeyName: 'sales_messages_lead_id_fkey'
            columns: ['lead_id']
            referencedRelation: 'sales_leads'
            referencedColumns: ['id']
          },
        ]
      }
      sales_push_subscriptions: {
        Row: {
          id: string
          user_id: string
          endpoint: string
          p256dh: string
          auth: string
          user_agent: string | null
          created_at: string
        }
        Insert: Partial<Database['public']['Tables']['sales_push_subscriptions']['Row']> & {
          user_id: string
          endpoint: string
          p256dh: string
          auth: string
        }
        Update: Partial<Database['public']['Tables']['sales_push_subscriptions']['Row']>
        Relationships: []
      }
```

Em `Database['public']['Functions']`:

```ts
      sales_record_inbound: {
        Args: {
          p_phone: string
          p_profile_name: string | null
          p_whatsapp_id: string
          p_type: SalesMessageType
          p_body: string | null
          p_media_mime: string | null
          p_media_filename: string | null
          p_preview: string
          p_at: string
        }
        Returns: { message_id: string; lead_id: string }[]
      }
      sales_apply_status: {
        Args: { p_whatsapp_id: string; p_status: SalesMessageStatus; p_error: string | null }
        Returns: undefined
      }
```

- [ ] **Step 5: Checar tipos**

Run: `npx tsc --noEmit -p .`
Expected: nenhum erro novo (comparar com `git stash; npx tsc --noEmit -p .; git stash pop` se houver erros antigos).

- [ ] **Step 6: Registrar os ajustes no spec**

Adicionar ao fim do spec uma seção `## Ajustes do plano (2026-11-28)` com os 5 itens de "Ajustes ao spec decididos no plano" deste documento.

- [ ] **Step 7: Commit**

```bash
git add supabase/migration_sales_conversas.sql supabase/schema.sql types/database.ts docs/superpowers/specs/2026-11-28-admin-conversas-comercial-design.md
git commit -m "feat(admin): tabelas das conversas comerciais

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: Regras puras (`lib/sales/rules.ts`)

**Files:**
- Create: `lib/sales/rules.ts`
- Test: `tests/sales/rules.test.ts`

**Interfaces:**
- Produces:
  - `WINDOW_MS: number`
  - `isWindowOpen(lastInboundAt: string | null, now?: Date): boolean`
  - `windowRemainingMs(lastInboundAt: string | null, now?: Date): number`
  - `type OutboundMediaKind = 'image' | 'audio' | 'video' | 'document'`
  - `baseMime(mime: string | null | undefined): string | null`
  - `outboundMediaKind(mime: string): OutboundMediaKind | null`
  - `MEDIA_MAX_BYTES: Record<OutboundMediaKind, number>`
  - `validateOutboundMedia(mime: string, size: number): { ok: true; kind: OutboundMediaKind } | { ok: false; error: string }`
  - `normalizeInboundMime(mime: string | null | undefined): string | null`
  - `INBOUND_MAX_BYTES: number`
  - `extensionForMime(mime: string): string`
  - `messagePreview(type: SalesMessageType, body: string | null): string`
  - `normalizeLeadPhone(input: string): string | null`
  - `leadDisplayName(lead: { display_name: string | null; profile_name: string | null; phone: string }): string`
  - `matchesLeadSearch(lead: { display_name: string | null; profile_name: string | null; phone: string }, query: string): boolean`
  - `STAGE_LABELS: Record<SalesStage, string>`
  - `SALES_MEDIA_BUCKET = 'sales-media'` (aqui, e não no webhook, para a tela e o núcleo de envio importarem sem puxar código de servidor)

- [ ] **Step 1: Teste**

`tests/sales/rules.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import {
  isWindowOpen,
  windowRemainingMs,
  validateOutboundMedia,
  normalizeInboundMime,
  extensionForMime,
  messagePreview,
  normalizeLeadPhone,
  leadDisplayName,
  matchesLeadSearch,
} from '@/lib/sales/rules'

const now = new Date('2026-11-28T12:00:00Z')

describe('janela de 24h', () => {
  it('fechada sem mensagem do lead', () => {
    expect(isWindowOpen(null, now)).toBe(false)
  })
  it('aberta até 24h depois da última mensagem do lead', () => {
    expect(isWindowOpen('2026-11-27T12:00:01Z', now)).toBe(true)
    expect(isWindowOpen('2026-11-27T12:00:00Z', now)).toBe(false)
  })
  it('tempo restante nunca é negativo', () => {
    expect(windowRemainingMs('2026-11-28T11:00:00Z', now)).toBe(23 * 3600_000)
    expect(windowRemainingMs('2026-11-20T11:00:00Z', now)).toBe(0)
  })
})

describe('mídia', () => {
  it('aceita formatos da Meta dentro do limite', () => {
    expect(validateOutboundMedia('image/jpeg', 1000)).toEqual({ ok: true, kind: 'image' })
    expect(validateOutboundMedia('audio/mp4;codecs=mp4a.40.2', 1000)).toEqual({ ok: true, kind: 'audio' })
    expect(validateOutboundMedia('application/pdf', 99 * 1024 * 1024)).toEqual({ ok: true, kind: 'document' })
  })
  it('recusa formato que a Meta não aceita', () => {
    expect(validateOutboundMedia('audio/webm', 10)).toMatchObject({ ok: false })
  })
  it('recusa acima do limite', () => {
    expect(validateOutboundMedia('image/png', 5 * 1024 * 1024 + 1)).toMatchObject({ ok: false })
    expect(validateOutboundMedia('video/mp4', 16 * 1024 * 1024 + 1)).toMatchObject({ ok: false })
  })
  it('normaliza mime recebido e aceita figurinha webp', () => {
    expect(normalizeInboundMime('audio/ogg; codecs=opus')).toBe('audio/ogg')
    expect(normalizeInboundMime('image/webp')).toBe('image/webp')
    expect(normalizeInboundMime('application/zip')).toBeNull()
  })
  it('extensão por mime', () => {
    expect(extensionForMime('audio/ogg')).toBe('ogg')
    expect(extensionForMime('application/x-desconhecido')).toBe('bin')
  })
})

describe('prévia', () => {
  it('texto vira o próprio texto, cortado', () => {
    expect(messagePreview('text', 'oi')).toBe('oi')
    expect(messagePreview('text', 'a'.repeat(200))).toHaveLength(120)
  })
  it('mídia vira rótulo, com legenda quando houver', () => {
    expect(messagePreview('audio', null)).toBe('[áudio]')
    expect(messagePreview('image', 'proposta')).toBe('[imagem] proposta')
  })
})

describe('telefone e nome', () => {
  it('normaliza telefone brasileiro com ou sem DDI', () => {
    expect(normalizeLeadPhone('(71) 99999-0000')).toBe('5571999990000')
    expect(normalizeLeadPhone('+55 71 99999-0000')).toBe('5571999990000')
  })
  it('aceita número estrangeiro com + e DDI', () => {
    expect(normalizeLeadPhone('+1 415 555 0123')).toBe('14155550123')
  })
  it('recusa lixo', () => {
    expect(normalizeLeadPhone('abc')).toBeNull()
    expect(normalizeLeadPhone('123')).toBeNull()
  })
  it('nome de exibição: editado > perfil > telefone', () => {
    expect(leadDisplayName({ display_name: 'Dr. Ana', profile_name: 'Ana', phone: '5571999990000' })).toBe('Dr. Ana')
    expect(leadDisplayName({ display_name: null, profile_name: 'Ana', phone: '5571999990000' })).toBe('Ana')
    expect(leadDisplayName({ display_name: null, profile_name: null, phone: '5571999990000' })).toBe('(71) 99999-0000')
  })
  it('busca por nome ou pelos 8 dígitos finais', () => {
    const lead = { display_name: null, profile_name: 'Ana Souza', phone: '5571999990000' }
    expect(matchesLeadSearch(lead, 'souza')).toBe(true)
    expect(matchesLeadSearch(lead, '9999-0000')).toBe(true)
    expect(matchesLeadSearch(lead, '(71) 9 9999-0000')).toBe(true)
    expect(matchesLeadSearch(lead, 'joão')).toBe(false)
    expect(matchesLeadSearch(lead, '')).toBe(true)
  })
})
```

- [ ] **Step 2: Rodar e ver falhar**

Run: `npx vitest run tests/sales/rules.test.ts`
Expected: FAIL (módulo não existe).

- [ ] **Step 3: Implementar**

`lib/sales/rules.ts`:

```ts
import { formatBrazilianPhone, normalizeBrazilianPhone } from '@/lib/phone'
import type { SalesMessageType, SalesStage } from '@/types/database'

// Regras puras das conversas comerciais. Sem I/O: usadas pelo servidor (que
// decide) e pela tela (que só mostra).

export const WINDOW_MS = 24 * 60 * 60 * 1000

/** A Meta só aceita texto livre até 24h depois da última mensagem do lead. */
export function isWindowOpen(lastInboundAt: string | null, now: Date = new Date()): boolean {
  return windowRemainingMs(lastInboundAt, now) > 0
}

export function windowRemainingMs(lastInboundAt: string | null, now: Date = new Date()): number {
  if (!lastInboundAt) return 0
  const end = new Date(lastInboundAt).getTime() + WINDOW_MS
  return Math.max(0, end - now.getTime())
}

export type OutboundMediaKind = 'image' | 'audio' | 'video' | 'document'

const MB = 1024 * 1024

export const MEDIA_MAX_BYTES: Record<OutboundMediaKind, number> = {
  image: 5 * MB,
  audio: 16 * MB,
  video: 16 * MB,
  document: 100 * MB,
}

// Formatos aceitos pela Cloud API no envio.
const OUTBOUND_MIME: Record<string, OutboundMediaKind> = {
  'image/jpeg': 'image',
  'image/png': 'image',
  'audio/aac': 'audio',
  'audio/mp4': 'audio',
  'audio/mpeg': 'audio',
  'audio/amr': 'audio',
  'audio/ogg': 'audio',
  'video/mp4': 'video',
  'video/3gpp': 'video',
  'application/pdf': 'document',
  'text/plain': 'document',
  'application/msword': 'document',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'document',
  'application/vnd.ms-excel': 'document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'document',
  'application/vnd.ms-powerpoint': 'document',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'document',
}

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'audio/aac': 'aac',
  'audio/mp4': 'm4a',
  'audio/mpeg': 'mp3',
  'audio/amr': 'amr',
  'audio/ogg': 'ogg',
  'video/mp4': 'mp4',
  'video/3gpp': '3gp',
  'application/pdf': 'pdf',
  'text/plain': 'txt',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.ms-powerpoint': 'ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
}

/** "audio/ogg; codecs=opus" → "audio/ogg". */
export function baseMime(mime: string | null | undefined): string | null {
  const base = mime?.split(';')[0].trim().toLowerCase()
  return base || null
}

export function outboundMediaKind(mime: string): OutboundMediaKind | null {
  const base = baseMime(mime)
  return base ? (OUTBOUND_MIME[base] ?? null) : null
}

export function validateOutboundMedia(
  mime: string,
  size: number
): { ok: true; kind: OutboundMediaKind } | { ok: false; error: string } {
  const kind = outboundMediaKind(mime)
  if (!kind) return { ok: false, error: 'Formato de arquivo não aceito pelo WhatsApp.' }
  const max = MEDIA_MAX_BYTES[kind]
  if (size > max) return { ok: false, error: `Arquivo grande demais (máximo ${max / MB} MB para este tipo).` }
  return { ok: true, kind }
}

/** O que guardamos do que o lead manda: tudo que enviamos + figurinha (webp). */
export function normalizeInboundMime(mime: string | null | undefined): string | null {
  const base = baseMime(mime)
  if (!base) return null
  return base in OUTBOUND_MIME || base === 'image/webp' ? base : null
}

export const INBOUND_MAX_BYTES = 100 * MB

export function extensionForMime(mime: string): string {
  return EXTENSIONS[baseMime(mime) ?? ''] ?? 'bin'
}

const TYPE_LABEL: Partial<Record<SalesMessageType, string>> = {
  image: '[imagem]',
  audio: '[áudio]',
  video: '[vídeo]',
  document: '[documento]',
  outro: '[mensagem]',
}

const PREVIEW_MAX = 120

export function messagePreview(type: SalesMessageType, body: string | null): string {
  const label = TYPE_LABEL[type]
  const text = (body ?? '').replace(/\s+/g, ' ').trim()
  const full = label ? (text ? `${label} ${text}` : label) : text
  return full.slice(0, PREVIEW_MAX)
}

/**
 * Telefone digitado na "Nova conversa" → formato do wa_id (só dígitos, com DDI).
 * Com "+" respeita o DDI informado; sem "+" assume Brasil.
 */
export function normalizeLeadPhone(input: string): string | null {
  const trimmed = input.trim()
  if (trimmed.startsWith('+')) {
    const digits = trimmed.replace(/\D/g, '')
    if (digits.startsWith('55')) return normalizeBrazilianPhone(digits)
    return /^\d{8,15}$/.test(digits) ? digits : null
  }
  return normalizeBrazilianPhone(trimmed)
}

type LeadName = { display_name: string | null; profile_name: string | null; phone: string }

export function leadDisplayName(lead: LeadName): string {
  return lead.display_name?.trim() || lead.profile_name?.trim() || formatBrazilianPhone(lead.phone)
}

/** Busca por nome ou pelos 8 dígitos finais (o 9 do celular varia na Meta). */
export function matchesLeadSearch(lead: LeadName, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  const digits = q.replace(/\D/g, '')
  if (digits.length >= 4) {
    const key = digits.length > 8 ? digits.slice(-8) : digits
    if (lead.phone.includes(key)) return true
  }
  const names = [lead.display_name, lead.profile_name].filter(Boolean).join(' ').toLowerCase()
  return names.includes(q)
}

export const SALES_MEDIA_BUCKET = 'sales-media'

export const STAGE_LABELS: Record<SalesStage, string> = {
  novo: 'Novo',
  em_conversa: 'Em conversa',
  demo_marcada: 'Demo marcada',
  fechou: 'Fechou',
  perdido: 'Perdido',
}
```

- [ ] **Step 4: Rodar e ver passar**

Run: `npx vitest run tests/sales/rules.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/sales/rules.ts tests/sales/rules.test.ts
git commit -m "feat(admin): regras das conversas comerciais

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: Templates (`lib/sales/templates.ts` + generalizar `ensureWhatsAppTemplates`)

**Files:**
- Modify: `lib/meta/whatsapp-templates.ts`
- Create: `lib/sales/templates.ts`
- Test: `tests/sales/templates.test.ts`

**Interfaces:**
- Consumes: `graphFetch`, `MetaApiError` de `lib/meta/graph.ts`.
- Produces:
  - `WhatsAppTemplateSpec.category: 'UTILITY' | 'MARKETING'`
  - `ensureWhatsAppTemplates(wabaId: string, token: string, templates?: WhatsAppTemplateSpec[]): Promise<EnsureTemplatesResult>` (padrão `WHATSAPP_TEMPLATES`, comportamento atual mantido)
  - `SALES_TEMPLATES: WhatsAppTemplateSpec[]`
  - `interface MetaTemplate { name: string; language: string; status: string; category: string; components: MetaTemplateComponent[] }`
  - `interface MetaTemplateComponent { type: string; format?: string; text?: string; buttons?: { type: string; text?: string; url?: string }[] }`
  - `interface PanelTemplate { name: string; language: string; category: string; body: string; variableCount: number; supported: boolean; reason: string | null }`
  - `toPanelTemplate(t: MetaTemplate): PanelTemplate`
  - `renderTemplate(body: string, variables: string[]): string`

- [ ] **Step 1: Teste**

`tests/sales/templates.test.ts`:

```ts
import { describe, it, expect, beforeEach, vi } from 'vitest'

const g = vi.hoisted(() => ({ calls: [] as Array<{ path: string; opts: Record<string, unknown> }>, existing: [] as string[] }))

vi.mock('@/lib/meta/graph', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/meta/graph')>()
  return {
    ...actual,
    graphFetch: async (path: string, opts: Record<string, unknown> = {}) => {
      g.calls.push({ path, opts })
      if (!opts.method) return { data: g.existing.map((n) => ({ name: n, language: 'pt_BR' })) }
      return { id: 'tpl' }
    },
  }
})

import { ensureWhatsAppTemplates } from '@/lib/meta/whatsapp-templates'
import { SALES_TEMPLATES, toPanelTemplate, renderTemplate } from '@/lib/sales/templates'

beforeEach(() => {
  g.calls = []
  g.existing = []
})

describe('templates iniciais', () => {
  it('são três, com exemplo para cada variável do corpo', () => {
    expect(SALES_TEMPLATES.map((t) => t.name)).toEqual([
      'medscale_primeiro_contato',
      'medscale_retomar_conversa',
      'medscale_confirmar_demo',
    ])
    for (const t of SALES_TEMPLATES) {
      const vars = new Set(t.body.match(/\{\{\d+\}\}/g))
      expect(t.example).toHaveLength(vars.size)
    }
  })

  it('ensureWhatsAppTemplates cria só os que faltam da lista recebida', async () => {
    g.existing = ['medscale_retomar_conversa']
    const result = await ensureWhatsAppTemplates('waba', 'tok', SALES_TEMPLATES)
    expect(result.existing).toEqual(['medscale_retomar_conversa'])
    expect(result.created).toEqual(['medscale_primeiro_contato', 'medscale_confirmar_demo'])
    const posted = g.calls.filter((c) => c.opts.method === 'POST').map((c) => (c.opts.body as { category: string }).category)
    expect(posted).toEqual(['MARKETING', 'UTILITY'])
  })
})

describe('templates no painel', () => {
  const body = { type: 'BODY', text: 'Olá, {{1}}! Demo em {{2}} às {{3}}.' }

  it('conta variáveis e marca como suportado', () => {
    const t = toPanelTemplate({ name: 'x', language: 'pt_BR', status: 'APPROVED', category: 'UTILITY', components: [body] })
    expect(t).toMatchObject({ variableCount: 3, supported: true, reason: null, body: body.text })
  })

  it('não suporta cabeçalho de mídia', () => {
    const t = toPanelTemplate({
      name: 'x', language: 'pt_BR', status: 'APPROVED', category: 'MARKETING',
      components: [{ type: 'HEADER', format: 'IMAGE' }, body],
    })
    expect(t.supported).toBe(false)
  })

  it('não suporta botão de URL com variável nem variável nomeada', () => {
    const withUrl = toPanelTemplate({
      name: 'x', language: 'pt_BR', status: 'APPROVED', category: 'MARKETING',
      components: [body, { type: 'BUTTONS', buttons: [{ type: 'URL', url: 'https://x.com/{{1}}' }] }],
    })
    expect(withUrl.supported).toBe(false)
    const named = toPanelTemplate({
      name: 'x', language: 'pt_BR', status: 'APPROVED', category: 'MARKETING',
      components: [{ type: 'BODY', text: 'Oi {{nome}}' }],
    })
    expect(named.supported).toBe(false)
  })

  it('aceita cabeçalho de texto fixo e botão de resposta rápida', () => {
    const t = toPanelTemplate({
      name: 'x', language: 'pt_BR', status: 'APPROVED', category: 'MARKETING',
      components: [{ type: 'HEADER', format: 'TEXT', text: 'MedScale' }, body, { type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Quero' }] }],
    })
    expect(t.supported).toBe(true)
  })

  it('renderiza as variáveis', () => {
    expect(renderTemplate('Olá, {{1}}! {{2}} e {{1}}', ['Ana', 'B'])).toBe('Olá, Ana! B e Ana')
  })
})
```

- [ ] **Step 2: Rodar e ver falhar**

Run: `npx vitest run tests/sales/templates.test.ts`
Expected: FAIL (módulo `@/lib/sales/templates` não existe).

- [ ] **Step 3: Generalizar `ensureWhatsAppTemplates`**

Em `lib/meta/whatsapp-templates.ts`:
- Trocar `category: 'UTILITY'` na interface por `category: 'UTILITY' | 'MARKETING'`.
- Trocar a assinatura e as duas referências a `WHATSAPP_TEMPLATES` dentro da função:

```ts
export async function ensureWhatsAppTemplates(
  wabaId: string,
  token: string,
  templates: WhatsAppTemplateSpec[] = WHATSAPP_TEMPLATES
): Promise<EnsureTemplatesResult> {
```

e, dentro: `failed: templates.map(...)` e `for (const t of templates)`.

- [ ] **Step 4: Implementar `lib/sales/templates.ts`**

```ts
import type { WhatsAppTemplateSpec } from '@/lib/meta/whatsapp-templates'

// Templates do número comercial. Os três abaixo são criados na conexão; o
// painel também lista qualquer outro aprovado no WABA.

export const SALES_TEMPLATES: WhatsAppTemplateSpec[] = [
  {
    // {{1}} nome do lead, {{2}} nome do sócio
    name: 'medscale_primeiro_contato',
    language: 'pt_BR',
    category: 'MARKETING',
    body:
      'Olá, {{1}}! Aqui é o {{2}}, da MedScale. Ajudamos clínicas a automatizar o atendimento no WhatsApp ' +
      'e a organizar agenda e financeiro. Posso te mostrar em 15 minutos como funciona?',
    example: ['Dra. Ana', 'Eduardo'],
  },
  {
    // {{1}} nome do lead
    name: 'medscale_retomar_conversa',
    language: 'pt_BR',
    category: 'MARKETING',
    body: 'Oi, {{1}}! Passando para retomar nossa conversa sobre a MedScale. Ficou alguma dúvida que eu possa responder?',
    example: ['Dra. Ana'],
  },
  {
    // {{1}} nome do lead, {{2}} data, {{3}} horário
    name: 'medscale_confirmar_demo',
    language: 'pt_BR',
    category: 'UTILITY',
    body:
      'Olá, {{1}}! Confirmando nossa demonstração da MedScale em {{2}} às {{3}}. ' +
      'Se surgir algum imprevisto, é só responder esta mensagem.',
    example: ['Dra. Ana', '02/12/2026', '15:00'],
  },
]

export interface MetaTemplateComponent {
  type: string
  format?: string
  text?: string
  buttons?: { type: string; text?: string; url?: string }[]
}

export interface MetaTemplate {
  name: string
  language: string
  status: string
  category: string
  components: MetaTemplateComponent[]
}

export interface PanelTemplate {
  name: string
  language: string
  category: string
  body: string
  variableCount: number
  supported: boolean
  reason: string | null
}

const VAR = /\{\{\s*([^}]+?)\s*\}\}/g

function unsupportedReason(t: MetaTemplate, body: string): string | null {
  for (const c of t.components) {
    const type = c.type.toUpperCase()
    if (type === 'HEADER') {
      if ((c.format ?? 'TEXT').toUpperCase() !== 'TEXT') return 'cabeçalho com mídia'
      if (c.text && VAR.test(c.text)) return 'cabeçalho com variável'
    }
    if (type === 'BUTTONS' && c.buttons?.some((b) => b.url?.includes('{{'))) return 'botão com variável'
  }
  VAR.lastIndex = 0
  for (const m of body.matchAll(VAR)) {
    if (!/^\d+$/.test(m[1])) return 'variável nomeada'
  }
  return null
}

/** Converte o template da Meta no formato que o painel usa. */
export function toPanelTemplate(t: MetaTemplate): PanelTemplate {
  const body = t.components.find((c) => c.type.toUpperCase() === 'BODY')?.text ?? ''
  const numbers = [...body.matchAll(VAR)].map((m) => Number(m[1])).filter((n) => Number.isInteger(n))
  const reason = unsupportedReason(t, body)
  return {
    name: t.name,
    language: t.language,
    category: t.category,
    body,
    variableCount: numbers.length ? Math.max(...numbers) : 0,
    supported: reason === null,
    reason,
  }
}

export function renderTemplate(body: string, variables: string[]): string {
  return body.replace(/\{\{\s*(\d+)\s*\}\}/g, (_, n: string) => variables[Number(n) - 1] ?? `{{${n}}}`)
}
```

- [ ] **Step 5: Rodar os testes (novos e os de templates da Clara)**

Run: `npx vitest run tests/sales/templates.test.ts tests/meta`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add lib/meta/whatsapp-templates.ts lib/sales/templates.ts tests/sales/templates.test.ts
git commit -m "feat(admin): templates do número comercial

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 4: Chamadas à Meta (`lib/sales/meta.ts`)

**Files:**
- Create: `lib/sales/meta.ts`
- Test: `tests/sales/meta.test.ts`

**Interfaces:**
- Consumes: `graphUrl`, `MetaApiError` (`lib/meta/graph.ts`); `MetaTemplate`, `PanelTemplate`, `toPanelTemplate` (Task 3); `OutboundMediaKind` (Task 2).
- Produces:
  - `sendSalesText(p: { phoneNumberId: string; token: string; to: string; body: string }): Promise<string>`: devolve o `whatsapp_id`.
  - `sendSalesTemplate(p: { phoneNumberId: string; token: string; to: string; name: string; language: string; variables: string[] }): Promise<string>`
  - `uploadSalesMedia(p: { phoneNumberId: string; token: string; bytes: ArrayBuffer; mime: string; filename: string }): Promise<string>`: devolve o media id da Meta.
  - `sendSalesMedia(p: { phoneNumberId: string; token: string; to: string; kind: OutboundMediaKind; mediaId: string; caption: string | null; filename: string | null }): Promise<string>`
  - `listApprovedTemplates(wabaId: string, token: string): Promise<PanelTemplate[]>` (cache de 5 min por WABA)
  - `clearTemplateCache(): void`

- [ ] **Step 1: Teste**

`tests/sales/meta.test.ts`:

```ts
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { MetaApiError } from '@/lib/meta/graph'
import {
  sendSalesText,
  sendSalesTemplate,
  sendSalesMedia,
  uploadSalesMedia,
  listApprovedTemplates,
  clearTemplateCache,
} from '@/lib/sales/meta'

const fetchMock = vi.fn()
vi.stubGlobal('fetch', fetchMock)

const ok = (json: unknown) => ({ ok: true, status: 200, json: async () => json })
const base = { phoneNumberId: 'pn1', token: 'tok', to: '5571999990000' }

beforeEach(() => {
  fetchMock.mockReset()
  clearTemplateCache()
})

describe('envio', () => {
  it('texto manda JSON e devolve o id da Meta', async () => {
    fetchMock.mockResolvedValue(ok({ messages: [{ id: 'wamid.1' }] }))
    await expect(sendSalesText({ ...base, body: 'oi' })).resolves.toBe('wamid.1')
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toContain('/pn1/messages')
    expect(JSON.parse(init.body)).toMatchObject({ to: base.to, type: 'text', text: { body: 'oi' } })
    expect(init.headers.Authorization).toBe('Bearer tok')
  })

  it('template leva as variáveis do corpo', async () => {
    fetchMock.mockResolvedValue(ok({ messages: [{ id: 'wamid.2' }] }))
    await sendSalesTemplate({ ...base, name: 'medscale_retomar_conversa', language: 'pt_BR', variables: ['Ana'] })
    const sent = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(sent.template).toEqual({
      name: 'medscale_retomar_conversa',
      language: { code: 'pt_BR' },
      components: [{ type: 'body', parameters: [{ type: 'text', text: 'Ana' }] }],
    })
  })

  it('template sem variável não manda components', async () => {
    fetchMock.mockResolvedValue(ok({ messages: [{ id: 'wamid.3' }] }))
    await sendSalesTemplate({ ...base, name: 'x', language: 'pt_BR', variables: [] })
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).template.components).toBeUndefined()
  })

  it('documento leva nome do arquivo e legenda; áudio não leva legenda', async () => {
    fetchMock.mockResolvedValue(ok({ messages: [{ id: 'w' }] }))
    await sendSalesMedia({ ...base, kind: 'document', mediaId: 'm1', caption: 'Proposta', filename: 'proposta.pdf' })
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).document).toEqual({ id: 'm1', caption: 'Proposta', filename: 'proposta.pdf' })
    await sendSalesMedia({ ...base, kind: 'audio', mediaId: 'm2', caption: 'ignorada', filename: null })
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).audio).toEqual({ id: 'm2' })
  })

  it('upload de mídia usa multipart e devolve o id', async () => {
    fetchMock.mockResolvedValue(ok({ id: 'media-9' }))
    const id = await uploadSalesMedia({ phoneNumberId: 'pn1', token: 'tok', bytes: new ArrayBuffer(3), mime: 'image/png', filename: 'a.png' })
    expect(id).toBe('media-9')
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toContain('/pn1/media')
    expect(init.body).toBeInstanceOf(FormData)
    expect((init.body as FormData).get('messaging_product')).toBe('whatsapp')
  })

  it('erro da Meta vira MetaApiError com o código', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 401, json: async () => ({ error: { message: 'expirou', code: 190 } }) })
    const err = await sendSalesText({ ...base, body: 'oi' }).catch((e) => e)
    expect(err).toBeInstanceOf(MetaApiError)
    expect(err.isTokenExpired).toBe(true)
  })
})

describe('listApprovedTemplates', () => {
  it('pede só aprovados, converte e guarda em cache', async () => {
    fetchMock.mockResolvedValue(
      ok({ data: [{ name: 't', language: 'pt_BR', status: 'APPROVED', category: 'UTILITY', components: [{ type: 'BODY', text: 'Oi {{1}}' }] }] })
    )
    const first = await listApprovedTemplates('waba', 'tok')
    const second = await listApprovedTemplates('waba', 'tok')
    expect(first).toEqual(second)
    expect(first[0]).toMatchObject({ name: 't', variableCount: 1, supported: true })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(String(fetchMock.mock.calls[0][0])).toContain('status=APPROVED')
  })
})
```

- [ ] **Step 2: Rodar e ver falhar**

Run: `npx vitest run tests/sales/meta.test.ts`
Expected: FAIL (módulo não existe).

- [ ] **Step 3: Implementar**

`lib/sales/meta.ts`:

```ts
import { graphUrl, MetaApiError } from '@/lib/meta/graph'
import { toPanelTemplate, type MetaTemplate, type PanelTemplate } from './templates'
import type { OutboundMediaKind } from './rules'

// Chamadas à Cloud API do número comercial. JSON no corpo (o graphFetch manda
// form-urlencoded, que não serve para os objetos aninhados de /messages).

async function metaRequest<T>(path: string, token: string, init: { method?: string; json?: unknown; form?: FormData; params?: Record<string, string> } = {}): Promise<T> {
  const url = new URL(graphUrl(path))
  for (const [k, v] of Object.entries(init.params ?? {})) url.searchParams.set(k, v)
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` }
  let body: BodyInit | undefined
  if (init.json !== undefined) {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(init.json)
  } else if (init.form) {
    body = init.form
  }
  const res = await fetch(url.toString(), { method: init.method ?? (body ? 'POST' : 'GET'), headers, body })
  const json = await res.json().catch(() => null)
  if (!res.ok) {
    const e = json?.error
    throw new MetaApiError(e?.message ?? `Erro ${res.status} da Meta`, e?.code ?? null, e?.error_subcode ?? null, res.status)
  }
  return json as T
}

async function sendMessage(phoneNumberId: string, token: string, to: string, payload: Record<string, unknown>): Promise<string> {
  const data = await metaRequest<{ messages?: { id: string }[] }>(`/${phoneNumberId}/messages`, token, {
    json: { messaging_product: 'whatsapp', recipient_type: 'individual', to, ...payload },
  })
  const id = data.messages?.[0]?.id
  if (!id) throw new MetaApiError('A Meta não devolveu o id da mensagem.', null, null, 200)
  return id
}

export function sendSalesText(p: { phoneNumberId: string; token: string; to: string; body: string }): Promise<string> {
  return sendMessage(p.phoneNumberId, p.token, p.to, { type: 'text', text: { body: p.body, preview_url: true } })
}

export function sendSalesTemplate(p: {
  phoneNumberId: string
  token: string
  to: string
  name: string
  language: string
  variables: string[]
}): Promise<string> {
  const template: Record<string, unknown> = { name: p.name, language: { code: p.language } }
  if (p.variables.length) {
    template.components = [{ type: 'body', parameters: p.variables.map((text) => ({ type: 'text', text })) }]
  }
  return sendMessage(p.phoneNumberId, p.token, p.to, { type: 'template', template })
}

export async function uploadSalesMedia(p: {
  phoneNumberId: string
  token: string
  bytes: ArrayBuffer
  mime: string
  filename: string
}): Promise<string> {
  const form = new FormData()
  form.set('messaging_product', 'whatsapp')
  form.set('type', p.mime)
  form.set('file', new Blob([p.bytes], { type: p.mime }), p.filename)
  const data = await metaRequest<{ id?: string }>(`/${p.phoneNumberId}/media`, p.token, { form })
  if (!data.id) throw new MetaApiError('A Meta não devolveu o id da mídia.', null, null, 200)
  return data.id
}

export function sendSalesMedia(p: {
  phoneNumberId: string
  token: string
  to: string
  kind: OutboundMediaKind
  mediaId: string
  caption: string | null
  filename: string | null
}): Promise<string> {
  const media: Record<string, string> = { id: p.mediaId }
  // Áudio não aceita legenda na Cloud API.
  if (p.caption && p.kind !== 'audio') media.caption = p.caption
  if (p.kind === 'document' && p.filename) media.filename = p.filename
  return sendMessage(p.phoneNumberId, p.token, p.to, { type: p.kind, [p.kind]: media })
}

const TEMPLATE_TTL_MS = 5 * 60 * 1000
const templateCache = new Map<string, { at: number; value: PanelTemplate[] }>()

export function clearTemplateCache(): void {
  templateCache.clear()
}

export async function listApprovedTemplates(wabaId: string, token: string): Promise<PanelTemplate[]> {
  const hit = templateCache.get(wabaId)
  if (hit && Date.now() - hit.at < TEMPLATE_TTL_MS) return hit.value
  const data = await metaRequest<{ data?: MetaTemplate[] }>(`/${wabaId}/message_templates`, token, {
    params: { fields: 'name,language,status,category,components', status: 'APPROVED', limit: '200' },
  })
  const value = (data.data ?? []).filter((t) => t.status === 'APPROVED').map(toPanelTemplate)
  templateCache.set(wabaId, { at: Date.now(), value })
  return value
}
```

- [ ] **Step 4: Rodar e ver passar**

Run: `npx vitest run tests/sales/meta.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/sales/meta.ts tests/sales/meta.test.ts
git commit -m "feat(admin): envio pela Meta do número comercial

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: Conexão com cache (`lib/sales/connection.ts`)

**Files:**
- Create: `lib/sales/connection.ts`
- Test: `tests/sales/connection.test.ts`

**Interfaces:**
- Consumes: `createAdminClient` (`lib/supabase/server`), `decryptToken` (`lib/crypto`).
- Produces:
  - `interface SalesConnection { wabaId: string; phoneNumberId: string; displayPhoneNumber: string | null; verifiedName: string | null; token: string; templatesSeededAt: string | null }`
  - `getSalesConnection(): Promise<SalesConnection | null>`: sem cache, com token decifrado.
  - `getSalesPhoneNumberId(): Promise<string | null>`: cache em memória de 60 s (inclusive do "não conectado").
  - `invalidateSalesConnectionCache(): void`

- [ ] **Step 1: Teste**

`tests/sales/connection.test.ts`:

```ts
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createSupabaseMock, type SupabaseMock } from '../helpers/supabase-mock'

const g = vi.hoisted(() => ({ supabase: null as unknown as SupabaseMock }))
vi.mock('@/lib/supabase/server', () => ({ createAdminClient: () => g.supabase.client }))
vi.mock('@/lib/crypto', () => ({ decryptToken: (t: string) => t.replace(/^enc:/, '') }))

import { getSalesConnection, getSalesPhoneNumberId, invalidateSalesConnectionCache } from '@/lib/sales/connection'

const row = {
  waba_id: 'waba', phone_number_id: 'pn-vendas', display_phone_number: '+55 71 3000-0000',
  verified_name: 'MedScale', meta_token: 'enc:tok', templates_seeded_at: null,
}

beforeEach(() => {
  invalidateSalesConnectionCache()
  g.supabase = createSupabaseMock({ sales_whatsapp_connection: { select: { data: row } } })
})

describe('conexão comercial', () => {
  it('devolve a conexão com o token decifrado', async () => {
    await expect(getSalesConnection()).resolves.toEqual({
      wabaId: 'waba', phoneNumberId: 'pn-vendas', displayPhoneNumber: '+55 71 3000-0000',
      verifiedName: 'MedScale', token: 'tok', templatesSeededAt: null,
    })
  })

  it('sem conexão devolve null', async () => {
    g.supabase = createSupabaseMock({ sales_whatsapp_connection: { select: { data: null } } })
    await expect(getSalesConnection()).resolves.toBeNull()
  })

  it('cacheia o phone_number_id até invalidar', async () => {
    await expect(getSalesPhoneNumberId()).resolves.toBe('pn-vendas')
    await getSalesPhoneNumberId()
    expect(g.supabase.callsTo('sales_whatsapp_connection')).toHaveLength(1)
    invalidateSalesConnectionCache()
    await getSalesPhoneNumberId()
    expect(g.supabase.callsTo('sales_whatsapp_connection')).toHaveLength(2)
  })

  it('erro de banco não derruba: devolve null sem cachear', async () => {
    g.supabase = createSupabaseMock({ sales_whatsapp_connection: { select: { data: null, error: { message: 'x' } } } })
    await expect(getSalesPhoneNumberId()).resolves.toBeNull()
    await getSalesPhoneNumberId()
    expect(g.supabase.callsTo('sales_whatsapp_connection')).toHaveLength(2)
  })
})
```

- [ ] **Step 2: Rodar e ver falhar**

Run: `npx vitest run tests/sales/connection.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implementar**

`lib/sales/connection.ts`:

```ts
import { createAdminClient } from '@/lib/supabase/server'
import { decryptToken } from '@/lib/crypto'

// Conexão do número comercial (uma linha só). O webhook consulta o
// phone_number_id a cada mensagem de qualquer clínica, então ele fica em cache
// de 60 s por instância. Conectar/desconectar invalida a instância atual; as
// outras se acertam no máximo em 60 s.

export interface SalesConnection {
  wabaId: string
  phoneNumberId: string
  displayPhoneNumber: string | null
  verifiedName: string | null
  token: string
  templatesSeededAt: string | null
}

const TTL_MS = 60_000
let cached: { at: number; value: string | null } | null = null

export function invalidateSalesConnectionCache(): void {
  cached = null
}

export async function getSalesConnection(): Promise<SalesConnection | null> {
  const { data, error } = await createAdminClient()
    .from('sales_whatsapp_connection')
    .select('waba_id, phone_number_id, display_phone_number, verified_name, meta_token, templates_seeded_at')
    .maybeSingle()
  if (error || !data) return null
  return {
    wabaId: data.waba_id,
    phoneNumberId: data.phone_number_id,
    displayPhoneNumber: data.display_phone_number,
    verifiedName: data.verified_name,
    token: decryptToken(data.meta_token),
    templatesSeededAt: data.templates_seeded_at,
  }
}

export async function getSalesPhoneNumberId(): Promise<string | null> {
  if (cached && Date.now() - cached.at < TTL_MS) return cached.value
  const { data, error } = await createAdminClient()
    .from('sales_whatsapp_connection')
    .select('phone_number_id')
    .maybeSingle()
  if (error) return null
  cached = { at: Date.now(), value: data?.phone_number_id ?? null }
  return cached.value
}
```

- [ ] **Step 4: Rodar e ver passar**

Run: `npx vitest run tests/sales/connection.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/sales/connection.ts tests/sales/connection.test.ts
git commit -m "feat(admin): leitura da conexão do número comercial

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 6: Push só para admins (`lib/sales/push.ts`)

**Files:**
- Create: `lib/sales/push.ts`
- Test: `tests/sales/push.test.ts`

**Interfaces:**
- Consumes: `pushConfigured`, `webpush` (`lib/push/vapid.ts`), `createAdminClient`.
- Produces: `sendSalesPush(payload: { title: string; body: string; url: string }): Promise<void>`. Nunca lança.

- [ ] **Step 1: Teste**

`tests/sales/push.test.ts`:

```ts
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createSupabaseMock, filterValue, type SupabaseMock } from '../helpers/supabase-mock'

const g = vi.hoisted(() => ({
  supabase: null as unknown as SupabaseMock,
  send: vi.fn(),
}))
vi.mock('@/lib/supabase/server', () => ({ createAdminClient: () => g.supabase.client }))
vi.mock('@/lib/push/vapid', () => ({ pushConfigured: true, webpush: { sendNotification: g.send } }))

import { sendSalesPush } from '@/lib/sales/push'

const payload = { title: 'Ana', body: 'oi', url: '/admin/conversas?lead=l1' }

beforeEach(() => {
  g.send.mockReset()
  g.supabase = createSupabaseMock({
    medscale_admins: { select: { data: [{ user_id: 'a1' }, { user_id: 'a2' }] } },
    sales_push_subscriptions: {
      select: { data: [{ id: 's1', endpoint: 'e1', p256dh: 'p', auth: 'a' }, { id: 's2', endpoint: 'e2', p256dh: 'p', auth: 'a' }] },
    },
  })
})

describe('sendSalesPush', () => {
  it('envia só para inscrições de admins da MedScale', async () => {
    g.send.mockResolvedValue({})
    await sendSalesPush(payload)
    const subs = g.supabase.callsTo('sales_push_subscriptions', 'select')[0]
    expect(filterValue(subs, 'in', 'user_id')).toEqual(['a1', 'a2'])
    expect(g.send).toHaveBeenCalledTimes(2)
    expect(JSON.parse(g.send.mock.calls[0][1])).toEqual(payload)
    expect(g.supabase.callsTo('memberships')).toHaveLength(0)
    expect(g.supabase.callsTo('push_subscriptions')).toHaveLength(0)
  })

  it('apaga inscrição expirada (410) e segue com as outras', async () => {
    g.send.mockRejectedValueOnce({ statusCode: 410 }).mockResolvedValueOnce({})
    await sendSalesPush(payload)
    const del = g.supabase.callsTo('sales_push_subscriptions', 'delete')
    expect(del).toHaveLength(1)
    expect(filterValue(del[0], 'eq', 'id')).toBe('s1')
  })

  it('sem admins não consulta inscrições', async () => {
    g.supabase = createSupabaseMock({ medscale_admins: { select: { data: [] } } })
    await sendSalesPush(payload)
    expect(g.supabase.callsTo('sales_push_subscriptions')).toHaveLength(0)
  })

  it('nunca lança', async () => {
    g.supabase = createSupabaseMock({ medscale_admins: { select: () => { throw new Error('caiu') } } })
    await expect(sendSalesPush(payload)).resolves.toBeUndefined()
  })
})
```

- [ ] **Step 2: Rodar e ver falhar**

Run: `npx vitest run tests/sales/push.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implementar**

`lib/sales/push.ts`:

```ts
import { createAdminClient } from '@/lib/supabase/server'
import { pushConfigured, webpush } from '@/lib/push/vapid'

// Push das conversas comerciais: só para aparelhos de admins da MedScale
// (medscale_admins). Não passa por memberships nem por push_subscriptions das
// clínicas, então nunca chega a cliente. Fire-and-forget: nunca lança.
export async function sendSalesPush(payload: { title: string; body: string; url: string }): Promise<void> {
  if (!pushConfigured) {
    console.warn('[sales-push] VAPID keys ausentes — push ignorado')
    return
  }
  try {
    const supabase = createAdminClient()
    const { data: admins } = await supabase.from('medscale_admins').select('user_id')
    const userIds = (admins ?? []).map((a) => a.user_id)
    if (!userIds.length) return

    const { data: subs } = await supabase
      .from('sales_push_subscriptions')
      .select('id, endpoint, p256dh, auth')
      .in('user_id', userIds)
    if (!subs?.length) return

    const body = JSON.stringify(payload)
    await Promise.allSettled(
      subs.map(async (sub) => {
        try {
          await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, body)
        } catch (err) {
          const statusCode = (err as { statusCode?: number })?.statusCode
          if (statusCode === 404 || statusCode === 410) {
            await supabase.from('sales_push_subscriptions').delete().eq('id', sub.id)
          } else {
            console.error('[sales-push] falha ao enviar, status', statusCode)
          }
        }
      })
    )
  } catch (err) {
    console.error('[sales-push] sendSalesPush falhou', err)
  }
}
```

- [ ] **Step 4: Rodar e ver passar**

Run: `npx vitest run tests/sales/push.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/sales/push.ts tests/sales/push.test.ts
git commit -m "feat(admin): push das conversas comerciais só para admins

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 7: Webhook comercial (`lib/sales/webhook.ts`)

**Files:**
- Create: `lib/sales/webhook.ts`
- Test: `tests/sales/webhook.test.ts`

**Interfaces:**
- Consumes: `createAdminClient`; `getSalesConnection` (Task 5); `sendSalesPush` (Task 6); `messagePreview`, `normalizeInboundMime`, `extensionForMime`, `INBOUND_MAX_BYTES`, `leadDisplayName` (Task 2); `downloadWhatsAppMedia` (`lib/bot/insurance-card.ts`, só a função de download, que é genérica); `parseProfileName` (`lib/whatsapp/profile-name.ts`); RPCs `sales_record_inbound`, `sales_apply_status` (Task 1).
- Produces:
  - `parseSalesInbound(message: Record<string, unknown>): { type: SalesMessageType; body: string | null; mediaId: string | null; mime: string | null; filename: string | null }`
  - `mapMetaStatus(status: string): SalesMessageStatus | null`
  - `handleSalesWebhook(value: Record<string, unknown>): Promise<void>`: nunca lança; erro vai para o Sentry com `area: 'sales'`.

- [ ] **Step 1: Teste**

`tests/sales/webhook.test.ts`:

```ts
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createSupabaseMock, filterValue, type SupabaseMock } from '../helpers/supabase-mock'

const g = vi.hoisted(() => ({
  supabase: null as unknown as SupabaseMock,
  push: vi.fn(async () => undefined),
  download: vi.fn(),
}))
vi.mock('@/lib/supabase/server', () => ({ createAdminClient: () => g.supabase.client }))
vi.mock('@/lib/sales/push', () => ({ sendSalesPush: g.push }))
vi.mock('@/lib/sales/connection', () => ({
  getSalesConnection: async () => ({ wabaId: 'w', phoneNumberId: 'pn-vendas', token: 'tok', displayPhoneNumber: null, verifiedName: null, templatesSeededAt: null }),
}))
vi.mock('@/lib/bot/insurance-card', () => ({ downloadWhatsAppMedia: g.download }))
vi.mock('@sentry/nextjs', () => ({ captureException: vi.fn() }))

import { handleSalesWebhook, parseSalesInbound, mapMetaStatus } from '@/lib/sales/webhook'

const contacts = [{ wa_id: '5571999990000', profile: { name: 'Ana' } }]

beforeEach(() => {
  g.push.mockClear()
  g.download.mockReset()
  g.supabase = createSupabaseMock({
    sales_leads: { select: { data: { display_name: null, profile_name: 'Ana', phone: '5571999990000' } } },
  })
  g.supabase.rpc.mockImplementation(async (fn: string) =>
    fn === 'sales_record_inbound' ? { data: [{ message_id: 'm1', lead_id: 'l1' }], error: null } : { data: null, error: null }
  )
})

describe('parseSalesInbound', () => {
  it('texto, mídia, botão e tipos sem suporte', () => {
    expect(parseSalesInbound({ type: 'text', text: { body: 'oi' } })).toMatchObject({ type: 'text', body: 'oi', mediaId: null })
    expect(parseSalesInbound({ type: 'audio', audio: { id: 'a1', mime_type: 'audio/ogg; codecs=opus' } })).toMatchObject({ type: 'audio', mediaId: 'a1', mime: 'audio/ogg' })
    expect(parseSalesInbound({ type: 'document', document: { id: 'd1', mime_type: 'application/pdf', filename: 'x.pdf', caption: 'c' } }))
      .toMatchObject({ type: 'document', mediaId: 'd1', filename: 'x.pdf', body: 'c' })
    expect(parseSalesInbound({ type: 'sticker', sticker: { id: 's1', mime_type: 'image/webp' } })).toMatchObject({ type: 'image', mediaId: 's1' })
    expect(parseSalesInbound({ type: 'button', button: { text: 'Quero' } })).toMatchObject({ type: 'text', body: 'Quero' })
    expect(parseSalesInbound({ type: 'location', location: {} })).toMatchObject({ type: 'outro', body: '[localização]' })
  })
})

describe('mapMetaStatus', () => {
  it('traduz os status da Meta', () => {
    expect(mapMetaStatus('sent')).toBe('enviada')
    expect(mapMetaStatus('delivered')).toBe('entregue')
    expect(mapMetaStatus('read')).toBe('lida')
    expect(mapMetaStatus('failed')).toBe('falhou')
    expect(mapMetaStatus('deleted')).toBeNull()
  })
})

describe('handleSalesWebhook', () => {
  it('grava a mensagem recebida pelo RPC e avisa por push', async () => {
    await handleSalesWebhook({
      contacts,
      messages: [{ id: 'wamid.1', from: '5571999990000', timestamp: '1764331200', type: 'text', text: { body: 'Oi, quero saber' } }],
    })
    expect(g.supabase.rpc).toHaveBeenCalledWith('sales_record_inbound', expect.objectContaining({
      p_phone: '5571999990000', p_profile_name: 'Ana', p_whatsapp_id: 'wamid.1', p_type: 'text',
      p_body: 'Oi, quero saber', p_preview: 'Oi, quero saber', p_at: '2025-11-28T12:00:00.000Z',
    }))
    expect(g.push).toHaveBeenCalledWith({ title: 'Ana', body: 'Oi, quero saber', url: '/admin/conversas?lead=l1' })
  })

  it('mensagem repetida (RPC sem linhas) não avisa de novo', async () => {
    g.supabase.rpc.mockResolvedValue({ data: [], error: null })
    await handleSalesWebhook({ contacts, messages: [{ id: 'wamid.1', from: '5571999990000', type: 'text', text: { body: 'x' } }] })
    expect(g.push).not.toHaveBeenCalled()
  })

  it('baixa a mídia e guarda no bucket', async () => {
    g.download.mockResolvedValue({ ok: true, bytes: new ArrayBuffer(4), mime: 'audio/ogg' })
    await handleSalesWebhook({ contacts, messages: [{ id: 'wamid.2', from: '5571999990000', type: 'audio', audio: { id: 'a1', mime_type: 'audio/ogg' } }] })
    expect(g.download).toHaveBeenCalledWith('a1', 'tok', fetch, expect.objectContaining({ maxBytes: 100 * 1024 * 1024 }))
    expect(g.supabase.storage.upload).toHaveBeenCalledWith('l1/m1.ogg', expect.any(ArrayBuffer), { contentType: 'audio/ogg', upsert: true })
    const upd = g.supabase.callsTo('sales_messages', 'update')[0]
    expect(upd.payload).toEqual({ media_path: 'l1/m1.ogg', media_mime: 'audio/ogg' })
    expect(g.push).toHaveBeenCalledWith(expect.objectContaining({ body: '[áudio]' }))
  })

  it('falha no download marca mídia indisponível', async () => {
    g.download.mockResolvedValue({ ok: false, reason: 'download_failed' })
    await handleSalesWebhook({ contacts, messages: [{ id: 'wamid.3', from: '5571999990000', type: 'image', image: { id: 'i1', mime_type: 'image/jpeg' } }] })
    const upd = g.supabase.callsTo('sales_messages', 'update')[0]
    expect(upd.payload).toEqual({ error: 'mídia indisponível' })
    expect(filterValue(upd, 'eq', 'id')).toBe('m1')
  })

  it('aplica status pelo RPC, com o erro da Meta em falha', async () => {
    await handleSalesWebhook({
      statuses: [
        { id: 'wamid.9', status: 'read' },
        { id: 'wamid.8', status: 'failed', errors: [{ title: 'Re-engagement message', error_data: { details: 'janela fechada' } }] },
      ],
    })
    expect(g.supabase.rpc).toHaveBeenCalledWith('sales_apply_status', { p_whatsapp_id: 'wamid.9', p_status: 'lida', p_error: null })
    expect(g.supabase.rpc).toHaveBeenCalledWith('sales_apply_status', { p_whatsapp_id: 'wamid.8', p_status: 'falhou', p_error: 'janela fechada' })
  })

  it('ignora mensagem de grupo', async () => {
    await handleSalesWebhook({ messages: [{ id: 'g1', from: '1', group_id: 'grp', type: 'text', text: { body: 'x' } }] })
    expect(g.supabase.rpc).not.toHaveBeenCalled()
  })
})
```

- [ ] **Step 2: Rodar e ver falhar**

Run: `npx vitest run tests/sales/webhook.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implementar**

`lib/sales/webhook.ts`:

```ts
import * as Sentry from '@sentry/nextjs'
import { createAdminClient } from '@/lib/supabase/server'
import { downloadWhatsAppMedia } from '@/lib/bot/insurance-card'
import { parseProfileName } from '@/lib/whatsapp/profile-name'
import type { SalesMessageStatus, SalesMessageType } from '@/types/database'
import { getSalesConnection } from './connection'
import { sendSalesPush } from './push'
import { extensionForMime, INBOUND_MAX_BYTES, leadDisplayName, messagePreview, normalizeInboundMime, SALES_MEDIA_BUCKET } from './rules'

// Eventos da Meta para o número comercial. Chamado pelo webhook único depois de
// validar a assinatura. Não toca em nada da Clara. Nunca lança.

type Msg = Record<string, unknown> & { type?: string }
type MediaPart = { id?: string; mime_type?: string; caption?: string; filename?: string }

const MEDIA_TYPES: Record<string, SalesMessageType> = {
  image: 'image',
  sticker: 'image',
  audio: 'audio',
  voice: 'audio',
  video: 'video',
  document: 'document',
}

const OTHER_LABEL: Record<string, string> = {
  location: '[localização]',
  contacts: '[contato]',
  reaction: '[reação]',
}

export function parseSalesInbound(message: Msg): {
  type: SalesMessageType
  body: string | null
  mediaId: string | null
  mime: string | null
  filename: string | null
} {
  const t = message.type ?? ''
  if (t === 'text') {
    return { type: 'text', body: (message.text as { body?: string })?.body ?? '', mediaId: null, mime: null, filename: null }
  }
  if (t === 'button') {
    return { type: 'text', body: (message.button as { text?: string })?.text ?? '', mediaId: null, mime: null, filename: null }
  }
  if (t === 'interactive') {
    const i = message.interactive as { button_reply?: { title?: string }; list_reply?: { title?: string } } | undefined
    return { type: 'text', body: i?.button_reply?.title ?? i?.list_reply?.title ?? '', mediaId: null, mime: null, filename: null }
  }
  const mediaType = MEDIA_TYPES[t]
  if (mediaType) {
    const part = (message[t] ?? {}) as MediaPart
    return {
      type: mediaType,
      body: part.caption ?? null,
      mediaId: part.id ?? null,
      mime: normalizeInboundMime(part.mime_type),
      filename: part.filename ?? null,
    }
  }
  return { type: 'outro', body: OTHER_LABEL[t] ?? '[mensagem não suportada]', mediaId: null, mime: null, filename: null }
}

const STATUS_MAP: Record<string, SalesMessageStatus> = {
  sent: 'enviada',
  delivered: 'entregue',
  read: 'lida',
  failed: 'falhou',
}

export function mapMetaStatus(status: string): SalesMessageStatus | null {
  return STATUS_MAP[status] ?? null
}

function metaTimestamp(ts: unknown): string {
  const n = Number(ts)
  return Number.isFinite(n) && n > 0 ? new Date(n * 1000).toISOString() : new Date().toISOString()
}

async function storeInboundMedia(leadId: string, messageId: string, mediaId: string): Promise<void> {
  const supabase = createAdminClient()
  const conn = await getSalesConnection()
  const result = conn
    ? await downloadWhatsAppMedia(mediaId, conn.token, fetch, { normalizeMime: normalizeInboundMime, maxBytes: INBOUND_MAX_BYTES })
    : ({ ok: false } as const)
  if (!result.ok) {
    await supabase.from('sales_messages').update({ error: 'mídia indisponível' }).eq('id', messageId)
    return
  }
  const path = `${leadId}/${messageId}.${extensionForMime(result.mime)}`
  const { error } = await supabase.storage
    .from(SALES_MEDIA_BUCKET)
    .upload(path, result.bytes, { contentType: result.mime, upsert: true })
  if (error) {
    await supabase.from('sales_messages').update({ error: 'mídia indisponível' }).eq('id', messageId)
    return
  }
  await supabase.from('sales_messages').update({ media_path: path, media_mime: result.mime }).eq('id', messageId)
}

async function handleMessage(message: Msg, contacts: unknown): Promise<void> {
  if (message.group_id) return
  const from = String(message.from ?? '')
  const whatsappId = String(message.id ?? '')
  if (!from || !whatsappId) return

  const parsed = parseSalesInbound(message)
  const preview = messagePreview(parsed.type, parsed.body)
  const supabase = createAdminClient()

  const { data, error } = await supabase.rpc('sales_record_inbound', {
    p_phone: from,
    p_profile_name: parseProfileName(contacts, from),
    p_whatsapp_id: whatsappId,
    p_type: parsed.type,
    p_body: parsed.body,
    p_media_mime: parsed.mime,
    p_media_filename: parsed.filename,
    p_preview: preview,
    p_at: metaTimestamp(message.timestamp),
  })
  if (error) throw new Error(`sales_record_inbound: ${error.message}`)
  const row = (data as { message_id: string; lead_id: string }[] | null)?.[0]
  if (!row) return // reenvio da Meta: já gravado

  if (parsed.mediaId) await storeInboundMedia(row.lead_id, row.message_id, parsed.mediaId)

  const { data: lead } = await supabase
    .from('sales_leads')
    .select('display_name, profile_name, phone')
    .eq('id', row.lead_id)
    .maybeSingle()
  await sendSalesPush({
    title: lead ? leadDisplayName(lead) : from,
    body: preview,
    url: `/admin/conversas?lead=${row.lead_id}`,
  })
}

async function handleStatus(s: Record<string, unknown>): Promise<void> {
  const status = mapMetaStatus(String(s.status ?? ''))
  if (!status || !s.id) return
  const errors = s.errors as { title?: string; message?: string; error_data?: { details?: string } }[] | undefined
  const e = errors?.[0]
  await createAdminClient().rpc('sales_apply_status', {
    p_whatsapp_id: String(s.id),
    p_status: status,
    p_error: status === 'falhou' ? (e?.error_data?.details ?? e?.message ?? e?.title ?? 'Falha no envio') : null,
  })
}

export async function handleSalesWebhook(value: Record<string, unknown>): Promise<void> {
  const messages = Array.isArray(value.messages) ? (value.messages as Msg[]) : []
  const statuses = Array.isArray(value.statuses) ? (value.statuses as Record<string, unknown>[]) : []
  for (const m of messages) {
    await handleMessage(m, value.contacts).catch((err) => Sentry.captureException(err, { tags: { area: 'sales', flow: 'inbound' } }))
  }
  for (const s of statuses) {
    await handleStatus(s).catch((err) => Sentry.captureException(err, { tags: { area: 'sales', flow: 'status' } }))
  }
}
```

- [ ] **Step 4: Rodar e ver passar**

Run: `npx vitest run tests/sales/webhook.test.ts`
Expected: PASS. Se o teste de timestamp falhar, conferir a conta: `1764331200` = `2025-11-28T12:00:00Z`; ajustar só o valor esperado, nunca a função.

- [ ] **Step 5: Commit**

```bash
git add lib/sales/webhook.ts tests/sales/webhook.test.ts
git commit -m "feat(admin): webhook das conversas comerciais

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 8: Desvio no webhook da Meta e bloqueio no fluxo da Clara

**Files:**
- Modify: `app/api/whatsapp/webhook/route.ts`
- Modify: `app/api/whatsapp/embedded-signup/route.ts`
- Test: `tests/webhook/sales-routing.test.ts` (novo), `tests/meta/embedded-signup-route.test.ts` (novo caso)

**Interfaces:**
- Consumes: `getSalesPhoneNumberId` (Task 5), `handleSalesWebhook` (Task 7).

- [ ] **Step 1: Teste do desvio**

`tests/webhook/sales-routing.test.ts`. Copiar o cabeçalho de mocks de `tests/webhook/clinic-routing.test.ts` (linhas 1–56, todos os `vi.mock`) e acrescentar:

```ts
const s = vi.hoisted(() => ({ handleSalesWebhook: vi.fn(async () => undefined) }))
vi.mock('@/lib/sales/connection', () => ({ getSalesPhoneNumberId: async () => 'pn-vendas' }))
vi.mock('@/lib/sales/webhook', () => ({ handleSalesWebhook: s.handleSalesWebhook }))
```

Corpo do teste:

```ts
import { POST } from '@/app/api/whatsapp/webhook/route'
import { NextRequest } from 'next/server'

const SECRET = 'global-app-secret'
const sign = (body: string) => 'sha256=' + createHmac('sha256', SECRET).update(body).digest('hex')
const post = (value: Record<string, unknown>) => {
  const body = JSON.stringify({ entry: [{ changes: [{ value: { metadata: { phone_number_id: 'pn-vendas' }, ...value } }] }] })
  return POST(new NextRequest('http://localhost/api/whatsapp/webhook', { method: 'POST', body, headers: { 'x-hub-signature-256': sign(body) } }))
}

beforeEach(() => {
  vi.stubEnv('META_APP_SECRET', SECRET)
  g.afterCallbacks = []
  g.processIncomingMessage = vi.fn()
  g.handleUnsupportedMessage = vi.fn()
  g.supabase = createSupabaseMock()
  s.handleSalesWebhook.mockClear()
})
afterEach(() => vi.unstubAllEnvs())

describe('número comercial no webhook', () => {
  it('vai para o módulo comercial e nada da Clara roda', async () => {
    const value = { contacts: [], messages: [{ id: 'w1', from: '5571999990000', type: 'text', text: { body: 'oi' } }] }
    const res = await post(value)
    expect(res.status).toBe(200)
    for (const fn of g.afterCallbacks) await fn()
    expect(s.handleSalesWebhook).toHaveBeenCalledWith(expect.objectContaining({ messages: value.messages }))
    expect(g.processIncomingMessage).not.toHaveBeenCalled()
    expect(g.handleUnsupportedMessage).not.toHaveBeenCalled()
    expect(g.recordBusinessEcho).not.toHaveBeenCalled()
    expect(g.checkRateLimit).not.toHaveBeenCalled()
    expect(g.supabase.callsTo('bot_config')).toHaveLength(0)
    expect(g.supabase.callsTo('webhook_logs')).toHaveLength(0)
  })

  it('status também vai para o módulo comercial', async () => {
    await post({ statuses: [{ id: 'w1', status: 'read' }] })
    for (const fn of g.afterCallbacks) await fn()
    expect(s.handleSalesWebhook).toHaveBeenCalledTimes(1)
  })

  it('assinatura inválida é recusada antes do desvio', async () => {
    const body = JSON.stringify({ entry: [{ changes: [{ value: { metadata: { phone_number_id: 'pn-vendas' } } }] }] })
    const res = await POST(new NextRequest('http://localhost/api/whatsapp/webhook', { method: 'POST', body, headers: { 'x-hub-signature-256': 'sha256=errada' } }))
    expect(res.status).toBe(401)
    expect(s.handleSalesWebhook).not.toHaveBeenCalled()
  })
})
```

Adicionar também em `tests/webhook/clinic-routing.test.ts` o mock `vi.mock('@/lib/sales/connection', () => ({ getSalesPhoneNumberId: async () => 'pn-vendas' }))`, para os testes antigos (número `pn-clinica-1`) provarem que clínica continua no fluxo normal. O mesmo vale para qualquer outro teste que importe a rota do webhook: `grep -rl "api/whatsapp/webhook/route" tests` e adicionar o mock em cada um.

- [ ] **Step 2: Rodar e ver falhar**

Run: `npx vitest run tests/webhook/sales-routing.test.ts`
Expected: FAIL (`handleSalesWebhook` não chamado; `bot_config` consultado).

- [ ] **Step 3: Implementar o desvio**

Em `app/api/whatsapp/webhook/route.ts`:

Imports:

```ts
import { getSalesPhoneNumberId } from '@/lib/sales/connection'
import { handleSalesWebhook } from '@/lib/sales/webhook'
```

Depois de `const isFinanceNumber = ...`:

```ts
  // Número comercial da MedScale (leads, /admin/conversas). Não é de nenhuma
  // account e nunca passa pela Clara: o desvio acontece logo após a assinatura.
  const salesPhoneNumberId = phoneNumberId ? await getSalesPhoneNumberId() : null
  const isSalesNumber = Boolean(salesPhoneNumberId && phoneNumberId === salesPhoneNumberId)
```

Na busca de `botConn`, trocar a condição `phoneNumberId && !isFinanceNumber` por `phoneNumberId && !isFinanceNumber && !isSalesNumber`.

Logo depois do bloco `if (!validSignature) { ... }`:

```ts
  if (isSalesNumber) {
    after(() => handleSalesWebhook(value ?? {}))
    return NextResponse.json({ status: 'ok' })
  }
```

- [ ] **Step 4: Teste do bloqueio no fluxo da Clara**

Em `tests/meta/embedded-signup-route.test.ts`, adicionar ao `vi.hoisted` um campo `salesPn: null as string | null`, o mock:

```ts
vi.mock('@/lib/sales/connection', () => ({ getSalesPhoneNumberId: async () => g.salesPn }))
```

no `beforeEach` `g.salesPn = null`, e o caso:

```ts
  it('recusa o número comercial da MedScale', async () => {
    g.salesPn = 'pn-1'
    const res = await POST(req())
    expect(res.status).toBe(409)
    expect(g.supabase.callsTo('bot_config', 'upsert')).toHaveLength(0)
  })
```

- [ ] **Step 5: Implementar o bloqueio**

Em `app/api/whatsapp/embedded-signup/route.ts`, importar `getSalesPhoneNumberId` e, logo depois do `try/catch` dos passos da Meta (quando `phone_number_id` já está definido) e antes do `createClient()`:

```ts
  // O número comercial da MedScale nunca pode virar número da Clara.
  if (phone_number_id === (await getSalesPhoneNumberId())) {
    return NextResponse.json({ error: 'Este número já é usado pela MedScale e não pode ser conectado à Clara.' }, { status: 409 })
  }
```

- [ ] **Step 6: Rodar os testes de webhook e de conexão**

Run: `npx vitest run tests/webhook tests/meta`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add app/api/whatsapp/webhook/route.ts app/api/whatsapp/embedded-signup/route.ts tests/webhook tests/meta/embedded-signup-route.test.ts
git commit -m "feat(admin): webhook desvia o número comercial antes da Clara

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 9: Conectar, desconectar e recriar templates

**Files:**
- Create: `app/api/admin/sales/whatsapp/connect/route.ts`
- Create: `app/api/admin/sales/whatsapp/templates/route.ts`
- Test: `tests/sales/connect-route.test.ts`

**Interfaces:**
- Consumes: `requireMedscaleAdmin` (`lib/admin/require-admin.ts`); funções de `lib/meta/embedded-signup.ts`; `ensureWhatsAppTemplates` + `SALES_TEMPLATES`; `encryptToken`; `invalidateSalesConnectionCache`, `getSalesConnection`; `clearTemplateCache`.
- Produces:
  - `POST /api/admin/sales/whatsapp/connect` body `{ code, waba_id, phone_number_id }` → `{ ok: true, whatsappNumber }`; 400 nos passos da Meta, 409 se o número já for de clínica.
  - `DELETE /api/admin/sales/whatsapp/connect` → `{ ok: true }`.
  - `POST /api/admin/sales/whatsapp/templates` → `{ ok: boolean, failed: {name,error}[] }`.

- [ ] **Step 1: Teste**

`tests/sales/connect-route.test.ts`:

```ts
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'
import { createSupabaseMock, type SupabaseMock } from '../helpers/supabase-mock'

const g = vi.hoisted(() => ({
  supabase: null as unknown as SupabaseMock,
  isAdmin: true,
  steps: [] as string[],
  failOn: null as string | null,
  templates: { created: [] as string[], existing: [] as string[], failed: [] as { name: string; error: string }[] },
  invalidate: vi.fn(),
}))

vi.mock('@/lib/supabase/server', () => ({ createAdminClient: () => g.supabase.client, createClient: async () => g.supabase.client }))
vi.mock('@/lib/admin/require-admin', () => ({
  requireMedscaleAdmin: async () =>
    g.isAdmin ? { supabase: g.supabase.client, user: { id: 'admin-1' } } : { error: NextResponse.json({ error: 'Acesso negado' }, { status: 403 }) },
}))
vi.mock('@/lib/crypto', () => ({ encryptToken: (t: string) => `enc:${t}`, decryptToken: (t: string) => t }))
const step = async (name: string, value?: unknown) => {
  g.steps.push(name)
  if (g.failOn === name) throw new Error(`falhou em ${name}`)
  return value
}
vi.mock('@/lib/meta/embedded-signup', () => ({
  isEmbeddedSignupConfigured: () => true,
  exchangeEmbeddedSignupCode: () => step('exchange', 'tok'),
  subscribeAppToWaba: () => step('subscribe'),
  unsubscribeAppFromWaba: () => step('unsubscribe'),
  registerPhoneNumber: () => step('register'),
  fetchPhoneNumberInfo: () => step('info', { displayPhoneNumber: '+55 71 3000-0000', verifiedName: 'MedScale' }),
  generatePin: () => '654321',
}))
vi.mock('@/lib/meta/whatsapp-templates', () => ({
  ensureWhatsAppTemplates: async (_w: string, _t: string, list: { name: string }[]) => {
    g.steps.push(`templates:${list.length}`)
    return g.templates
  },
}))
vi.mock('@/lib/sales/connection', () => ({
  invalidateSalesConnectionCache: g.invalidate,
  getSalesConnection: async () => ({ wabaId: 'waba-1', phoneNumberId: 'pn-1', token: 'tok' }),
}))
vi.mock('@sentry/nextjs', () => ({ captureException: vi.fn(), captureMessage: vi.fn() }))

import { POST, DELETE } from '@/app/api/admin/sales/whatsapp/connect/route'

const req = () =>
  new NextRequest('http://localhost/api/admin/sales/whatsapp/connect', {
    method: 'POST',
    body: JSON.stringify({ code: 'c', waba_id: 'waba-1', phone_number_id: 'pn-1' }),
  })

beforeEach(() => {
  g.isAdmin = true
  g.steps = []
  g.failOn = null
  g.templates = { created: ['a', 'b', 'c'], existing: [], failed: [] }
  g.invalidate.mockClear()
  g.supabase = createSupabaseMock({ bot_config: { select: { data: null } } })
})

describe('POST connect', () => {
  it('recusa quem não é admin', async () => {
    g.isAdmin = false
    expect((await POST(req())).status).toBe(403)
    expect(g.steps).toEqual([])
  })

  it('faz os passos da Meta, grava a conexão e cria os templates comerciais', async () => {
    const res = await POST(req())
    expect(res.status).toBe(200)
    expect(g.steps).toEqual(['exchange', 'subscribe', 'register', 'info', 'templates:3'])
    const upsert = g.supabase.callsTo('sales_whatsapp_connection', 'upsert')[0]
    expect(upsert.payload).toMatchObject({
      singleton: true, waba_id: 'waba-1', phone_number_id: 'pn-1', meta_token: 'enc:tok',
      whatsapp_pin: 'enc:654321', display_phone_number: '+55 71 3000-0000', connected_by: 'admin-1',
    })
    const seeded = g.supabase.callsTo('sales_whatsapp_connection', 'update')[0]
    expect(seeded.payload).toHaveProperty('templates_seeded_at')
    expect(g.invalidate).toHaveBeenCalled()
  })

  it('não marca templates como criados se algum falhou', async () => {
    g.templates = { created: [], existing: [], failed: [{ name: 'x', error: 'y' }] }
    expect((await POST(req())).status).toBe(200)
    expect(g.supabase.callsTo('sales_whatsapp_connection', 'update')).toHaveLength(0)
  })

  it('recusa número que já é de uma clínica, sem gravar', async () => {
    g.supabase = createSupabaseMock({ bot_config: { select: { data: { account_id: 'acc' } } } })
    expect((await POST(req())).status).toBe(409)
    expect(g.supabase.callsTo('sales_whatsapp_connection', 'upsert')).toHaveLength(0)
  })

  it('falha da Meta não grava nada', async () => {
    g.failOn = 'register'
    expect((await POST(req())).status).toBe(400)
    expect(g.supabase.callsTo('sales_whatsapp_connection', 'upsert')).toHaveLength(0)
  })
})

describe('DELETE connect', () => {
  it('apaga só a conexão e invalida o cache', async () => {
    expect((await DELETE()).status).toBe(200)
    expect(g.supabase.callsTo('sales_whatsapp_connection', 'delete')).toHaveLength(1)
    expect(g.supabase.callsTo('sales_leads')).toHaveLength(0)
    expect(g.supabase.callsTo('sales_messages')).toHaveLength(0)
    expect(g.invalidate).toHaveBeenCalled()
  })
})
```

- [ ] **Step 2: Rodar e ver falhar**

Run: `npx vitest run tests/sales/connect-route.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implementar a rota de conexão**

`app/api/admin/sales/whatsapp/connect/route.ts`:

```ts
import { NextRequest, NextResponse } from 'next/server'
import * as Sentry from '@sentry/nextjs'
import { createAdminClient } from '@/lib/supabase/server'
import { requireMedscaleAdmin } from '@/lib/admin/require-admin'
import { encryptToken } from '@/lib/crypto'
import {
  exchangeEmbeddedSignupCode,
  fetchPhoneNumberInfo,
  generatePin,
  isEmbeddedSignupConfigured,
  registerPhoneNumber,
  subscribeAppToWaba,
  unsubscribeAppFromWaba,
} from '@/lib/meta/embedded-signup'
import { ensureWhatsAppTemplates } from '@/lib/meta/whatsapp-templates'
import { SALES_TEMPLATES } from '@/lib/sales/templates'
import { getSalesConnection, invalidateSalesConnectionCache } from '@/lib/sales/connection'

// Conecta o número comercial (sem coexistência: registro com PIN). Nada é
// gravado antes de todos os passos da Meta darem certo.
export async function POST(req: NextRequest) {
  const auth = await requireMedscaleAdmin()
  if ('error' in auth) return auth.error

  if (!isEmbeddedSignupConfigured()) {
    return NextResponse.json({ error: 'Integração do WhatsApp ainda não liberada pela Meta.' }, { status: 503 })
  }

  const body = await req.json().catch(() => ({}))
  const { code, waba_id, phone_number_id } = body as { code?: string; waba_id?: string; phone_number_id?: string }
  if (!code || !waba_id || !phone_number_id) {
    return NextResponse.json({ error: 'code, waba_id e phone_number_id são obrigatórios' }, { status: 400 })
  }

  const admin = createAdminClient()
  const { data: clinic } = await admin.from('bot_config').select('account_id').eq('phone_number_id', phone_number_id).maybeSingle()
  if (clinic) {
    return NextResponse.json({ error: 'Este número já está conectado à Clara de uma clínica.' }, { status: 409 })
  }

  const pin = generatePin()
  let token: string
  let info: { displayPhoneNumber: string | null; verifiedName: string | null }
  try {
    token = await exchangeEmbeddedSignupCode(code)
    await subscribeAppToWaba(waba_id, token)
    await registerPhoneNumber(phone_number_id, pin, token)
    info = await fetchPhoneNumberInfo(phone_number_id, token)
  } catch (err) {
    Sentry.captureException(err, { tags: { area: 'sales', flow: 'connect' } })
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Falha ao conectar com a Meta.' }, { status: 400 })
  }

  const { error } = await admin.from('sales_whatsapp_connection').upsert(
    {
      singleton: true,
      waba_id,
      phone_number_id,
      meta_token: encryptToken(token),
      whatsapp_pin: encryptToken(pin),
      display_phone_number: info.displayPhoneNumber,
      verified_name: info.verifiedName,
      templates_seeded_at: null,
      connected_at: new Date().toISOString(),
      connected_by: auth.user.id,
    },
    { onConflict: 'singleton' }
  )
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  invalidateSalesConnectionCache()

  const templates = await ensureWhatsAppTemplates(waba_id, token, SALES_TEMPLATES)
  if (templates.failed.length === 0) {
    await admin.from('sales_whatsapp_connection').update({ templates_seeded_at: new Date().toISOString() }).eq('singleton', true)
  } else {
    Sentry.captureMessage('Falha ao criar templates comerciais', {
      level: 'warning',
      tags: { area: 'sales', flow: 'connect' },
      extra: { waba_id, failed: templates.failed },
    })
  }

  return NextResponse.json({ ok: true, whatsappNumber: info.displayPhoneNumber })
}

// Desconecta: apaga só a conexão; leads e histórico ficam.
export async function DELETE() {
  const auth = await requireMedscaleAdmin()
  if ('error' in auth) return auth.error

  const conn = await getSalesConnection()
  if (conn) {
    await unsubscribeAppFromWaba(conn.wabaId, conn.token).catch((err) =>
      Sentry.captureException(err, { tags: { area: 'sales', flow: 'disconnect' } })
    )
  }
  const { error } = await createAdminClient().from('sales_whatsapp_connection').delete().eq('singleton', true)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  invalidateSalesConnectionCache()
  return NextResponse.json({ ok: true })
}
```

- [ ] **Step 4: Implementar "Recriar templates"**

`app/api/admin/sales/whatsapp/templates/route.ts`:

```ts
import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/server'
import { requireMedscaleAdmin } from '@/lib/admin/require-admin'
import { ensureWhatsAppTemplates } from '@/lib/meta/whatsapp-templates'
import { SALES_TEMPLATES } from '@/lib/sales/templates'
import { getSalesConnection } from '@/lib/sales/connection'
import { clearTemplateCache } from '@/lib/sales/meta'

export async function POST() {
  const auth = await requireMedscaleAdmin()
  if ('error' in auth) return auth.error

  const conn = await getSalesConnection()
  if (!conn) return NextResponse.json({ error: 'Número não conectado.' }, { status: 409 })

  const result = await ensureWhatsAppTemplates(conn.wabaId, conn.token, SALES_TEMPLATES)
  clearTemplateCache()
  if (result.failed.length === 0) {
    await createAdminClient()
      .from('sales_whatsapp_connection')
      .update({ templates_seeded_at: new Date().toISOString() })
      .eq('singleton', true)
  }
  return NextResponse.json({ ok: result.failed.length === 0, failed: result.failed })
}
```

- [ ] **Step 5: Rodar e ver passar**

Run: `npx vitest run tests/sales/connect-route.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add app/api/admin/sales/whatsapp tests/sales/connect-route.test.ts
git commit -m "feat(admin): conectar e desconectar o número comercial

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 10: Núcleo de envio e rotas (mensagem, retry, nova conversa, upload, templates, mídia)

**Files:**
- Create: `lib/sales/outbound.ts`
- Create: `app/api/admin/sales/messages/route.ts`
- Create: `app/api/admin/sales/messages/[id]/retry/route.ts`
- Create: `app/api/admin/sales/conversations/route.ts`
- Create: `app/api/admin/sales/uploads/route.ts`
- Create: `app/api/admin/sales/templates/route.ts`
- Create: `app/api/admin/sales/media/[id]/route.ts`
- Test: `tests/sales/outbound.test.ts`, `tests/sales/routes.test.ts`

**Interfaces:**
- Consumes: Tasks 2–5 (`SALES_MEDIA_BUCKET` vem de `lib/sales/rules.ts`), `requireMedscaleAdmin`, `MetaApiError`.
- Produces:
  - `type OutboundRequest = { type: 'text'; body: string } | { type: 'template'; templateName: string; language: string; variables: string[] } | { type: 'media'; mediaPath: string; mime: string; filename: string | null; caption: string | null }`
  - `type SendResult = { ok: true; messageId: string } | { ok: false; status: number; error: string; tokenExpired?: boolean; messageId?: string }`
  - `sendFromPanel(p: { leadId: string; request: OutboundRequest; userId: string; now?: Date }): Promise<SendResult>`
  - `retrySend(p: { messageId: string; userId: string; now?: Date }): Promise<SendResult>`
  - `parseOutboundRequest(body: unknown): OutboundRequest | null`
  - Rotas:
    - `POST /api/admin/sales/messages` `{ leadId, ...OutboundRequest }`
    - `POST /api/admin/sales/messages/[id]/retry`
    - `POST /api/admin/sales/conversations` `{ phone, templateName, language, variables }` → `{ ok, leadId }`
    - `POST /api/admin/sales/uploads` `{ leadId, filename, mime, size }` → `{ path, token }` (URL assinada de upload)
    - `GET /api/admin/sales/templates` → `{ templates: PanelTemplate[] }`
    - `GET /api/admin/sales/media/[id]` → 302 para URL assinada (5 min)

- [ ] **Step 1: Teste do núcleo**

`tests/sales/outbound.test.ts`:

```ts
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createSupabaseMock, filterValue, type SupabaseMock } from '../helpers/supabase-mock'
import { MetaApiError } from '@/lib/meta/graph'

const g = vi.hoisted(() => ({
  supabase: null as unknown as SupabaseMock,
  conn: { wabaId: 'waba', phoneNumberId: 'pn', token: 'tok' } as Record<string, string> | null,
  sendText: vi.fn(),
  sendTemplate: vi.fn(),
  upload: vi.fn(),
  sendMedia: vi.fn(),
}))
vi.mock('@/lib/supabase/server', () => ({ createAdminClient: () => g.supabase.client }))
vi.mock('@/lib/sales/connection', () => ({ getSalesConnection: async () => g.conn }))
vi.mock('@/lib/sales/meta', () => ({
  sendSalesText: g.sendText,
  sendSalesTemplate: g.sendTemplate,
  uploadSalesMedia: g.upload,
  sendSalesMedia: g.sendMedia,
  listApprovedTemplates: async () => [
    { name: 'medscale_retomar_conversa', language: 'pt_BR', category: 'MARKETING', body: 'Oi, {{1}}!', variableCount: 1, supported: true, reason: null },
    { name: 'com_midia', language: 'pt_BR', category: 'MARKETING', body: 'x', variableCount: 0, supported: false, reason: 'cabeçalho com mídia' },
  ],
}))

import { sendFromPanel, retrySend, parseOutboundRequest } from '@/lib/sales/outbound'

const now = new Date('2026-11-28T12:00:00Z')
const openLead = { id: 'l1', phone: '5571999990000', last_inbound_at: '2026-11-28T10:00:00Z' }
const closedLead = { ...openLead, last_inbound_at: '2026-11-26T10:00:00Z' }

function mock(lead: Record<string, unknown> | null, extra: Record<string, unknown> = {}) {
  g.supabase = createSupabaseMock({
    sales_leads: { select: { data: lead } },
    sales_messages: { insert: { data: { id: 'm1' } } },
    ...extra,
  })
}

beforeEach(() => {
  g.conn = { wabaId: 'waba', phoneNumberId: 'pn', token: 'tok' }
  for (const f of [g.sendText, g.sendTemplate, g.upload, g.sendMedia]) f.mockReset()
  mock(openLead)
})

describe('parseOutboundRequest', () => {
  it('valida o formato', () => {
    expect(parseOutboundRequest({ type: 'text', body: '  oi ' })).toEqual({ type: 'text', body: 'oi' })
    expect(parseOutboundRequest({ type: 'text', body: '   ' })).toBeNull()
    expect(parseOutboundRequest({ type: 'template', templateName: 't', language: 'pt_BR', variables: ['a'] }))
      .toEqual({ type: 'template', templateName: 't', language: 'pt_BR', variables: ['a'] })
    expect(parseOutboundRequest({ type: 'media', mediaPath: 'l1/x.pdf', mime: 'application/pdf' }))
      .toEqual({ type: 'media', mediaPath: 'l1/x.pdf', mime: 'application/pdf', filename: null, caption: null })
    expect(parseOutboundRequest({ type: 'outra' })).toBeNull()
  })
})

describe('sendFromPanel', () => {
  it('texto com janela aberta: grava enviando, envia e marca enviada', async () => {
    g.sendText.mockResolvedValue('wamid.1')
    const r = await sendFromPanel({ leadId: 'l1', request: { type: 'text', body: 'oi' }, userId: 'u1', now })
    expect(r).toEqual({ ok: true, messageId: 'm1' })
    expect(g.supabase.callsTo('sales_messages', 'insert')[0].payload).toMatchObject({
      lead_id: 'l1', direction: 'out', type: 'text', body: 'oi', status: 'enviando', sent_by: 'u1',
    })
    expect(g.sendText).toHaveBeenCalledWith({ phoneNumberId: 'pn', token: 'tok', to: '5571999990000', body: 'oi' })
    const upd = g.supabase.callsTo('sales_messages', 'update')[0]
    expect(upd.payload).toEqual({ whatsapp_id: 'wamid.1', status: 'enviada', error: null })
    expect(g.supabase.callsTo('sales_leads', 'update')[0].payload).toMatchObject({ last_message_preview: 'oi' })
  })

  it('texto com janela fechada é recusado sem chamar a Meta', async () => {
    mock(closedLead)
    const r = await sendFromPanel({ leadId: 'l1', request: { type: 'text', body: 'oi' }, userId: 'u1', now })
    expect(r).toMatchObject({ ok: false, status: 422 })
    expect(g.sendText).not.toHaveBeenCalled()
    expect(g.supabase.callsTo('sales_messages', 'insert')).toHaveLength(0)
  })

  it('template com janela fechada é aceito e grava o texto renderizado', async () => {
    mock(closedLead)
    g.sendTemplate.mockResolvedValue('wamid.2')
    const r = await sendFromPanel({
      leadId: 'l1', userId: 'u1', now,
      request: { type: 'template', templateName: 'medscale_retomar_conversa', language: 'pt_BR', variables: ['Ana'] },
    })
    expect(r.ok).toBe(true)
    expect(g.supabase.callsTo('sales_messages', 'insert')[0].payload).toMatchObject({
      type: 'template', body: 'Oi, Ana!', template_name: 'medscale_retomar_conversa', template_language: 'pt_BR', template_variables: ['Ana'],
    })
  })

  it('template inexistente, sem suporte ou com variável faltando é recusado', async () => {
    const base = { leadId: 'l1', userId: 'u1', now }
    expect(await sendFromPanel({ ...base, request: { type: 'template', templateName: 'nao_existe', language: 'pt_BR', variables: [] } })).toMatchObject({ ok: false, status: 400 })
    expect(await sendFromPanel({ ...base, request: { type: 'template', templateName: 'com_midia', language: 'pt_BR', variables: [] } })).toMatchObject({ ok: false, status: 400 })
    expect(await sendFromPanel({ ...base, request: { type: 'template', templateName: 'medscale_retomar_conversa', language: 'pt_BR', variables: [' '] } })).toMatchObject({ ok: false, status: 400 })
  })

  it('mídia: baixa do bucket, sobe para a Meta e envia', async () => {
    const blob = new Blob([new Uint8Array(10)], { type: 'application/pdf' })
    g.supabase.storage.download.mockResolvedValue({ data: blob, error: null })
    g.upload.mockResolvedValue('media-1')
    g.sendMedia.mockResolvedValue('wamid.3')
    const r = await sendFromPanel({
      leadId: 'l1', userId: 'u1', now,
      request: { type: 'media', mediaPath: 'l1/abc.pdf', mime: 'application/pdf', filename: 'proposta.pdf', caption: 'Segue' },
    })
    expect(r.ok).toBe(true)
    expect(g.sendMedia).toHaveBeenCalledWith(expect.objectContaining({ kind: 'document', mediaId: 'media-1', filename: 'proposta.pdf', caption: 'Segue' }))
    expect(g.supabase.callsTo('sales_messages', 'insert')[0].payload).toMatchObject({ type: 'document', media_path: 'l1/abc.pdf' })
  })

  it('mídia de outro lead ou acima do limite é recusada', async () => {
    const other = await sendFromPanel({ leadId: 'l1', userId: 'u1', now, request: { type: 'media', mediaPath: 'l2/x.pdf', mime: 'application/pdf', filename: null, caption: null } })
    expect(other).toMatchObject({ ok: false, status: 400 })
    g.supabase.storage.download.mockResolvedValue({ data: new Blob([new Uint8Array(6 * 1024 * 1024)]), error: null })
    const big = await sendFromPanel({ leadId: 'l1', userId: 'u1', now, request: { type: 'media', mediaPath: 'l1/x.png', mime: 'image/png', filename: null, caption: null } })
    expect(big).toMatchObject({ ok: false, status: 400 })
  })

  it('erro da Meta marca falhou e avisa token expirado', async () => {
    g.sendText.mockRejectedValue(new MetaApiError('Session expired', 190, null, 401))
    const r = await sendFromPanel({ leadId: 'l1', request: { type: 'text', body: 'oi' }, userId: 'u1', now })
    expect(r).toMatchObject({ ok: false, status: 502, tokenExpired: true, messageId: 'm1' })
    expect(g.supabase.callsTo('sales_messages', 'update')[0].payload).toEqual({ status: 'falhou', error: 'Session expired' })
  })

  it('sem número conectado devolve 409', async () => {
    g.conn = null
    expect(await sendFromPanel({ leadId: 'l1', request: { type: 'text', body: 'oi' }, userId: 'u1', now })).toMatchObject({ ok: false, status: 409 })
  })
})

describe('retrySend', () => {
  it('reenvia a mesma linha que falhou', async () => {
    g.supabase = createSupabaseMock({
      sales_messages: { select: { data: { id: 'm9', lead_id: 'l1', direction: 'out', status: 'falhou', type: 'text', body: 'oi' } } },
      sales_leads: { select: { data: openLead } },
    })
    g.sendText.mockResolvedValue('wamid.9')
    const r = await retrySend({ messageId: 'm9', userId: 'u1', now })
    expect(r).toEqual({ ok: true, messageId: 'm9' })
    expect(g.supabase.callsTo('sales_messages', 'insert')).toHaveLength(0)
    const updates = g.supabase.callsTo('sales_messages', 'update')
    expect(updates[0].payload).toEqual({ status: 'enviando', error: null, sent_by: 'u1' })
    expect(filterValue(updates[1], 'eq', 'id')).toBe('m9')
  })

  it('não reenvia mensagem que não falhou', async () => {
    g.supabase = createSupabaseMock({ sales_messages: { select: { data: { id: 'm9', lead_id: 'l1', direction: 'out', status: 'lida', type: 'text', body: 'oi' } } } })
    expect(await retrySend({ messageId: 'm9', userId: 'u1', now })).toMatchObject({ ok: false, status: 409 })
  })
})
```

- [ ] **Step 2: Rodar e ver falhar**

Run: `npx vitest run tests/sales/outbound.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implementar o núcleo**

`lib/sales/outbound.ts`:

```ts
import { createAdminClient } from '@/lib/supabase/server'
import { MetaApiError } from '@/lib/meta/graph'
import type { SalesMessageType } from '@/types/database'
import { getSalesConnection, type SalesConnection } from './connection'
import { listApprovedTemplates, sendSalesMedia, sendSalesTemplate, sendSalesText, uploadSalesMedia } from './meta'
import { isWindowOpen, messagePreview, validateOutboundMedia, baseMime, SALES_MEDIA_BUCKET } from './rules'
import { renderTemplate } from './templates'

// Único caminho de envio do painel (mensagem nova, retry e nova conversa).
// Regras que valem no servidor, não só na tela: janela de 24h, template
// aprovado e suportado, mídia do próprio lead e dentro do limite.

export type OutboundRequest =
  | { type: 'text'; body: string }
  | { type: 'template'; templateName: string; language: string; variables: string[] }
  | { type: 'media'; mediaPath: string; mime: string; filename: string | null; caption: string | null }

export type SendResult =
  | { ok: true; messageId: string }
  | { ok: false; status: number; error: string; tokenExpired?: boolean; messageId?: string }

const str = (v: unknown) => (typeof v === 'string' ? v : null)

export function parseOutboundRequest(body: unknown): OutboundRequest | null {
  const b = (body ?? {}) as Record<string, unknown>
  if (b.type === 'text') {
    const text = str(b.body)?.trim()
    return text ? { type: 'text', body: text } : null
  }
  if (b.type === 'template') {
    const templateName = str(b.templateName)
    const language = str(b.language)
    const variables = Array.isArray(b.variables) ? b.variables.map((v) => String(v)) : []
    return templateName && language ? { type: 'template', templateName, language, variables } : null
  }
  if (b.type === 'media') {
    const mediaPath = str(b.mediaPath)
    const mime = str(b.mime)
    if (!mediaPath || !mime) return null
    return { type: 'media', mediaPath, mime, filename: str(b.filename), caption: str(b.caption)?.trim() || null }
  }
  return null
}

type Prepared = {
  row: { type: SalesMessageType; body: string | null; media_path?: string; media_mime?: string; media_filename?: string | null; template_name?: string; template_language?: string; template_variables?: string[] }
  send: (conn: SalesConnection, to: string) => Promise<string>
}

const fail = (status: number, error: string, extra: Partial<Extract<SendResult, { ok: false }>> = {}): SendResult => ({ ok: false, status, error, ...extra })

async function prepare(conn: SalesConnection, leadId: string, request: OutboundRequest): Promise<Prepared | SendResult> {
  if (request.type === 'text') {
    return {
      row: { type: 'text', body: request.body },
      send: (c, to) => sendSalesText({ phoneNumberId: c.phoneNumberId, token: c.token, to, body: request.body }),
    }
  }

  if (request.type === 'template') {
    const templates = await listApprovedTemplates(conn.wabaId, conn.token)
    const t = templates.find((x) => x.name === request.templateName && x.language === request.language)
    if (!t) return fail(400, 'Template não encontrado entre os aprovados.')
    if (!t.supported) return fail(400, `Template ainda não suportado (${t.reason}).`)
    const variables = request.variables.slice(0, t.variableCount).map((v) => v.trim())
    if (variables.length < t.variableCount || variables.some((v) => !v)) return fail(400, 'Preencha todas as variáveis do template.')
    return {
      row: {
        type: 'template',
        body: renderTemplate(t.body, variables),
        template_name: t.name,
        template_language: t.language,
        template_variables: variables,
      },
      send: (c, to) => sendSalesTemplate({ phoneNumberId: c.phoneNumberId, token: c.token, to, name: t.name, language: t.language, variables }),
    }
  }

  if (!request.mediaPath.startsWith(`${leadId}/`)) return fail(400, 'Arquivo inválido para esta conversa.')
  const supabase = createAdminClient()
  const { data: blob, error } = await supabase.storage.from(SALES_MEDIA_BUCKET).download(request.mediaPath)
  if (error || !blob) return fail(400, 'Arquivo não encontrado. Envie de novo.')
  const mime = baseMime(request.mime) ?? request.mime
  const check = validateOutboundMedia(mime, blob.size)
  if (!check.ok) return fail(400, check.error)
  const bytes = await blob.arrayBuffer()
  const filename = request.filename ?? request.mediaPath.split('/').pop() ?? 'arquivo'
  return {
    row: { type: check.kind, body: request.caption, media_path: request.mediaPath, media_mime: mime, media_filename: request.filename },
    send: async (c, to) => {
      const mediaId = await uploadSalesMedia({ phoneNumberId: c.phoneNumberId, token: c.token, bytes, mime, filename })
      return sendSalesMedia({ phoneNumberId: c.phoneNumberId, token: c.token, to, kind: check.kind, mediaId, caption: request.caption, filename: request.filename })
    },
  }
}

async function deliver(p: { conn: SalesConnection; leadId: string; phone: string; messageId: string; prepared: Prepared; now: Date }): Promise<SendResult> {
  const supabase = createAdminClient()
  try {
    const whatsappId = await p.prepared.send(p.conn, p.phone)
    await supabase.from('sales_messages').update({ whatsapp_id: whatsappId, status: 'enviada', error: null }).eq('id', p.messageId)
    await supabase
      .from('sales_leads')
      .update({ last_message_at: p.now.toISOString(), last_message_preview: messagePreview(p.prepared.row.type, p.prepared.row.body) })
      .eq('id', p.leadId)
    return { ok: true, messageId: p.messageId }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Falha no envio.'
    await supabase.from('sales_messages').update({ status: 'falhou', error: message }).eq('id', p.messageId)
    return fail(502, message, { tokenExpired: err instanceof MetaApiError && err.isTokenExpired, messageId: p.messageId })
  }
}

async function loadLead(leadId: string) {
  const { data } = await createAdminClient().from('sales_leads').select('id, phone, last_inbound_at').eq('id', leadId).maybeSingle()
  return data
}

export async function sendFromPanel(p: { leadId: string; request: OutboundRequest; userId: string; now?: Date }): Promise<SendResult> {
  const now = p.now ?? new Date()
  const conn = await getSalesConnection()
  if (!conn) return fail(409, 'O número comercial não está conectado.')

  const lead = await loadLead(p.leadId)
  if (!lead) return fail(404, 'Conversa não encontrada.')
  if (p.request.type !== 'template' && !isWindowOpen(lead.last_inbound_at, now)) {
    return fail(422, 'A janela de 24h fechou. Envie um template.')
  }

  const prepared = await prepare(conn, lead.id, p.request)
  if ('ok' in prepared) return prepared

  const { data: inserted, error } = await createAdminClient()
    .from('sales_messages')
    .insert({ lead_id: lead.id, direction: 'out', status: 'enviando', sent_by: p.userId, created_at: now.toISOString(), ...prepared.row })
    .select('id')
    .single()
  if (error || !inserted) return fail(500, error?.message ?? 'Falha ao gravar a mensagem.')

  return deliver({ conn, leadId: lead.id, phone: lead.phone, messageId: inserted.id, prepared, now })
}

export async function retrySend(p: { messageId: string; userId: string; now?: Date }): Promise<SendResult> {
  const now = p.now ?? new Date()
  const supabase = createAdminClient()
  const { data: msg } = await supabase
    .from('sales_messages')
    .select('id, lead_id, direction, status, type, body, media_path, media_mime, media_filename, template_name, template_language, template_variables')
    .eq('id', p.messageId)
    .maybeSingle()
  if (!msg || msg.direction !== 'out') return fail(404, 'Mensagem não encontrada.')
  if (msg.status !== 'falhou') return fail(409, 'Só dá para reenviar mensagem que falhou.')

  const request: OutboundRequest | null =
    msg.type === 'text'
      ? { type: 'text', body: msg.body ?? '' }
      : msg.type === 'template'
        ? { type: 'template', templateName: msg.template_name ?? '', language: msg.template_language ?? 'pt_BR', variables: msg.template_variables ?? [] }
        : msg.media_path
          ? { type: 'media', mediaPath: msg.media_path, mime: msg.media_mime ?? '', filename: msg.media_filename, caption: msg.body }
          : null
  if (!request) return fail(400, 'Não dá para reenviar esta mensagem.')

  const conn = await getSalesConnection()
  if (!conn) return fail(409, 'O número comercial não está conectado.')
  const lead = await loadLead(msg.lead_id)
  if (!lead) return fail(404, 'Conversa não encontrada.')
  if (request.type !== 'template' && !isWindowOpen(lead.last_inbound_at, now)) {
    return fail(422, 'A janela de 24h fechou. Envie um template.')
  }
  const prepared = await prepare(conn, lead.id, request)
  if ('ok' in prepared) return prepared

  await supabase.from('sales_messages').update({ status: 'enviando', error: null, sent_by: p.userId }).eq('id', msg.id)
  return deliver({ conn, leadId: lead.id, phone: lead.phone, messageId: msg.id, prepared, now })
}
```

- [ ] **Step 4: Rodar e ver passar**

Run: `npx vitest run tests/sales/outbound.test.ts`
Expected: PASS.

- [ ] **Step 5: Teste das rotas**

`tests/sales/routes.test.ts`:

```ts
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'
import { createSupabaseMock, type SupabaseMock } from '../helpers/supabase-mock'

const g = vi.hoisted(() => ({
  supabase: null as unknown as SupabaseMock,
  isAdmin: true,
  send: vi.fn(),
  retry: vi.fn(),
}))
vi.mock('@/lib/supabase/server', () => ({ createAdminClient: () => g.supabase.client, createClient: async () => g.supabase.client }))
vi.mock('@/lib/admin/require-admin', () => ({
  requireMedscaleAdmin: async () =>
    g.isAdmin ? { supabase: g.supabase.client, user: { id: 'u1' } } : { error: NextResponse.json({ error: 'Acesso negado' }, { status: 403 }) },
}))
vi.mock('@/lib/sales/outbound', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/sales/outbound')>()
  return { ...actual, sendFromPanel: g.send, retrySend: g.retry }
})
vi.mock('@/lib/sales/connection', () => ({ getSalesConnection: async () => ({ wabaId: 'w', token: 't' }) }))
vi.mock('@/lib/sales/meta', () => ({ listApprovedTemplates: async () => [{ name: 't' }] }))

import { POST as postMessage } from '@/app/api/admin/sales/messages/route'
import { POST as postConversation } from '@/app/api/admin/sales/conversations/route'
import { POST as postUpload } from '@/app/api/admin/sales/uploads/route'
import { GET as getMedia } from '@/app/api/admin/sales/media/[id]/route'

const json = (url: string, body: unknown) => new NextRequest(url, { method: 'POST', body: JSON.stringify(body) })

beforeEach(() => {
  g.isAdmin = true
  g.send.mockReset()
  g.retry.mockReset()
  g.supabase = createSupabaseMock()
})

describe('POST /messages', () => {
  it('recusa quem não é admin', async () => {
    g.isAdmin = false
    expect((await postMessage(json('http://x/api/admin/sales/messages', { leadId: 'l1', type: 'text', body: 'oi' }))).status).toBe(403)
  })
  it('recusa corpo inválido', async () => {
    expect((await postMessage(json('http://x', { leadId: 'l1', type: 'text', body: ' ' }))).status).toBe(400)
  })
  it('repassa o status do núcleo', async () => {
    g.send.mockResolvedValue({ ok: false, status: 422, error: 'janela' })
    const res = await postMessage(json('http://x', { leadId: 'l1', type: 'text', body: 'oi' }))
    expect(res.status).toBe(422)
    expect(g.send).toHaveBeenCalledWith({ leadId: 'l1', request: { type: 'text', body: 'oi' }, userId: 'u1' })
  })
})

describe('POST /conversations', () => {
  it('normaliza o telefone, cria o lead e manda o template', async () => {
    g.supabase = createSupabaseMock({ sales_leads: { upsert: { data: { id: 'l9' } } } })
    g.send.mockResolvedValue({ ok: true, messageId: 'm1' })
    const res = await postConversation(json('http://x', { phone: '(71) 99999-0000', templateName: 't', language: 'pt_BR', variables: ['Ana'] }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true, leadId: 'l9' })
    const upsert = g.supabase.callsTo('sales_leads', 'upsert')[0]
    expect(upsert.payload).toEqual({ phone: '5571999990000' })
    expect(g.send).toHaveBeenCalledWith(expect.objectContaining({ leadId: 'l9', request: expect.objectContaining({ type: 'template' }) }))
  })
  it('recusa telefone inválido', async () => {
    expect((await postConversation(json('http://x', { phone: '123', templateName: 't', language: 'pt_BR', variables: [] }))).status).toBe(400)
  })
})

describe('POST /uploads', () => {
  it('recusa formato e tamanho fora da regra', async () => {
    expect((await postUpload(json('http://x', { leadId: 'l1', filename: 'a.webm', mime: 'audio/webm', size: 10 }))).status).toBe(400)
    expect((await postUpload(json('http://x', { leadId: 'l1', filename: 'a.png', mime: 'image/png', size: 6 * 1024 * 1024 }))).status).toBe(400)
  })
  it('gera URL assinada num caminho do lead', async () => {
    const res = await postUpload(json('http://x', { leadId: 'l1', filename: 'proposta.pdf', mime: 'application/pdf', size: 1000 }))
    expect(res.status).toBe(200)
    const path = g.supabase.storage.createSignedUploadUrl.mock.calls[0][0] as string
    expect(path).toMatch(/^l1\/[0-9a-f-]{36}\.pdf$/)
  })
})

describe('GET /media/[id]', () => {
  it('redireciona para URL assinada', async () => {
    g.supabase = createSupabaseMock({ sales_messages: { select: { data: { media_path: 'l1/m1.ogg' } } } })
    const res = await getMedia(new NextRequest('http://x'), { params: Promise.resolve({ id: 'm1' }) })
    expect(res.status).toBe(302)
    expect(g.supabase.storage.createSignedUrl).toHaveBeenCalledWith('l1/m1.ogg', 300)
  })
  it('404 sem mídia', async () => {
    g.supabase = createSupabaseMock({ sales_messages: { select: { data: { media_path: null } } } })
    expect((await getMedia(new NextRequest('http://x'), { params: Promise.resolve({ id: 'm1' }) })).status).toBe(404)
  })
})
```

- [ ] **Step 6: Rodar e ver falhar**

Run: `npx vitest run tests/sales/routes.test.ts`
Expected: FAIL (rotas não existem).

- [ ] **Step 7: Implementar as rotas**

`app/api/admin/sales/messages/route.ts`:

```ts
import { NextRequest, NextResponse } from 'next/server'
import { requireMedscaleAdmin } from '@/lib/admin/require-admin'
import { parseOutboundRequest, sendFromPanel } from '@/lib/sales/outbound'

export async function POST(req: NextRequest) {
  const auth = await requireMedscaleAdmin()
  if ('error' in auth) return auth.error

  const body = await req.json().catch(() => null)
  const leadId = typeof body?.leadId === 'string' ? body.leadId : null
  const request = parseOutboundRequest(body)
  if (!leadId || !request) return NextResponse.json({ error: 'Mensagem inválida.' }, { status: 400 })

  const result = await sendFromPanel({ leadId, request, userId: auth.user.id })
  return NextResponse.json(result, { status: result.ok ? 200 : result.status })
}
```

`app/api/admin/sales/messages/[id]/retry/route.ts`:

```ts
import { NextRequest, NextResponse } from 'next/server'
import { requireMedscaleAdmin } from '@/lib/admin/require-admin'
import { retrySend } from '@/lib/sales/outbound'

export async function POST(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireMedscaleAdmin()
  if ('error' in auth) return auth.error
  const { id } = await params
  const result = await retrySend({ messageId: id, userId: auth.user.id })
  return NextResponse.json(result, { status: result.ok ? 200 : result.status })
}
```

`app/api/admin/sales/conversations/route.ts`:

```ts
import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/server'
import { requireMedscaleAdmin } from '@/lib/admin/require-admin'
import { parseOutboundRequest, sendFromPanel } from '@/lib/sales/outbound'
import { normalizeLeadPhone } from '@/lib/sales/rules'

// Nova conversa: sempre começa por template (não há janela aberta).
export async function POST(req: NextRequest) {
  const auth = await requireMedscaleAdmin()
  if ('error' in auth) return auth.error

  const body = await req.json().catch(() => null)
  const phone = normalizeLeadPhone(String(body?.phone ?? ''))
  if (!phone) return NextResponse.json({ error: 'Telefone inválido.' }, { status: 400 })
  const request = parseOutboundRequest({ ...body, type: 'template' })
  if (!request) return NextResponse.json({ error: 'Escolha um template.' }, { status: 400 })

  const { data: lead, error } = await createAdminClient()
    .from('sales_leads')
    .upsert({ phone }, { onConflict: 'phone' })
    .select('id')
    .single()
  if (error || !lead) return NextResponse.json({ error: error?.message ?? 'Falha ao criar a conversa.' }, { status: 500 })

  const result = await sendFromPanel({ leadId: lead.id, request, userId: auth.user.id })
  if (!result.ok) return NextResponse.json({ ...result, leadId: lead.id }, { status: result.status })
  return NextResponse.json({ ok: true, leadId: lead.id })
}
```

`app/api/admin/sales/uploads/route.ts`:

```ts
import { NextRequest, NextResponse } from 'next/server'
import { randomUUID } from 'crypto'
import { createAdminClient } from '@/lib/supabase/server'
import { requireMedscaleAdmin } from '@/lib/admin/require-admin'
import { extensionForMime, SALES_MEDIA_BUCKET, validateOutboundMedia } from '@/lib/sales/rules'

// O arquivo vai do navegador direto para o bucket (a função da Vercel aceita
// ~4,5 MB de corpo; documento pode ter 100 MB). Aqui só validamos e assinamos.
export async function POST(req: NextRequest) {
  const auth = await requireMedscaleAdmin()
  if ('error' in auth) return auth.error

  const body = await req.json().catch(() => null)
  const leadId = typeof body?.leadId === 'string' ? body.leadId : null
  const mime = typeof body?.mime === 'string' ? body.mime : ''
  const size = Number(body?.size)
  if (!leadId || !Number.isFinite(size)) return NextResponse.json({ error: 'Arquivo inválido.' }, { status: 400 })

  const check = validateOutboundMedia(mime, size)
  if (!check.ok) return NextResponse.json({ error: check.error }, { status: 400 })

  const path = `${leadId}/${randomUUID()}.${extensionForMime(mime)}`
  const { data, error } = await createAdminClient().storage.from(SALES_MEDIA_BUCKET).createSignedUploadUrl(path)
  if (error || !data) return NextResponse.json({ error: error?.message ?? 'Falha ao preparar o envio.' }, { status: 500 })
  return NextResponse.json({ path, token: data.token })
}
```

`app/api/admin/sales/templates/route.ts`:

```ts
import { NextResponse } from 'next/server'
import { requireMedscaleAdmin } from '@/lib/admin/require-admin'
import { getSalesConnection } from '@/lib/sales/connection'
import { listApprovedTemplates } from '@/lib/sales/meta'

export async function GET() {
  const auth = await requireMedscaleAdmin()
  if ('error' in auth) return auth.error
  const conn = await getSalesConnection()
  if (!conn) return NextResponse.json({ error: 'Número não conectado.' }, { status: 409 })
  try {
    return NextResponse.json({ templates: await listApprovedTemplates(conn.wabaId, conn.token) })
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Falha ao listar templates.' }, { status: 502 })
  }
}
```

`app/api/admin/sales/media/[id]/route.ts`:

```ts
import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/server'
import { requireMedscaleAdmin } from '@/lib/admin/require-admin'
import { SALES_MEDIA_BUCKET } from '@/lib/sales/rules'

const TTL_SECONDS = 300

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireMedscaleAdmin()
  if ('error' in auth) return auth.error
  const { id } = await params

  const supabase = createAdminClient()
  const { data: msg } = await supabase.from('sales_messages').select('media_path').eq('id', id).maybeSingle()
  if (!msg?.media_path) return NextResponse.json({ error: 'Mídia indisponível.' }, { status: 404 })

  const { data, error } = await supabase.storage.from(SALES_MEDIA_BUCKET).createSignedUrl(msg.media_path, TTL_SECONDS)
  if (error || !data) return NextResponse.json({ error: 'Mídia indisponível.' }, { status: 404 })
  return NextResponse.redirect(data.signedUrl, 302)
}
```

- [ ] **Step 8: Rodar e ver passar**

Run: `npx vitest run tests/sales`
Expected: PASS.

- [ ] **Step 9: Commit**

```bash
git add lib/sales/outbound.ts app/api/admin/sales tests/sales/outbound.test.ts tests/sales/routes.test.ts
git commit -m "feat(admin): envio de texto, mídia e template pelo painel comercial

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 11: Inscrição de push e app do admin na tela de início

**Files:**
- Create: `app/api/admin/sales/push/route.ts`
- Modify: `lib/push/client.ts`
- Create: `public/admin.webmanifest`, `scripts/admin-icons.mjs`, `public/admin-icon-192.png`, `public/admin-icon-512.png`
- Modify: `app/(admin)/admin/layout.tsx`
- Test: `tests/sales/push-route.test.ts`

**Interfaces:**
- Produces:
  - `POST /api/admin/sales/push` `{ endpoint, keys: { p256dh, auth }, userAgent? }` → 201; `DELETE /api/admin/sales/push` `{ endpoint }` → 200.
  - `subscribeToPush(subscribePath?: string): Promise<void>` (padrão `/api/push/subscribe`)
  - `unsubscribeFromPush(unsubscribe?: { path: string; method: 'POST' | 'DELETE' }): Promise<void>` (padrão `{ path: '/api/push/unsubscribe', method: 'POST' }`)

- [ ] **Step 1: Teste da rota**

`tests/sales/push-route.test.ts`:

```ts
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'
import { createSupabaseMock, filterValue, type SupabaseMock } from '../helpers/supabase-mock'

const g = vi.hoisted(() => ({ supabase: null as unknown as SupabaseMock, isAdmin: true }))
vi.mock('@/lib/admin/require-admin', () => ({
  requireMedscaleAdmin: async () =>
    g.isAdmin ? { supabase: g.supabase.client, user: { id: 'u1' } } : { error: NextResponse.json({}, { status: 403 }) },
}))

import { POST, DELETE } from '@/app/api/admin/sales/push/route'

const req = (method: string, body: unknown) => new NextRequest('http://x/api/admin/sales/push', { method, body: JSON.stringify(body) })

beforeEach(() => {
  g.isAdmin = true
  g.supabase = createSupabaseMock()
})

describe('/api/admin/sales/push', () => {
  it('só admin', async () => {
    g.isAdmin = false
    expect((await POST(req('POST', {}))).status).toBe(403)
  })
  it('grava a inscrição do próprio usuário', async () => {
    const res = await POST(req('POST', { endpoint: 'https://push/e1', keys: { p256dh: 'p', auth: 'a' }, userAgent: 'iPhone' }))
    expect(res.status).toBe(201)
    const up = g.supabase.callsTo('sales_push_subscriptions', 'upsert')[0]
    expect(up.payload).toEqual({ user_id: 'u1', endpoint: 'https://push/e1', p256dh: 'p', auth: 'a', user_agent: 'iPhone' })
    expect(up.options).toEqual({ onConflict: 'endpoint' })
  })
  it('valida as chaves', async () => {
    expect((await POST(req('POST', { endpoint: 'e' }))).status).toBe(400)
  })
  it('remove a inscrição do próprio usuário', async () => {
    expect((await DELETE(req('DELETE', { endpoint: 'https://push/e1' }))).status).toBe(200)
    const del = g.supabase.callsTo('sales_push_subscriptions', 'delete')[0]
    expect(filterValue(del, 'eq', 'endpoint')).toBe('https://push/e1')
    expect(filterValue(del, 'eq', 'user_id')).toBe('u1')
  })
})
```

- [ ] **Step 2: Rodar e ver falhar**

Run: `npx vitest run tests/sales/push-route.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implementar a rota**

`app/api/admin/sales/push/route.ts`:

```ts
import { NextRequest, NextResponse } from 'next/server'
import { requireMedscaleAdmin } from '@/lib/admin/require-admin'

// Aparelhos dos sócios que recebem push das conversas comerciais. Tabela
// própria: push_subscriptions das clínicas exige workspace.
export async function POST(req: NextRequest) {
  const auth = await requireMedscaleAdmin()
  if ('error' in auth) return auth.error

  const body = await req.json().catch(() => null)
  const endpoint = body?.endpoint
  const p256dh = body?.keys?.p256dh
  const key = body?.keys?.auth
  if (typeof endpoint !== 'string' || typeof p256dh !== 'string' || typeof key !== 'string') {
    return NextResponse.json({ error: 'endpoint e keys (p256dh, auth) são obrigatórios' }, { status: 400 })
  }

  const { error } = await auth.supabase.from('sales_push_subscriptions').upsert(
    {
      user_id: auth.user.id,
      endpoint,
      p256dh,
      auth: key,
      user_agent: typeof body?.userAgent === 'string' ? body.userAgent.slice(0, 500) : null,
    },
    { onConflict: 'endpoint' }
  )
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true }, { status: 201 })
}

export async function DELETE(req: NextRequest) {
  const auth = await requireMedscaleAdmin()
  if ('error' in auth) return auth.error
  const body = await req.json().catch(() => null)
  if (typeof body?.endpoint !== 'string') return NextResponse.json({ error: 'endpoint é obrigatório' }, { status: 400 })
  await auth.supabase.from('sales_push_subscriptions').delete().eq('endpoint', body.endpoint).eq('user_id', auth.user.id)
  return NextResponse.json({ ok: true })
}
```

- [ ] **Step 4: Tornar o client de push configurável**

Em `lib/push/client.ts`:
- Assinatura: `export async function subscribeToPush(subscribePath = '/api/push/subscribe'): Promise<void>`, e trocar `fetch('/api/push/subscribe', ...)` por `fetch(subscribePath, ...)`.
- Assinatura: `export async function unsubscribeFromPush(unsubscribe: { path: string; method: 'POST' | 'DELETE' } = { path: '/api/push/unsubscribe', method: 'POST' }): Promise<void>`, e trocar o `fetch('/api/push/unsubscribe', { method: 'POST', ...` por `fetch(unsubscribe.path, { method: unsubscribe.method, ...`.

O `PushToggle` existente continua chamando sem argumentos.

- [ ] **Step 5: Rodar os testes de push existentes e o novo**

Run: `npx vitest run tests/sales/push-route.test.ts tests/realtime tests/bot`
Expected: PASS.

- [ ] **Step 6: Ícones quadrados para a tela de início**

`scripts/admin-icons.mjs`:

```js
// Gera os ícones quadrados do app do admin (tela de início do iPhone) a partir
// do logo. Uso: node scripts/admin-icons.mjs
import sharp from 'sharp'

for (const size of [192, 512]) {
  const logo = await sharp('public/logo-icon.png').resize({ width: Math.round(size * 0.7), fit: 'inside' }).toBuffer()
  await sharp({ create: { width: size, height: size, channels: 4, background: '#ffffff' } })
    .composite([{ input: logo, gravity: 'center' }])
    .png()
    .toFile(`public/admin-icon-${size}.png`)
}
```

Run: `node scripts/admin-icons.mjs`
Expected: cria `public/admin-icon-192.png` e `public/admin-icon-512.png`. Se `sharp` não estiver instalado (`Cannot find package 'sharp'`), rodar `npm i -D sharp@0.35.3` antes e incluir `package.json`/`package-lock.json` no commit.

- [ ] **Step 7: Manifest do admin**

`public/admin.webmanifest`:

```json
{
  "name": "MedScale Admin",
  "short_name": "MedScale",
  "start_url": "/admin/conversas",
  "scope": "/admin",
  "display": "standalone",
  "background_color": "#ffffff",
  "theme_color": "#0B1F3A",
  "icons": [
    { "src": "/admin-icon-192.png", "sizes": "192x192", "type": "image/png" },
    { "src": "/admin-icon-512.png", "sizes": "512x512", "type": "image/png" }
  ]
}
```

- [ ] **Step 8: Ligar o manifest só no layout do admin**

Antes de editar, ler na doc do Next instalada como `metadata.manifest` e `appleWebApp` funcionam por segmento: `grep -rl "appleWebApp" node_modules/next/dist/docs | head` e ler o arquivo de referência de `generateMetadata`. Depois, em `app/(admin)/admin/layout.tsx`:

```ts
import type { Metadata } from 'next'

// O app salvo na tela de início (push das conversas comerciais) é só do
// admin: o manifest não existe nas páginas das clínicas.
export const metadata: Metadata = {
  manifest: '/admin.webmanifest',
  appleWebApp: { capable: true, title: 'MedScale Admin', statusBarStyle: 'default' },
  icons: { apple: '/admin-icon-192.png' },
}
```

- [ ] **Step 9: Commit**

```bash
git add app/api/admin/sales/push lib/push/client.ts public/admin.webmanifest public/admin-icon-192.png public/admin-icon-512.png scripts/admin-icons.mjs "app/(admin)/admin/layout.tsx" tests/sales/push-route.test.ts
git commit -m "feat(admin): app do admin na tela de início e inscrição de push comercial

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 12: Item no menu com contador

**Files:**
- Modify: `lib/admin/nav-counts.ts`
- Modify: `components/admin/AdminNav.tsx`
- Test: o teste existente de `getNavCounts` (`grep -rl "getNavCounts" tests`), ou criar `tests/admin/nav-counts-sales.test.ts`

**Interfaces:**
- Produces: `AdminNavCounts.unreadConversations: number`.

- [ ] **Step 1: Teste**

Se já houver teste de `getNavCounts`, adicionar o caso nele. Senão, `tests/admin/nav-counts-sales.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { createSupabaseMock, filterValue } from '../helpers/supabase-mock'
import { getNavCounts } from '@/lib/admin/nav-counts'

describe('getNavCounts', () => {
  it('conta conversas comerciais com mensagem não lida', async () => {
    const mock = createSupabaseMock({ sales_leads: { select: { count: 3 } } })
    const counts = await getNavCounts(mock.client as never)
    expect(counts.unreadConversations).toBe(3)
    expect(filterValue(mock.callsTo('sales_leads', 'select')[0], 'gt', 'unread_count')).toBe(0)
  })
})
```

- [ ] **Step 2: Rodar e ver falhar**

Run: `npx vitest run tests/admin`
Expected: FAIL (`unreadConversations` undefined).

- [ ] **Step 3: Implementar**

Em `lib/admin/nav-counts.ts`: adicionar `unreadConversations: number` à interface; adicionar ao `Promise.all`:

```ts
    supabase.from('sales_leads').select('id', { count: 'exact', head: true }).gt('unread_count', 0),
```

desestruturar como `salesRes` e devolver `unreadConversations: salesRes.count ?? 0`.

Em `components/admin/AdminNav.tsx`: importar `MessagesSquare` do `lucide-react`; incluir `{ label: 'Conversas', href: '/admin/conversas', icon: MessagesSquare }` depois de `Tarefas`; em `countLabel`:

```ts
  if (item.href === '/admin/conversas' && counts.unreadConversations > 0) {
    return `${counts.unreadConversations} ${counts.unreadConversations === 1 ? 'conversa não lida' : 'conversas não lidas'}`
  }
```

e, onde o `CountPill` é escolhido por item (seguir o padrão do feedback), mostrar `counts.unreadConversations` com `tone="overdue"` para `/admin/conversas` (é lead esperando resposta).

- [ ] **Step 4: Rodar e ver passar**

Run: `npx vitest run tests/admin tests/nav`
Expected: PASS. Ajustar testes antigos que comparam o objeto inteiro de `getNavCounts` incluindo `unreadConversations: 0`.

- [ ] **Step 5: Commit**

```bash
git add lib/admin/nav-counts.ts components/admin/AdminNav.tsx tests/admin tests/nav
git commit -m "feat(admin): item Conversas no menu com não lidas

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 13: Tela `/admin/conversas`

**Files:**
- Modify: `components/configuracoes/WhatsAppConnectButton.tsx`
- Create: `app/(admin)/admin/conversas/page.tsx`
- Create: `components/admin/conversas/types.ts`, `SalesInbox.tsx`, `ConnectCard.tsx`, `LeadList.tsx`, `LeadConversation.tsx`, `MessageBubble.tsx`, `Composer.tsx`, `TemplatePicker.tsx`, `LeadPanel.tsx`, `NewConversationDialog.tsx`, `PushSetup.tsx`, `use-audio-recorder.ts`

**Interfaces:**
- Consumes: rotas das Tasks 9–11; `createClient` de `lib/supabase/client`; `subscribeToPush`, `unsubscribeFromPush`, `getSubscriptionStatus` (`lib/push/client.ts`); regras da Task 2; `PanelTemplate`, `renderTemplate` (Task 3).
- Produces: a página.

Antes de escrever, abrir `components/bot/ConversationList.tsx` e `components/bot/ConversationDetail.tsx` e reaproveitar as mesmas classes de cor, espaçamento e avatar (`InitialsAvatar`), para a tela ficar com a cara do `/bot`. O código abaixo usa as variáveis CSS do projeto (`--navy-dark`, `--cyan`, `--navy-06`).

- [ ] **Step 1: Botão de conexão configurável**

Em `components/configuracoes/WhatsAppConnectButton.tsx`, adicionar props opcionais:

```ts
  /** rota que recebe { code, waba_id, phone_number_id } — padrão: fluxo da Clara */
  endpoint?: string
  /** para onde ir depois de conectar */
  successHref?: string
  /** false = só número novo na Cloud API (sem opção de app do WhatsApp Business) */
  allowCoexistence?: boolean
```

com padrões `endpoint = '/api/whatsapp/embedded-signup'`, `successHref = '/configuracoes?whatsapp=connected'`, `allowCoexistence = true`. Trocar o `fetch('/api/whatsapp/embedded-signup'` por `fetch(endpoint`, o `window.location.href = '/configuracoes?whatsapp=connected'` por `window.location.href = successHref`, e o `extras` por:

```ts
          extras: allowCoexistence
            ? { sessionInfoVersion: '3', featureType: 'whatsapp_business_app_onboarding' }
            : { sessionInfoVersion: '3' },
```

Run: `npx vitest run tests/meta tests/configuracoes 2>/dev/null; npx vitest run tests/meta`
Expected: PASS (comportamento padrão igual).

- [ ] **Step 2: Tipos da tela**

`components/admin/conversas/types.ts`:

```ts
import type { Database } from '@/types/database'

export type Lead = Database['public']['Tables']['sales_leads']['Row']
export type Message = Database['public']['Tables']['sales_messages']['Row']

export interface ConnectionInfo {
  displayPhoneNumber: string | null
  verifiedName: string | null
  templatesSeeded: boolean
}
```

- [ ] **Step 3: Página (servidor)**

`app/(admin)/admin/conversas/page.tsx`:

```tsx
import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { isEmbeddedSignupConfigured } from '@/lib/meta/embedded-signup'
import { SalesInbox } from '@/components/admin/conversas/SalesInbox'
import { ConnectCard } from '@/components/admin/conversas/ConnectCard'

export default async function ConversasPage({ searchParams }: { searchParams: Promise<{ lead?: string }> }) {
  const supabase = await createClient()
  // O layout já confere, mas a página pode renderizar sozinha num request RSC.
  const { data: isAdmin } = await supabase.rpc('is_medscale_admin')
  if (!isAdmin) redirect('/dashboard')

  const [{ data: conn }, { data: leads }, { lead }] = await Promise.all([
    supabase.from('sales_whatsapp_connection').select('display_phone_number, verified_name, templates_seeded_at').maybeSingle(),
    supabase.from('sales_leads').select('*').order('last_message_at', { ascending: false, nullsFirst: false }).limit(500),
    searchParams,
  ])

  return (
    <div className="mx-auto flex h-[calc(100dvh-4rem)] max-w-[1400px] flex-col gap-4 px-4 py-4 sm:px-6">
      {conn ? (
        <SalesInbox
          connection={{
            displayPhoneNumber: conn.display_phone_number,
            verifiedName: conn.verified_name,
            templatesSeeded: Boolean(conn.templates_seeded_at),
          }}
          initialLeads={leads ?? []}
          initialLeadId={lead ?? null}
        />
      ) : (
        <ConnectCard
          isConfigured={isEmbeddedSignupConfigured()}
          appId={process.env.NEXT_PUBLIC_META_APP_ID ?? ''}
          configId={process.env.META_ES_CONFIG_ID ?? ''}
        />
      )}
    </div>
  )
}
```

- [ ] **Step 4: Cartão de conexão**

`components/admin/conversas/ConnectCard.tsx`:

```tsx
'use client'

import { WhatsAppConnectButton } from '@/components/configuracoes/WhatsAppConnectButton'

export function ConnectCard({ isConfigured, appId, configId }: { isConfigured: boolean; appId: string; configId: string }) {
  return (
    <div className="mx-auto mt-10 max-w-lg rounded-2xl border border-gray-200 bg-white p-6">
      <h1 className="text-lg font-medium text-gray-900">Conectar o número comercial</h1>
      <p className="mt-2 text-sm text-gray-500">
        As conversas com leads ficam aqui, para os três sócios lerem e responderem. Nenhum robô responde por este número.
      </p>
      <ul className="mt-4 list-disc space-y-1 pl-5 text-sm text-gray-600">
        <li>O número não pode estar ativo em nenhum WhatsApp (nem pessoal, nem Business). Se estiver, apague a conta nele antes.</li>
        <li>A Meta confirma o número por SMS ou ligação durante a conexão.</li>
        <li>Depois de conectado, o número só funciona por este painel.</li>
      </ul>
      <div className="mt-6">
        <WhatsAppConnectButton
          isConnected={false}
          isCoexistence={false}
          whatsappNumber={null}
          isConfigured={isConfigured}
          appId={appId}
          configId={configId}
          endpoint="/api/admin/sales/whatsapp/connect"
          successHref="/admin/conversas"
          allowCoexistence={false}
        />
      </div>
    </div>
  )
}
```

- [ ] **Step 5: Inbox (estado, realtime, layout)**

`components/admin/conversas/SalesInbox.tsx`:

```tsx
'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import type { ConnectionInfo, Lead } from './types'
import { LeadList } from './LeadList'
import { LeadConversation } from './LeadConversation'
import { PushSetup } from './PushSetup'
import { NewConversationDialog } from './NewConversationDialog'

function sortLeads(leads: Lead[]): Lead[] {
  return [...leads].sort((a, b) => {
    if ((a.unread_count > 0) !== (b.unread_count > 0)) return a.unread_count > 0 ? -1 : 1
    return (b.last_message_at ?? '').localeCompare(a.last_message_at ?? '')
  })
}

export function SalesInbox({
  connection,
  initialLeads,
  initialLeadId,
}: {
  connection: ConnectionInfo
  initialLeads: Lead[]
  initialLeadId: string | null
}) {
  const [leads, setLeads] = useState<Lead[]>(initialLeads)
  const [selectedId, setSelectedId] = useState<string | null>(initialLeadId)
  const [tokenExpired, setTokenExpired] = useState(false)
  const [newOpen, setNewOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [confirmDisconnect, setConfirmDisconnect] = useState(false)
  const [templatesSeeded, setTemplatesSeeded] = useState(connection.templatesSeeded)

  const upsertLead = useCallback((lead: Lead) => {
    setLeads((prev) => [lead, ...prev.filter((l) => l.id !== lead.id)])
  }, [])

  useEffect(() => {
    const supabase = createClient()
    const channel = supabase
      .channel('sales-leads')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'sales_leads' }, (payload) => {
        if (payload.eventType === 'DELETE') {
          setLeads((prev) => prev.filter((l) => l.id !== (payload.old as Lead).id))
        } else {
          upsertLead(payload.new as Lead)
        }
      })
      .subscribe()
    return () => {
      supabase.removeChannel(channel)
    }
  }, [upsertLead])

  // A URL acompanha a conversa aberta (o push abre /admin/conversas?lead=...).
  useEffect(() => {
    const url = selectedId ? `/admin/conversas?lead=${selectedId}` : '/admin/conversas'
    window.history.replaceState(null, '', url)
  }, [selectedId])

  const sorted = useMemo(() => sortLeads(leads), [leads])
  const selected = leads.find((l) => l.id === selectedId) ?? null

  const disconnect = async () => {
    setBusy(true)
    await fetch('/api/admin/sales/whatsapp/connect', { method: 'DELETE' })
    window.location.reload()
  }

  const reseed = async () => {
    setBusy(true)
    const res = await fetch('/api/admin/sales/whatsapp/templates', { method: 'POST' })
    const json = await res.json().catch(() => ({}))
    setTemplatesSeeded(Boolean(json.ok))
    setBusy(false)
  }

  return (
    <>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-medium text-gray-900">Conversas</h1>
          <p className="text-sm text-gray-500">
            {connection.verifiedName ?? 'Número comercial'} {connection.displayPhoneNumber ? `· ${connection.displayPhoneNumber}` : ''}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <PushSetup />
          {!templatesSeeded && (
            <button onClick={reseed} disabled={busy} className="rounded-lg border border-amber-300 px-3 py-1.5 text-sm text-amber-700">
              Recriar templates
            </button>
          )}
          {confirmDisconnect ? (
            <span className="flex items-center gap-2 text-sm">
              Desconectar o número? O histórico fica.
              <button onClick={disconnect} disabled={busy} className="rounded-lg bg-red-600 px-3 py-1.5 text-white">Sim</button>
              <button onClick={() => setConfirmDisconnect(false)} className="rounded-lg border px-3 py-1.5">Não</button>
            </span>
          ) : (
            <button onClick={() => setConfirmDisconnect(true)} className="rounded-lg border border-red-200 px-3 py-1.5 text-sm text-red-600">
              Desconectar
            </button>
          )}
        </div>
      </header>

      {tokenExpired && (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-2 text-sm text-red-700">
          A Meta recusou o acesso ao número. Desconecte e conecte de novo.
        </div>
      )}

      <div className="flex min-h-0 flex-1 overflow-hidden rounded-2xl border border-gray-200 bg-white">
        <div className={`${selected ? 'hidden md:flex' : 'flex'} w-full flex-col border-r border-gray-200 md:w-[340px]`}>
          <LeadList leads={sorted} selectedId={selectedId} onSelect={setSelectedId} onNew={() => setNewOpen(true)} />
        </div>
        <div className={`${selected ? 'flex' : 'hidden md:flex'} min-w-0 flex-1 flex-col`}>
          {selected ? (
            <LeadConversation
              key={selected.id}
              lead={selected}
              onBack={() => setSelectedId(null)}
              onLeadChange={upsertLead}
              onTokenExpired={() => setTokenExpired(true)}
            />
          ) : (
            <div className="m-auto text-sm text-gray-400">Escolha uma conversa</div>
          )}
        </div>
      </div>

      {newOpen && (
        <NewConversationDialog
          onClose={() => setNewOpen(false)}
          onCreated={(leadId) => {
            setNewOpen(false)
            setSelectedId(leadId)
          }}
          onTokenExpired={() => setTokenExpired(true)}
        />
      )}
    </>
  )
}
```

- [ ] **Step 6: Lista de leads**

`components/admin/conversas/LeadList.tsx`:

```tsx
'use client'

import { useMemo, useState } from 'react'
import { Plus, Search } from 'lucide-react'
import { InitialsAvatar } from '@/components/bot/InitialsAvatar'
import { leadDisplayName, matchesLeadSearch, STAGE_LABELS } from '@/lib/sales/rules'
import type { SalesStage } from '@/types/database'
import type { Lead } from './types'

const STAGES = Object.keys(STAGE_LABELS) as SalesStage[]

function shortTime(iso: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  const today = new Date()
  return d.toDateString() === today.toDateString()
    ? d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })
}

export function LeadList({
  leads,
  selectedId,
  onSelect,
  onNew,
}: {
  leads: Lead[]
  selectedId: string | null
  onSelect: (id: string) => void
  onNew: () => void
}) {
  const [query, setQuery] = useState('')
  const [stage, setStage] = useState<SalesStage | 'todas'>('todas')
  const visible = useMemo(
    () => leads.filter((l) => (stage === 'todas' || l.stage === stage) && matchesLeadSearch(l, query)),
    [leads, query, stage]
  )

  return (
    <>
      <div className="space-y-2 border-b border-gray-200 p-3">
        <div className="flex gap-2">
          <label className="flex flex-1 items-center gap-2 rounded-lg border border-gray-200 px-2">
            <Search className="h-4 w-4 text-gray-400" aria-hidden />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Buscar nome ou telefone"
              className="h-9 flex-1 bg-transparent text-sm outline-none"
            />
          </label>
          <button onClick={onNew} className="flex items-center gap-1 rounded-lg bg-[var(--cyan)] px-3 text-sm font-medium text-[var(--navy-dark)]">
            <Plus className="h-4 w-4" aria-hidden /> Nova
          </button>
        </div>
        <select
          value={stage}
          onChange={(e) => setStage(e.target.value as SalesStage | 'todas')}
          className="h-9 w-full rounded-lg border border-gray-200 px-2 text-sm"
          aria-label="Filtrar por etapa"
        >
          <option value="todas">Todas as etapas</option>
          {STAGES.map((s) => (
            <option key={s} value={s}>{STAGE_LABELS[s]}</option>
          ))}
        </select>
      </div>
      <ul className="min-h-0 flex-1 overflow-y-auto">
        {visible.map((lead) => {
          const name = leadDisplayName(lead)
          return (
            <li key={lead.id}>
              <button
                onClick={() => onSelect(lead.id)}
                className={`flex w-full items-start gap-3 px-3 py-3 text-left hover:bg-gray-50 ${selectedId === lead.id ? 'bg-[var(--navy-06)]' : ''}`}
              >
                <InitialsAvatar name={name} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center justify-between gap-2">
                    <span className={`truncate text-sm ${lead.unread_count > 0 ? 'font-semibold text-gray-900' : 'text-gray-800'}`}>{name}</span>
                    <span className="shrink-0 text-xs text-gray-400">{shortTime(lead.last_message_at)}</span>
                  </span>
                  <span className="mt-0.5 flex items-center justify-between gap-2">
                    <span className="truncate text-xs text-gray-500">{lead.last_message_preview ?? ''}</span>
                    {lead.unread_count > 0 && (
                      <span className="shrink-0 rounded-full bg-[#EF4444] px-1.5 text-[11px] text-white">{lead.unread_count}</span>
                    )}
                  </span>
                  <span className="mt-1 inline-block rounded-full bg-gray-100 px-2 py-0.5 text-[11px] text-gray-600">{STAGE_LABELS[lead.stage]}</span>
                </span>
              </button>
            </li>
          )
        })}
        {visible.length === 0 && <li className="p-6 text-center text-sm text-gray-400">Nenhuma conversa</li>}
      </ul>
    </>
  )
}
```

Confirmar a prop de `InitialsAvatar` lendo `components/bot/InitialsAvatar.tsx` e ajustar o nome da prop se for diferente de `name`.

- [ ] **Step 7: Conversa (mensagens, realtime, marcar lida)**

`components/admin/conversas/LeadConversation.tsx`:

```tsx
'use client'

import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, PanelRight } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { leadDisplayName } from '@/lib/sales/rules'
import type { Lead, Message } from './types'
import { MessageBubble } from './MessageBubble'
import { Composer } from './Composer'
import { LeadPanel } from './LeadPanel'

export function LeadConversation({
  lead,
  onBack,
  onLeadChange,
  onTokenExpired,
}: {
  lead: Lead
  onBack: () => void
  onLeadChange: (lead: Lead) => void
  onTokenExpired: () => void
}) {
  const [messages, setMessages] = useState<Message[]>([])
  const [loading, setLoading] = useState(true)
  const [panelOpen, setPanelOpen] = useState(false)
  const bottomRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const supabase = createClient()
    let alive = true
    supabase
      .from('sales_messages')
      .select('*')
      .eq('lead_id', lead.id)
      .order('created_at', { ascending: true })
      .limit(500)
      .then(({ data }) => {
        if (!alive) return
        setMessages(data ?? [])
        setLoading(false)
      })

    const channel = supabase
      .channel(`sales-messages-${lead.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'sales_messages', filter: `lead_id=eq.${lead.id}` }, (payload) => {
        const msg = payload.new as Message
        setMessages((prev) => {
          const i = prev.findIndex((m) => m.id === msg.id)
          if (i === -1) return [...prev, msg]
          const next = [...prev]
          next[i] = msg
          return next
        })
      })
      .subscribe()
    return () => {
      alive = false
      supabase.removeChannel(channel)
    }
  }, [lead.id])

  // Abrir (ou receber mensagem com a conversa aberta) zera as não lidas.
  useEffect(() => {
    if (lead.unread_count === 0) return
    createClient().from('sales_leads').update({ unread_count: 0 }).eq('id', lead.id).then(() => {})
  }, [lead.id, lead.unread_count])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'end' })
  }, [messages.length])

  const name = leadDisplayName(lead)

  return (
    <div className="flex min-h-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-2 border-b border-gray-200 px-3 py-2">
          <button onClick={onBack} className="rounded p-1 md:hidden" aria-label="Voltar para a lista">
            <ArrowLeft className="h-5 w-5" />
          </button>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium text-gray-900">{name}</p>
            <p className="text-xs text-gray-500">+{lead.phone}</p>
          </div>
          <button onClick={() => setPanelOpen((v) => !v)} className="rounded p-1 lg:hidden" aria-label="Dados do lead">
            <PanelRight className="h-5 w-5" />
          </button>
        </div>
        <div className="min-h-0 flex-1 space-y-2 overflow-y-auto bg-[var(--navy-06)] p-4">
          {loading && <p className="text-center text-sm text-gray-400">Carregando…</p>}
          {messages.map((m) => (
            <MessageBubble key={m.id} message={m} onTokenExpired={onTokenExpired} />
          ))}
          <div ref={bottomRef} />
        </div>
        <Composer lead={lead} onTokenExpired={onTokenExpired} />
      </div>
      <aside className={`${panelOpen ? 'flex' : 'hidden'} w-full max-w-[320px] flex-col border-l border-gray-200 lg:flex`}>
        <LeadPanel lead={lead} onChange={onLeadChange} />
      </aside>
    </div>
  )
}
```

- [ ] **Step 8: Balão de mensagem**

`components/admin/conversas/MessageBubble.tsx`:

```tsx
'use client'

import { useState } from 'react'
import { FileText } from 'lucide-react'
import type { Message } from './types'

const STATUS_ICON: Record<string, string> = { enviando: '…', enviada: '✓', entregue: '✓✓', lida: '✓✓' }

function Media({ message }: { message: Message }) {
  const src = `/api/admin/sales/media/${message.id}`
  if (!message.media_path) {
    return message.error ? <p className="text-xs italic opacity-70">Mídia indisponível</p> : <p className="text-xs italic opacity-70">Carregando mídia…</p>
  }
  if (message.type === 'image') return <img src={src} alt="Imagem enviada na conversa" className="max-h-72 rounded-lg" loading="lazy" />
  if (message.type === 'audio') return <audio controls preload="none" src={src} className="max-w-full" />
  if (message.type === 'video') return <video controls preload="none" src={src} className="max-h-72 rounded-lg" />
  return (
    <a href={src} target="_blank" rel="noreferrer" className="flex items-center gap-2 rounded-lg bg-black/5 px-3 py-2 text-sm underline">
      <FileText className="h-4 w-4" aria-hidden /> {message.media_filename ?? 'Documento'}
    </a>
  )
}

export function MessageBubble({ message, onTokenExpired }: { message: Message; onTokenExpired: () => void }) {
  const out = message.direction === 'out'
  const [retrying, setRetrying] = useState(false)
  const hasMedia = ['image', 'audio', 'video', 'document'].includes(message.type)

  const retry = async () => {
    setRetrying(true)
    const res = await fetch(`/api/admin/sales/messages/${message.id}/retry`, { method: 'POST' })
    const json = await res.json().catch(() => ({}))
    if (json.tokenExpired) onTokenExpired()
    setRetrying(false)
  }

  return (
    <div className={`flex ${out ? 'justify-end' : 'justify-start'}`}>
      <div className={`max-w-[80%] rounded-2xl px-3 py-2 text-sm shadow-sm ${out ? 'bg-[#DCF8C6]' : 'bg-white'}`}>
        {message.type === 'template' && <p className="mb-1 text-[11px] uppercase tracking-wide text-gray-500">Template · {message.template_name}</p>}
        {hasMedia && <Media message={message} />}
        {message.body && <p className="whitespace-pre-wrap break-words">{message.body}</p>}
        <p className="mt-1 flex items-center justify-end gap-1 text-[11px] text-gray-500">
          {new Date(message.created_at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}
          {out && message.status !== 'falhou' && (
            <span className={message.status === 'lida' ? 'text-sky-500' : ''} aria-label={message.status}>{STATUS_ICON[message.status]}</span>
          )}
        </p>
        {out && message.status === 'falhou' && (
          <div className="mt-1 text-xs text-red-600">
            Não enviada{message.error ? `: ${message.error}` : ''}.{' '}
            <button onClick={retry} disabled={retrying} className="underline">{retrying ? 'Enviando…' : 'Tentar de novo'}</button>
          </div>
        )}
      </div>
    </div>
  )
}
```

- [ ] **Step 9: Gravador de áudio**

`components/admin/conversas/use-audio-recorder.ts`:

```ts
'use client'

import { useRef, useState } from 'react'

// A Meta não aceita WebM. Só oferecemos gravar quando o navegador grava num
// formato aceito (Safari/iPhone: audio/mp4).
const ACCEPTED = ['audio/mp4', 'audio/ogg;codecs=opus', 'audio/aac', 'audio/mpeg']

export function pickRecordingMime(): string | null {
  if (typeof window === 'undefined' || typeof MediaRecorder === 'undefined') return null
  return ACCEPTED.find((m) => MediaRecorder.isTypeSupported(m)) ?? null
}

export function useAudioRecorder() {
  const [recording, setRecording] = useState(false)
  const recorder = useRef<MediaRecorder | null>(null)
  const chunks = useRef<Blob[]>([])
  const mime = pickRecordingMime()

  const start = async () => {
    if (!mime) return
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    const r = new MediaRecorder(stream, { mimeType: mime })
    chunks.current = []
    r.ondataavailable = (e) => e.data.size && chunks.current.push(e.data)
    r.start()
    recorder.current = r
    setRecording(true)
  }

  const stop = () =>
    new Promise<File | null>((resolve) => {
      const r = recorder.current
      if (!r) return resolve(null)
      r.onstop = () => {
        r.stream.getTracks().forEach((t) => t.stop())
        setRecording(false)
        const type = (mime ?? 'audio/mp4').split(';')[0]
        const ext = type === 'audio/mp4' ? 'm4a' : type.split('/')[1]
        resolve(new File(chunks.current, `audio-${Date.now()}.${ext}`, { type }))
      }
      r.stop()
    })

  const cancel = () => {
    const r = recorder.current
    if (!r) return
    r.onstop = () => r.stream.getTracks().forEach((t) => t.stop())
    r.stop()
    setRecording(false)
  }

  return { supported: Boolean(mime), recording, start, stop, cancel }
}
```

- [ ] **Step 10: Composer (texto, anexo, áudio, template)**

`components/admin/conversas/Composer.tsx`:

```tsx
'use client'

import { useEffect, useRef, useState } from 'react'
import { Mic, Paperclip, Send, Square, X } from 'lucide-react'
import { createClient } from '@/lib/supabase/client'
import { SALES_MEDIA_BUCKET, windowRemainingMs, validateOutboundMedia } from '@/lib/sales/rules'
import type { Lead } from './types'
import { TemplatePicker } from './TemplatePicker'
import { useAudioRecorder } from './use-audio-recorder'

function formatRemaining(ms: number): string {
  const h = Math.floor(ms / 3_600_000)
  const m = Math.floor((ms % 3_600_000) / 60_000)
  return h > 0 ? `${h}h${String(m).padStart(2, '0')}` : `${m} min`
}

export function Composer({ lead, onTokenExpired }: { lead: Lead; onTokenExpired: () => void }) {
  const [text, setText] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const inputRef = useRef<HTMLInputElement>(null)
  const audio = useAudioRecorder()

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(t)
  }, [])

  const remaining = windowRemainingMs(lead.last_inbound_at, new Date(now))

  const post = async (body: Record<string, unknown>) => {
    const res = await fetch('/api/admin/sales/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ leadId: lead.id, ...body }),
    })
    const json = await res.json().catch(() => ({}))
    if (json.tokenExpired) onTokenExpired()
    // Falha da Meta já aparece no balão (status falhou); aqui só erros antes do envio.
    if (!res.ok && !json.messageId) throw new Error(json.error ?? 'Não foi possível enviar.')
  }

  const uploadAndSend = async (f: File, caption: string | null) => {
    const check = validateOutboundMedia(f.type, f.size)
    if (!check.ok) throw new Error(check.error)
    const res = await fetch('/api/admin/sales/uploads', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ leadId: lead.id, filename: f.name, mime: f.type, size: f.size }),
    })
    const json = await res.json()
    if (!res.ok) throw new Error(json.error ?? 'Falha ao preparar o arquivo.')
    const { error: upErr } = await createClient().storage.from(SALES_MEDIA_BUCKET).uploadToSignedUrl(json.path, json.token, f, { contentType: f.type })
    if (upErr) throw new Error('Falha ao enviar o arquivo.')
    await post({ type: 'media', mediaPath: json.path, mime: f.type, filename: f.name, caption })
  }

  const send = async () => {
    setError(null)
    setSending(true)
    try {
      if (file) {
        await uploadAndSend(file, text.trim() || null)
        setFile(null)
      } else if (text.trim()) {
        await post({ type: 'text', body: text })
      }
      setText('')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível enviar.')
    } finally {
      setSending(false)
    }
  }

  const stopAndSend = async () => {
    const f = await audio.stop()
    if (!f) return
    setSending(true)
    setError(null)
    try {
      await uploadAndSend(f, null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível enviar o áudio.')
    } finally {
      setSending(false)
    }
  }

  if (remaining === 0) {
    return (
      <div className="border-t border-gray-200 p-3">
        <p className="mb-2 text-xs text-gray-500">
          A janela de 24h está fechada. Para falar com este lead, envie um template aprovado.
        </p>
        <TemplatePicker lead={lead} onTokenExpired={onTokenExpired} />
      </div>
    )
  }

  return (
    <div className="space-y-2 border-t border-gray-200 p-3">
      <p className="text-[11px] text-gray-400">Janela aberta por mais {formatRemaining(remaining)}</p>
      {file && (
        <div className="flex items-center justify-between rounded-lg bg-gray-50 px-3 py-1.5 text-sm">
          <span className="truncate">{file.name}</span>
          <button onClick={() => setFile(null)} aria-label="Remover anexo"><X className="h-4 w-4" /></button>
        </div>
      )}
      {error && <p className="text-xs text-red-600">{error}</p>}
      <div className="flex items-end gap-2">
        <input ref={inputRef} type="file" className="hidden" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        <button onClick={() => inputRef.current?.click()} className="rounded-lg p-2 text-gray-500 hover:bg-gray-100" aria-label="Anexar arquivo">
          <Paperclip className="h-5 w-5" />
        </button>
        {audio.recording ? (
          <div className="flex flex-1 items-center justify-between rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
            Gravando…
            <span className="flex gap-2">
              <button onClick={audio.cancel} aria-label="Cancelar gravação"><X className="h-4 w-4" /></button>
              <button onClick={stopAndSend} aria-label="Parar e enviar"><Square className="h-4 w-4" /></button>
            </span>
          </div>
        ) : (
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                send()
              }
            }}
            rows={1}
            placeholder={file ? 'Legenda (opcional)' : 'Escreva uma mensagem'}
            className="max-h-40 min-h-[40px] flex-1 resize-y rounded-lg border border-gray-200 px-3 py-2 text-sm outline-none focus:border-[var(--cyan)]"
          />
        )}
        {!text.trim() && !file && !audio.recording && audio.supported ? (
          <button onClick={audio.start} className="rounded-lg p-2 text-gray-500 hover:bg-gray-100" aria-label="Gravar áudio">
            <Mic className="h-5 w-5" />
          </button>
        ) : (
          <button
            onClick={send}
            disabled={sending || audio.recording || (!text.trim() && !file)}
            className="rounded-lg bg-[var(--cyan)] p-2 text-[var(--navy-dark)] disabled:opacity-50"
            aria-label="Enviar"
          >
            <Send className="h-5 w-5" />
          </button>
        )}
      </div>
      <details className="text-xs text-gray-500">
        <summary className="cursor-pointer">Enviar template</summary>
        <div className="mt-2"><TemplatePicker lead={lead} onTokenExpired={onTokenExpired} /></div>
      </details>
    </div>
  )
}
```

- [ ] **Step 11: Seletor de template**

`components/admin/conversas/TemplatePicker.tsx`:

```tsx
'use client'

import { useEffect, useMemo, useState } from 'react'
import { leadDisplayName } from '@/lib/sales/rules'
import { renderTemplate, type PanelTemplate } from '@/lib/sales/templates'
import type { Lead } from './types'

// Usado na conversa (lead existe) e na nova conversa (lead = null; o envio é
// feito pelo chamador via onSubmit).
export function TemplatePicker({
  lead,
  onTokenExpired,
  onSubmit,
}: {
  lead: Lead | null
  onTokenExpired: () => void
  onSubmit?: (t: { templateName: string; language: string; variables: string[] }) => Promise<void>
}) {
  const [templates, setTemplates] = useState<PanelTemplate[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [key, setKey] = useState('')
  const [vars, setVars] = useState<string[]>([])
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    fetch('/api/admin/sales/templates')
      .then(async (r) => {
        const json = await r.json()
        if (!r.ok) throw new Error(json.error ?? 'Falha ao carregar templates.')
        setTemplates(json.templates)
      })
      .catch((e: Error) => setLoadError(e.message))
  }, [])

  const selected = useMemo(() => templates?.find((t) => `${t.name}:${t.language}` === key) ?? null, [templates, key])

  const choose = (k: string) => {
    setKey(k)
    const t = templates?.find((x) => `${x.name}:${x.language}` === k)
    const first = lead ? leadDisplayName(lead) : ''
    setVars(Array.from({ length: t?.variableCount ?? 0 }, (_, i) => (i === 0 ? first : '')))
  }

  const submit = async () => {
    if (!selected) return
    setSending(true)
    setError(null)
    try {
      const payload = { templateName: selected.name, language: selected.language, variables: vars }
      if (onSubmit) {
        await onSubmit(payload)
      } else if (lead) {
        const res = await fetch('/api/admin/sales/messages', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ leadId: lead.id, type: 'template', ...payload }),
        })
        const json = await res.json().catch(() => ({}))
        if (json.tokenExpired) onTokenExpired()
        if (!res.ok && !json.messageId) throw new Error(json.error ?? 'Não foi possível enviar.')
      }
      setKey('')
      setVars([])
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Não foi possível enviar.')
    } finally {
      setSending(false)
    }
  }

  if (loadError) return <p className="text-xs text-red-600">{loadError}</p>
  if (!templates) return <p className="text-xs text-gray-400">Carregando templates…</p>

  return (
    <div className="space-y-2">
      <select value={key} onChange={(e) => choose(e.target.value)} className="h-9 w-full rounded-lg border border-gray-200 px-2 text-sm" aria-label="Template">
        <option value="">Escolha um template</option>
        {templates.map((t) => (
          <option key={`${t.name}:${t.language}`} value={`${t.name}:${t.language}`} disabled={!t.supported}>
            {t.name} ({t.language}){t.supported ? '' : ` — ainda não suportado: ${t.reason}`}
          </option>
        ))}
      </select>
      {selected && (
        <>
          {vars.map((v, i) => (
            <input
              key={i}
              value={v}
              onChange={(e) => setVars((prev) => prev.map((x, j) => (j === i ? e.target.value : x)))}
              placeholder={`{{${i + 1}}}`}
              className="h-9 w-full rounded-lg border border-gray-200 px-2 text-sm"
            />
          ))}
          <p className="whitespace-pre-wrap rounded-lg bg-gray-50 p-2 text-sm text-gray-700">{renderTemplate(selected.body, vars)}</p>
          {error && <p className="text-xs text-red-600">{error}</p>}
          <button
            onClick={submit}
            disabled={sending || vars.some((v) => !v.trim())}
            className="rounded-lg bg-[var(--cyan)] px-3 py-1.5 text-sm font-medium text-[var(--navy-dark)] disabled:opacity-50"
          >
            {sending ? 'Enviando…' : 'Enviar template'}
          </button>
        </>
      )}
    </div>
  )
}
```

- [ ] **Step 12: Painel do lead**

`components/admin/conversas/LeadPanel.tsx`:

```tsx
'use client'

import { useEffect, useRef, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { STAGE_LABELS } from '@/lib/sales/rules'
import type { SalesStage } from '@/types/database'
import type { Lead } from './types'

const STAGES = Object.keys(STAGE_LABELS) as SalesStage[]

export function LeadPanel({ lead, onChange }: { lead: Lead; onChange: (lead: Lead) => void }) {
  const [name, setName] = useState(lead.display_name ?? '')
  const [notes, setNotes] = useState(lead.notes ?? '')
  const [saved, setSaved] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const save = async (patch: Partial<Pick<Lead, 'display_name' | 'notes' | 'stage'>>) => {
    setSaved('saving')
    const { data, error } = await createClient().from('sales_leads').update(patch).eq('id', lead.id).select('*').single()
    if (error || !data) return setSaved('error')
    onChange(data)
    setSaved('saved')
  }

  // Salvamento automático das anotações (1 s depois de parar de digitar).
  useEffect(() => {
    if (notes === (lead.notes ?? '')) return
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => save({ notes: notes || null }), 1000)
    return () => {
      if (timer.current) clearTimeout(timer.current)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notes])

  return (
    <div className="space-y-4 overflow-y-auto p-4 text-sm">
      <label className="block">
        <span className="text-xs text-gray-500">Nome</span>
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => name !== (lead.display_name ?? '') && save({ display_name: name.trim() || null })}
          placeholder={lead.profile_name ?? 'Nome do lead'}
          className="mt-1 h-9 w-full rounded-lg border border-gray-200 px-2"
        />
      </label>
      <div>
        <span className="text-xs text-gray-500">Telefone</span>
        <p className="mt-1">+{lead.phone}</p>
      </div>
      <label className="block">
        <span className="text-xs text-gray-500">Etapa</span>
        <select
          value={lead.stage}
          onChange={(e) => save({ stage: e.target.value as SalesStage })}
          className="mt-1 h-9 w-full rounded-lg border border-gray-200 px-2"
        >
          {STAGES.map((s) => (
            <option key={s} value={s}>{STAGE_LABELS[s]}</option>
          ))}
        </select>
      </label>
      <label className="block">
        <span className="text-xs text-gray-500">Anotações internas</span>
        <textarea
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          rows={8}
          className="mt-1 w-full rounded-lg border border-gray-200 p-2"
        />
        <span className="mt-1 block text-[11px] text-gray-400">
          O lead não vê isto.{' '}
          {saved === 'saving' ? 'Salvando…' : saved === 'saved' ? 'Salvo.' : saved === 'error' ? 'Não foi possível salvar.' : ''}
        </span>
      </label>
    </div>
  )
}
```

- [ ] **Step 13: Nova conversa**

`components/admin/conversas/NewConversationDialog.tsx`:

```tsx
'use client'

import { useState } from 'react'
import { X } from 'lucide-react'
import { normalizeLeadPhone } from '@/lib/sales/rules'
import { TemplatePicker } from './TemplatePicker'

export function NewConversationDialog({
  onClose,
  onCreated,
  onTokenExpired,
}: {
  onClose: () => void
  onCreated: (leadId: string) => void
  onTokenExpired: () => void
}) {
  const [phone, setPhone] = useState('')
  const valid = normalizeLeadPhone(phone) !== null

  const submit = async (t: { templateName: string; language: string; variables: string[] }) => {
    const res = await fetch('/api/admin/sales/conversations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone, ...t }),
    })
    const json = await res.json().catch(() => ({}))
    if (json.tokenExpired) onTokenExpired()
    if (json.leadId) return onCreated(json.leadId)
    throw new Error(json.error ?? 'Não foi possível iniciar a conversa.')
  }

  return (
    <div role="dialog" aria-modal="true" aria-label="Nova conversa" className="fixed inset-0 z-50 flex items-end justify-center bg-black/30 p-4 sm:items-center">
      <div className="w-full max-w-md space-y-3 rounded-2xl bg-white p-5">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-medium">Nova conversa</h2>
          <button onClick={onClose} aria-label="Fechar"><X className="h-5 w-5" /></button>
        </div>
        <label className="block text-sm">
          <span className="text-xs text-gray-500">Telefone (com DDD; use + para outro país)</span>
          <input value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" placeholder="(71) 99999-0000" className="mt-1 h-9 w-full rounded-lg border border-gray-200 px-2" />
        </label>
        {phone && !valid && <p className="text-xs text-red-600">Telefone inválido.</p>}
        {valid && <TemplatePicker lead={null} onTokenExpired={onTokenExpired} onSubmit={submit} />}
      </div>
    </div>
  )
}
```

- [ ] **Step 14: Configuração do push**

`components/admin/conversas/PushSetup.tsx`:

```tsx
'use client'

import { useEffect, useState } from 'react'
import { Bell, BellOff } from 'lucide-react'
import { getSubscriptionStatus, subscribeToPush, unsubscribeFromPush, type SubscriptionStatus } from '@/lib/push/client'

function isIos(): boolean {
  return /iPhone|iPad|iPod/.test(navigator.userAgent)
}

function isStandalone(): boolean {
  return window.matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true
}

export function PushSetup() {
  const [status, setStatus] = useState<SubscriptionStatus | 'loading'>('loading')
  const [needsInstall, setNeedsInstall] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    // No iPhone, push só existe no app salvo na tela de início (iOS 16.4+).
    if (isIos() && !isStandalone()) {
      setNeedsInstall(true)
      return
    }
    getSubscriptionStatus().then(setStatus)
  }, [])

  if (needsInstall) {
    return (
      <p className="max-w-xs text-xs text-gray-500">
        Para receber notificações no iPhone: Safari → Compartilhar → Adicionar à Tela de Início, e abra pelo ícone.
      </p>
    )
  }
  if (status === 'loading' || status === 'unsupported') return null
  if (status === 'denied') return <p className="text-xs text-gray-500">Notificações bloqueadas nas configurações do aparelho.</p>

  const toggle = async () => {
    setError(null)
    try {
      if (status === 'subscribed') {
        await unsubscribeFromPush({ path: '/api/admin/sales/push', method: 'DELETE' })
        setStatus('unsubscribed')
      } else {
        await subscribeToPush('/api/admin/sales/push')
        setStatus('subscribed')
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha ao ativar notificações.')
      setStatus(await getSubscriptionStatus())
    }
  }

  return (
    <div className="flex items-center gap-2">
      <button onClick={toggle} className="flex items-center gap-1 rounded-lg border border-gray-200 px-3 py-1.5 text-sm">
        {status === 'subscribed' ? <BellOff className="h-4 w-4" aria-hidden /> : <Bell className="h-4 w-4" aria-hidden />}
        {status === 'subscribed' ? 'Desativar notificações' : 'Ativar notificações'}
      </button>
      {error && <span className="text-xs text-red-600">{error}</span>}
    </div>
  )
}
```

Nota: o `getSubscriptionStatus` olha a inscrição do navegador, que é a mesma do push de handoff das clínicas. Para os sócios (que não são membros com handoff ligado) isso não muda nada; se um sócio também usar o push de clínica no mesmo aparelho, "Desativar" aqui só remove a inscrição comercial no servidor e a do navegador, e o `PushToggle` da clínica refaz a dele quando ligado de novo. Aceitável para 3 usuários.

- [ ] **Step 15: Lint, tipos e build**

Run: `npm run lint -- "components/admin/conversas" "app/(admin)/admin/conversas" lib/sales app/api/admin/sales`
Expected: sem erros.

Run: `npx tsc --noEmit -p .`
Expected: sem erros novos.

Run: `npm run build`
Expected: build conclui.

- [ ] **Step 16: Commit**

```bash
git add components/configuracoes/WhatsAppConnectButton.tsx "app/(admin)/admin/conversas" components/admin/conversas
git commit -m "feat(admin): tela de conversas comerciais

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 14: Verificação final

**Files:** nenhum novo (ajustes só se algo falhar).

- [ ] **Step 1: Suite inteira**

Run: `npm test`
Expected: tudo passa. Se houver falha, conferir com `git stash` se ela já existia em `origin/dev` antes de mexer.

- [ ] **Step 2: Lint do projeto**

Run: `npm run lint`
Expected: sem erros novos.

- [ ] **Step 3: Build**

Run: `npm run build`
Expected: conclui.

- [ ] **Step 4: Teste no navegador com o banco de dev**

Aplicar `supabase/migration_sales_conversas.sql` no Supabase de **dev** (pedir ao usuário, ou pelo MCP do Supabase com aprovação dele). Subir `npm run dev`, entrar como admin e conferir:
- `/admin/conversas` sem conexão mostra o cartão e o botão.
- Inserir à mão uma conexão falsa e dois leads com mensagens (SQL no dev) e conferir lista, ordem por não lidas, filtro, busca por 8 dígitos, abrir conversa zera o contador, etapa e anotações salvam, realtime ao inserir mensagem por SQL, aviso de janela fechada e seletor de template.
- No celular (ou na largura de 390 px), lista e conversa em telas separadas.

- [ ] **Step 5: Atualizar a memória do projeto**

Atualizar `project_admin_conversas_comercial.md` na memória: status "implementado na branch feat/admin-conversas", hashes dos commits, e o que falta (migration no prod antes do deploy, conectar o número, assinar o campo `messages` do webhook do App para o WABA novo se a Meta não fizer sozinho, instalar o app nos iPhones, teste real).

- [ ] **Step 6: Push da branch (só se o usuário pedir)**

Não fazer push nem PR sem pedido. Relatar ao usuário a ordem de deploy do spec.
