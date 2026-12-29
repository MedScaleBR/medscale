-- RQE (Registro de Qualificação de Especialista) no perfil do médico, ao lado
-- do CRM. Opcional; texto livre porque o médico pode ter mais de um
-- ("12345 / 67890"). Não entra nas guias TISS.
-- Idempotente. Rodar ANTES do deploy: sem a coluna, salvar o perfil em
-- Configurações falha inteiro.
alter table public.profiles
  add column if not exists rqe text;
