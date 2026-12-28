-- MedScale — orquestração de crons via Supabase pg_cron
-- Execute no SQL Editor do Supabase. Idempotente: pode ser reexecutado sem
-- apagar dados (ao contrário de schema.sql, que faz reset completo).
--
-- Substitui os cron jobs diários da Vercel (plano Hobby não permite frequência
-- horária) por agendamento direto no Postgres, que dispara HTTP requests para
-- as rotas /api/cron/* já protegidas por CRON_SECRET.

-- ============================================================
-- 0. MIGRAÇÃO — coluna usada pelo cron/waitlist para não reavisar a cada
--    execução enquanto a vaga continuar aberta (ver app/api/cron/waitlist).
--    schema.sql já inclui esta coluna para instalações novas; para bancos
--    existentes, rode este ALTER.
-- ============================================================
alter table public.waitlist add column if not exists notified_at timestamptz;

-- ============================================================
-- 1. EXTENSÕES
-- ============================================================
create extension if not exists pg_cron;
create extension if not exists pg_net;   -- para HTTP requests dentro do Supabase
create extension if not exists supabase_vault cascade;

-- ============================================================
-- 1.1 CRON_SECRET via Supabase Vault
-- ============================================================
-- `alter database postgres set app.cron_secret = ...` (usado numa versão
-- anterior deste arquivo) exige privilégio de superuser que a Supabase não
-- concede mais ao role do SQL Editor — falha com
-- "permission denied to set parameter" mesmo sendo o dono do projeto. O
-- Vault é o mecanismo de secrets da própria Supabase, acessível com o role
-- normal, e substitui isso.
--
-- Troque 'seu_secret_aqui' pelo mesmo valor da env var CRON_SECRET
-- (.env.local e Vercel) antes de rodar. Bloco idempotente — se o secret já
-- existir (nome 'cron_secret'), não faz nada; para trocar o valor depois,
-- veja o comando de rotação logo abaixo.
do $$
begin
  if not exists (select 1 from vault.decrypted_secrets where name = 'cron_secret') then
    perform vault.create_secret(
      'seu_secret_aqui',
      'cron_secret',
      'CRON_SECRET usado por pg_net para autenticar chamadas a /api/cron/* e /api/transcriptions/{process,generate-record} — precisa bater com a env var CRON_SECRET do app.'
    );
  end if;
end $$;

-- Para trocar o valor depois de já criado (rotação de secret):
-- select vault.update_secret(id, 'novo_valor') from vault.secrets where name = 'cron_secret';

-- Helper usado pelos jobs abaixo e pelas funções trigger_transcription_* —
-- centraliza a leitura do Vault num só lugar.
create or replace function public.cron_secret()
returns text language sql security definer stable as $$
  select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret';
$$;
-- Sem isto o PostgREST expõe o secret em /rest/v1/rpc/cron_secret para a anon
-- key (ver migration_revoke_secret_rpcs.sql).
revoke execute on function public.cron_secret() from public, anon, authenticated;
grant execute on function public.cron_secret() to service_role;

-- ============================================================
-- 2. CRON JOBS
-- Substitua a URL base (https://medscalebr.com) pelo domínio de produção
-- real, se for diferente. Em staging, crie jobs separados com nomes distintos
-- apontando para a URL de staging.
-- ============================================================

-- REMINDERS: lembretes WhatsApp 24h antes da consulta — roda a cada hora, no ponto
select cron.schedule(
  'appointment-reminders',
  '0 * * * *',
  $$
    select net.http_post(
      url     := 'https://medscalebr.com/api/cron/reminders',
      headers := jsonb_build_object(
        'Content-Type',  'application/json',
        'Authorization', 'Bearer ' || public.cron_secret()
      ),
      body    := '{}'::jsonb
    );
  $$
);

-- PRODOCTOR AGENDA: traz para a /agenda (só leitura) as consultas marcadas no
-- ProDoctor, nas unidades com agenda_sync_enabled. Minutos 5/20/35: hoje até +2;
-- minuto 50: hoje até +30, antes dos lembretes do ponto. Depende de
-- migration_prodoctor_agenda.sql.
select cron.schedule(
  'prodoctor-agenda',
  '5,20,35 * * * *',
  $$
    select net.http_post(
      url     := 'https://medscalebr.com/api/cron/prodoctor-agenda',
      headers := jsonb_build_object(
        'Content-Type',  'application/json',
        'Authorization', 'Bearer ' || public.cron_secret()
      ),
      body    := '{"full": false}'::jsonb
    );
  $$
);

select cron.schedule(
  'prodoctor-agenda-full',
  '50 * * * *',
  $$
    select net.http_post(
      url     := 'https://medscalebr.com/api/cron/prodoctor-agenda',
      headers := jsonb_build_object(
        'Content-Type',  'application/json',
        'Authorization', 'Bearer ' || public.cron_secret()
      ),
      body    := '{"full": true}'::jsonb
    );
  $$
);

-- NO-SHOW: marca consultas passadas sem confirmação como no_show — 30min após o ponto
select cron.schedule(
  'mark-noshow',
  '30 * * * *',
  $$
    select net.http_post(
      url     := 'https://medscalebr.com/api/cron/noshow',
      headers := jsonb_build_object(
        'Content-Type',  'application/json',
        'Authorization', 'Bearer ' || public.cron_secret()
      ),
      body    := '{}'::jsonb
    );
  $$
);

-- WAITLIST: notifica próximos da lista de espera quando abre vaga — 15min após o ponto
select cron.schedule(
  'waitlist-notify',
  '15 * * * *',
  $$
    select net.http_post(
      url     := 'https://medscalebr.com/api/cron/waitlist',
      headers := jsonb_build_object(
        'Content-Type',  'application/json',
        'Authorization', 'Bearer ' || public.cron_secret()
      ),
      body    := '{}'::jsonb
    );
  $$
);

-- RECONCILE-CALENDAR: sincroniza appointments com o Google Calendar (fonte
-- da verdade da /agenda, ver lib/google/reconcile.ts) — rede de segurança
-- para quando ninguém abre a /agenda por um tempo. Roda às :50, antes do
-- reminders (:00) e do noshow (:30) do próximo ciclo, pra ambos lerem dado
-- já reconciliado
select cron.schedule(
  'reconcile-calendar',
  '50 * * * *',
  $$
    select net.http_post(
      url     := 'https://medscalebr.com/api/cron/reconcile-calendar',
      headers := jsonb_build_object(
        'Content-Type',  'application/json',
        'Authorization', 'Bearer ' || public.cron_secret()
      ),
      body    := '{}'::jsonb
    );
  $$
);

-- STUCK-TRANSCRIPTIONS: re-dispara transcrição parada em 'transcribing' ou
-- 'generating' há mais de 6 min (função cortada por tempo na Vercel). Só olha
-- as últimas 2h; na 3ª tentativa marca erro e avisa o médico. A cada 5 min.
-- Ver app/api/cron/stuck-transcriptions.
select cron.schedule(
  'stuck-transcriptions',
  '*/5 * * * *',
  $$
    select net.http_post(
      url     := 'https://medscalebr.com/api/cron/stuck-transcriptions',
      headers := jsonb_build_object(
        'Content-Type',  'application/json',
        'Authorization', 'Bearer ' || public.cron_secret()
      ),
      body    := '{}'::jsonb
    );
  $$
);

