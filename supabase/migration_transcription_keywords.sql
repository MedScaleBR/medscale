-- Vocabulário da transcrição: termos que o médico cadastra em Configurações
-- (remédio manipulado, sigla da clínica...) e que vão para o gpt-transcribe
-- junto com o histórico do paciente e as listas por especialidade
-- (lib/transcriptions/keywords). Vale para as gravações que ele fizer.
-- Idempotente. Rodar ANTES do deploy: a tela de Configurações lê esta coluna.

alter table public.profiles
  add column if not exists transcription_keywords text[] not null default '{}';
