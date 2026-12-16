import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const acc1 = '00000000-0000-0000-0000-000000000001'
const acc2 = '00000000-0000-0000-0000-000000000002'
const ws1 = '00000000-0000-0000-0000-0000000000a1'
const ws2 = '00000000-0000-0000-0000-0000000000a2'
const wsOther = '00000000-0000-0000-0000-0000000000b1'

describe('migração da agenda do ProDoctor', () => {
  let db: PGlite

  beforeAll(async () => {
    db = new PGlite()
    await db.exec(`
      create role anon;
      create role authenticated;
      create table public.accounts (id uuid primary key);
      create table public.workspaces (id uuid primary key, account_id uuid references public.accounts(id));
      create table public.health_insurers (id uuid primary key);
      create table public.patients (id uuid primary key);
      create table public.appointments (id uuid primary key, workspace_id uuid references public.workspaces(id));
      grant usage on schema public to anon, authenticated;
      alter default privileges in schema public grant select on tables to anon, authenticated;
      -- Simula my_workspace_ids(): as unidades visíveis vêm de uma configuração da sessão.
      create function public.my_workspace_ids() returns uuid[] language sql stable as $$
        select coalesce(nullif(current_setting('test.workspaces', true), ''), '{}')::uuid[]
      $$;
      grant execute on function public.my_workspace_ids() to authenticated;
      insert into public.accounts values ('${acc1}'), ('${acc2}');
      insert into public.workspaces values ('${ws1}', '${acc1}'), ('${ws2}', '${acc1}'), ('${wsOther}', '${acc2}');
    `)
    await db.exec(readFileSync(resolve('supabase/migration_prodoctor.sql'), 'utf8'))
    const agenda = readFileSync(resolve('supabase/migration_prodoctor_agenda.sql'), 'utf8')
    await db.exec(agenda)
    await db.exec(agenda)
    await db.exec(`
      insert into public.prodoctor_connections (workspace_id, account_id, enabled, api_key_enc, api_password_enc, local_codigo, usuario_codigo, agenda_sync_enabled)
      values ('${ws1}', '${acc1}', true, 'k', 'p', 3, 7, true), ('${ws2}', '${acc1}', true, 'k', 'p', 3, 8, true),
             ('${wsOther}', '${acc2}', true, 'k2', 'p2', 1, 1, true);
    `)
  })

  afterAll(async () => {
    await db?.close()
  })

  const insertEvent = (ws: string, hour: number, chave = '55') =>
    db.exec(`insert into public.prodoctor_agenda_events
      (workspace_id, account_id, local_codigo, usuario_codigo, starts_at, paciente_codigo, paciente_nome, paciente_chave)
      values ('${ws}', '${acc2}', 3, 7, '2030-01-10 ${String(hour).padStart(2, '0')}:00:00+00', 55, 'Fulano', '${chave}')`)
  const count = async (ws: string) =>
    ((await db.query(`select count(*)::int as n from public.prodoctor_agenda_events where workspace_id = '${ws}'`)).rows[0] as { n: number }).n

  it('aplica duas vezes e cria as colunas novas com a opção desligada por padrão', async () => {
    const r = await db.query(`select column_name, column_default from information_schema.columns
      where table_name = 'prodoctor_connections' and column_name like 'agenda_%' order by column_name`)
    expect(r.rows.map((x) => (x as { column_name: string }).column_name)).toEqual([
      'agenda_sync_enabled', 'agenda_sync_started_at', 'agenda_synced_at',
    ])
    expect((r.rows[0] as { column_default: string }).column_default).toBe('false')
  })

  it('account_id do evento sempre vem da unidade', async () => {
    await insertEvent(ws1, 9)
    const r = await db.query(`select account_id from public.prodoctor_agenda_events where workspace_id = '${ws1}'`)
    expect((r.rows[0] as { account_id: string }).account_id).toBe(acc1)
  })

  it('o mesmo horário e paciente não duplica', async () => {
    await expect(insertEvent(ws1, 9)).rejects.toThrow(/duplicate|unique/)
  })

  it('RLS: só lê unidades visíveis; não lê outra account; não grava', async () => {
    await insertEvent(wsOther, 10)
    await db.exec(`set role authenticated; select set_config('test.workspaces', '{${ws1}}', false);`)
    try {
      const r = await db.query(`select workspace_id from public.prodoctor_agenda_events`)
      expect(r.rows.map((x) => (x as { workspace_id: string }).workspace_id)).toEqual([ws1])
      await expect(insertEvent(ws1, 11, 'x')).rejects.toThrow(/permission denied/)
      await expect(db.exec(`delete from public.prodoctor_agenda_events`)).rejects.toThrow(/permission denied/)
      await expect(db.query(`select * from public.prodoctor_connections`)).rejects.toThrow(/permission denied/)
    } finally {
      await db.exec(`reset role; select set_config('test.workspaces', '', false);`)
    }
  })

  it('atualizar sem mudar nada relevante mantém as importadas', async () => {
    await db.exec(`update public.prodoctor_connections set agenda_synced_at = now() where workspace_id = '${ws1}'`)
    expect(await count(ws1)).toBe(1)
  })

  it('desligar a opção apaga as importadas só daquela unidade', async () => {
    await insertEvent(ws2, 9)
    await db.exec(`update public.prodoctor_connections set agenda_sync_enabled = false where workspace_id = '${ws2}'`)
    expect(await count(ws2)).toBe(0)
    expect(await count(ws1)).toBe(1)
  })

  it('trocar o médico apaga as importadas', async () => {
    await db.exec(`update public.prodoctor_connections set usuario_codigo = 9 where workspace_id = '${ws1}'`)
    expect(await count(ws1)).toBe(0)
  })

  it('desligar a conexão ou apagá-la também apaga', async () => {
    await insertEvent(ws1, 12)
    await db.exec(`update public.prodoctor_connections set enabled = false where workspace_id = '${ws1}'`)
    expect(await count(ws1)).toBe(0)
    await db.exec(`update public.prodoctor_connections set enabled = true where workspace_id = '${ws1}'`)
    await insertEvent(ws1, 13)
    await db.exec(`delete from public.prodoctor_connections where workspace_id = '${ws1}'`)
    expect(await count(ws1)).toBe(0)
  })
})
