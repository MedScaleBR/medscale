-- Sexo do paciente: o ProDoctor recusa cadastro novo sem ele.
-- Nas unidades com ProDoctor, a Clara deduz pelo nome (e pergunta na dúvida); a equipe informa ao marcar pelo painel.
-- Rode no SQL Editor (dev e prod) ANTES do deploy. Idempotente. As policies de
-- RLS de patients já cobrem a coluna.
alter table public.patients
  add column if not exists sex text check (sex is null or sex in ('feminino', 'masculino'));