-- CLEANUP-RECORDINGS: apaga áudios de transcrições assinadas há mais de
-- RECORDING_RETENTION_DAYS dias (ver supabase/transcriptions.sql) — 3h da manhã
select cron.schedule(
  'cleanup-old-recordings',
  '0 3 * * *',
  $$
    select net.http_post(
      url     := 'https://medscalebr.com/api/cron/cleanup-recordings',
      headers := jsonb_build_object(
        'Content-Type',  'application/json',
        'Authorization', 'Bearer ' || public.cron_secret()
      ),
      body    := '{}'::jsonb
    );
  $$
);

-- CLEANUP-INSURANCE-CARDS: apaga do Storage as fotos de carteirinha com mais
-- de INSURANCE_CARD_RETENTION_DAYS dias (padrão 90) e marca deleted_at em
-- conversation_attachments (ver supabase/migration_clara_carteirinha_email.sql) — 3h30
select cron.schedule(
  'cleanup-insurance-cards',
  '30 3 * * *',
  $$
    select net.http_post(
      url     := 'https://medscalebr.com/api/cron/cleanup-insurance-cards',
      headers := jsonb_build_object(
        'Content-Type',  'application/json',
        'Authorization', 'Bearer ' || public.cron_secret()
      ),
      body    := '{}'::jsonb
    );
  $$
);

-- CLEANUP-RATE-LIMITS: apaga registros de rate_limit_log com janela expirada
-- há mais de 10min (ver lib/rate-limit/webhook.ts) — a cada 10min. DELETE
-- direto no Postgres, sem HTTP: não há rota envolvida. Registros velhos não
-- causam comportamento incorreto (a próxima mensagem recria a linha via
-- UPSERT), só acúmulo de dados. Também consta em supabase/migration_rate_limit.sql.
select cron.schedule(
  'cleanup-rate-limits',
  '*/10 * * * *',
  $$
    delete from public.rate_limit_log
    where window_start < now() - interval '10 minutes';
  $$
);

-- DAILY-REVENUE-SUMMARY: fechamento de receita do dia no WhatsApp do owner —
-- roda de hora em hora; a rota só envia para os workspaces cujo
-- revenue_settings.daily_summary_hour bate com a hora atual (São Paulo).
-- Só afeta accounts com o módulo "revenue_cycle" ativo.
select cron.schedule(
  'daily-revenue-summary',
  '5 * * * *',
  $$
    select net.http_post(
      url     := 'https://medscalebr.com/api/cron/daily-revenue-summary',
      headers := jsonb_build_object(
        'Content-Type',  'application/json',
        'Authorization', 'Bearer ' || public.cron_secret()
      ),
      body    := '{}'::jsonb
    );
  $$
);

