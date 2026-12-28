-- Teleconsulta pelo ProDoctor: opção por unidade e modalidade da consulta.
-- Idempotente. Depende de migration_prodoctor.sql.
-- Aplicar antes de ligar "Atende teleconsulta" em alguma unidade. Sem ela, o
-- código segue como antes e a opção não aparece na tela.

alter table public.prodoctor_connections
  add column if not exists teleconsulta_enabled boolean not null default false;

-- null: consulta sem modalidade informada (as antigas e as das outras unidades).
alter table public.appointments
  add column if not exists modality text check (modality in ('presencial', 'teleconsulta'));
