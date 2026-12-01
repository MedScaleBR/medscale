-- Uma conversa por paciente por account (índice único).
--
-- Paciente novo numa conta com saudação automática no app do WhatsApp Business
-- (coexistência): a mensagem dele e o echo da saudação chegam no mesmo instante
-- e os dois criavam a conversa. Nasciam duas — a pausa do echo numa, o histórico
-- da Clara na outra — e a Clara parava de responder na segunda mensagem do
-- paciente (ex.: ele dizia o convênio e ficava sem resposta).
--
-- 1. Junta as duplicadas: fica a MAIS NOVA (started_at), que é a que o código
--    já usa (getOrCreateConversation pega a última). Mensagens, anexos, logs de
--    handoff e atribuições da mais antiga passam para ela; unidade e consulta
--    da mais antiga preenchem o que faltar na mais nova.
-- 2. Cria o índice único (account_id, patient_phone). Com ele, a segunda
--    criação concorrente falha com 23505 e o código busca a que ganhou.
--
-- Rodar avulso no SQL Editor do Supabase. Idempotente. Aplicar ANTES do deploy.
-- Já aplicada em produção (01/12/2026): 16 pares juntados, índice criado.

begin;

create temp table conversation_merge on commit drop as
select c.id as old_id, k.keep_id
from public.conversations c
join (
  select distinct on (account_id, patient_phone)
    account_id, patient_phone, id as keep_id
  from public.conversations
  order by account_id, patient_phone, started_at desc, id desc
) k on k.account_id = c.account_id and k.patient_phone = c.patient_phone
where c.id <> k.keep_id;

update public.messages t set conversation_id = m.keep_id
from conversation_merge m where t.conversation_id = m.old_id;

update public.conversation_attachments t set conversation_id = m.keep_id
from conversation_merge m where t.conversation_id = m.old_id;

update public.handoff_logs t set conversation_id = m.keep_id
from conversation_merge m where t.conversation_id = m.old_id;

-- idx_lead_attr_conversation é único em (conversation_id, source_id): se a
-- mais nova já tem a mesma origem, a da mais antiga é repetida.
delete from public.lead_attributions t
using conversation_merge m
where t.conversation_id = m.old_id
  and exists (
    select 1 from public.lead_attributions k
    where k.conversation_id = m.keep_id and k.source_id = t.source_id
  );

update public.lead_attributions t set conversation_id = m.keep_id
from conversation_merge m where t.conversation_id = m.old_id;

update public.conversations k set
  workspace_id = coalesce(k.workspace_id, o.workspace_id),
  appointment_id = coalesce(k.appointment_id, o.appointment_id),
  patient_id = coalesce(k.patient_id, o.patient_id),
  started_at = least(k.started_at, o.started_at)
from conversation_merge m
join public.conversations o on o.id = m.old_id
where k.id = m.keep_id;

delete from public.conversations c
using conversation_merge m where c.id = m.old_id;

create unique index if not exists conversations_account_phone_key
  on public.conversations (account_id, patient_phone);

commit;
