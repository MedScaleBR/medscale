-- Desempenho da RLS de conversas, mensagens e anexos. Mesmas regras de acesso
-- de migration_bot_todas_unidades.sql.
--
-- my_workspace_ids()/my_account_ids() eram executadas de novo em cada linha. Em
-- account com muitas conversas, a consulta do /bot passava do statement_timeout
-- (8s). Dentro de (select ...) o Postgres executa cada função uma vez por
-- consulta. O cast ::uuid[] mantém o "= any(array)". Idempotente.

begin;

drop policy if exists "conversations: workspace members" on public.conversations;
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

drop policy if exists "messages: via conversation" on public.messages;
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

commit;
