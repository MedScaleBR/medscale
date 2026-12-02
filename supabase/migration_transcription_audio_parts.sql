-- Migração incremental: gravação de consulta em partes (teto de 90 min).
-- Rode isto no SQL Editor do Supabase — NÃO rode supabase/schema.sql
-- inteiro, pois aquele arquivo é "drop and recreate" e apagaria todos os
-- dados existentes. Este arquivo só ADICIONA a coluna nova.
--
-- O conteúdo abaixo também já foi incorporado em supabase/schema.sql, que
-- continua sendo a fonte de verdade para reconstruções completas do zero.
--
-- O navegador fecha um arquivo a cada 20 min de gravação e sobe cada parte
-- separada (ver lib/transcriptions/recording-limits.ts). audio_parts guarda
-- todas, na ordem; audio_path continua sendo a primeira, e linhas antigas
-- ficam com audio_parts null (lidas só por audio_path).

alter table public.transcriptions
  add column if not exists audio_parts text[];