-- META-ADS-SYNC: puxa insights de campanhas do Facebook Ads (workspace_ad_accounts)
-- pra ad_campaigns, uma conta por vez — ver lib/meta/ads-sync.ts. Idempotente
-- (índice uq_ad_campaigns_meta_sync), roda 1x/dia às 6h30; conexão com token
-- expirado é pulada e marcada inválida, as demais seguem normalmente. Só afeta
-- accounts que conectaram o Facebook em /configuracoes.
select cron.schedule(
  'meta-ads-sync',
  '30 6 * * *',
  $$
    select net.http_post(
      url     := 'https://medscalebr.com/api/cron/meta-ads-sync',
      headers := jsonb_build_object(
        'Content-Type',  'application/json',
        'Authorization', 'Bearer ' || public.cron_secret()
      ),
      body    := '{}'::jsonb
    );
  $$
);

-- TISS-BATCHES: faturamento de convênios — gera os lotes XML das operadoras
-- cujo horário programado (health_insurers.batch_weekdays/batch_hour, fuso de
-- São Paulo) é a hora atual, e cria as guias que faltarem para consultas de
-- convênio 'realizado' dos últimos 60 dias. Idempotente: rodar duas vezes na
-- mesma hora não duplica lote nem guia. Só afeta accounts com o módulo
-- "billing" ativo — ver app/api/cron/tiss-batches.
select cron.schedule(
  'tiss-batches',
  '10 * * * *',
  $$
    select net.http_post(
      url     := 'https://medscalebr.com/api/cron/tiss-batches',
      headers := jsonb_build_object(
        'Content-Type',  'application/json',
        'Authorization', 'Bearer ' || public.cron_secret()
      ),
      body    := '{}'::jsonb
    );
  $$
);

-- OUTSOURCED-TIMEOUT: agendamento terceirizado — avisa a equipe quando a
-- clínica parceira não confirma uma solicitação em 4h (uma vez por pendente,
-- external_escalated_at) e cancela pendentes cujo horário já passou. Não muda
-- o status por atraso: se a clínica confirmar depois, confirma normalmente.
-- Ver app/api/cron/outsourced-timeout.
select cron.schedule(
  'outsourced-timeout',
  '20 * * * *',
  $$
    select net.http_post(
      url     := 'https://medscalebr.com/api/cron/outsourced-timeout',
      headers := jsonb_build_object(
        'Content-Type',  'application/json',
        'Authorization', 'Bearer ' || public.cron_secret()
      ),
      body    := '{}'::jsonb
    );
  $$
);

-- ============================================================
-- 3. VERIFICAÇÃO
-- ============================================================

-- O secret bateu com o .env.local/Vercel?
-- select public.cron_secret();

-- Jobs registrados:
-- select jobname, schedule, command, active from cron.job;

-- Remover um job (exemplo):
-- select cron.unschedule('appointment-reminders');

-- Histórico de disparos (pg_net é assíncrono — isto mostra se o *disparo*
-- funcionou, não o resultado da rota; use os logs do Vercel para isso):
-- select jobname, start_time, end_time, status, return_message
-- from cron.job_run_details
-- order by start_time desc
-- limit 50;

-- Só falhas:
-- select jobname, start_time, return_message
-- from cron.job_run_details
-- where status = 'failed'
-- order by start_time desc;

-- META-CONVERSIONS: reenvia LeadSubmitted que falharam para a Meta (Conversions
-- API for Business Messaging) — ver lib/meta/conversions.ts. A cada 30 min; só
-- eventos dos últimos 7 dias com menos de 5 tentativas.
select cron.schedule(
  'meta-conversions',
  '*/30 * * * *',
  $$
    select net.http_post(
      url     := 'https://medscalebr.com/api/cron/meta-conversions',
      headers := jsonb_build_object(
        'Content-Type',  'application/json',
        'Authorization', 'Bearer ' || public.cron_secret()
      ),
      body    := '{}'::jsonb
    );
  $$
);

-- RETURN-REMINDERS: avisa o paciente perto da data do retorno registrado pelo
-- médico. Dias úteis, 10:10 a 15:10 em São Paulo (13 a 18 UTC). Depende de
-- migration_lembrete_retorno.sql e do template return_reminder aprovado.
select cron.schedule(
  'return-reminders',
  '10 13-18 * * 1-5',
  $$
    select net.http_post(
      url     := 'https://medscalebr.com/api/cron/return-reminders',
      headers := jsonb_build_object(
        'Content-Type',  'application/json',
        'Authorization', 'Bearer ' || public.cron_secret()
      ),
      body    := '{}'::jsonb
    );
  $$
);
