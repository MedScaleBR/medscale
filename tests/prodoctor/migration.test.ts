import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const acc = '00000000-0000-0000-0000-000000000001'
const ws1 = '00000000-0000-0000-0000-0000000000a1'
const ws2 = '00000000-0000-0000-0000-0000000000a2'

describe('migração do ProDoctor', () => {
  let db: PGlite

  beforeAll(async () => {
    const migration = readFileSync(resolve('supabase/migration_prodoctor.sql'), 'utf8')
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
      insert into public.accounts values ('${acc}');
      insert into public.workspaces values ('${ws1}', '${acc}'), ('${ws2}', '${acc}');
    `)
    await db.exec(migration)
    await db.exec(migration)
  })

  afterAll(async () => {
    await db?.close()
  })

  it('aplica duas vezes sem erro', async () => {
    const r = await db.query(`select count(*)::int as n from information_schema.columns where table_name = 'appointments' and column_name like 'prodoctor_%'`)
    expect((r.rows[0] as { n: number }).n).toBe(3)
  })

  it('prodoctor_patients guarda nome normalizado e nascimento do vínculo', async () => {
    const r = await db.query(`select column_name from information_schema.columns
      where table_name = 'prodoctor_patients' and column_name in ('nome_normalizado', 'data_nascimento')`)
    expect(r.rows).toHaveLength(2)
  })

  it('preenche account_id pelo workspace', async () => {
    await db.exec(`insert into public.prodoctor_connections (workspace_id, account_id, api_key_enc, api_password_enc)
      values ('${ws1}', '00000000-0000-0000-0000-0000000000ff', 'k', 'p')`)
    const r = await db.query(`select account_id from public.prodoctor_connections where workspace_id = '${ws1}'`)
    expect((r.rows[0] as { account_id: string }).account_id).toBe(acc)
  })

  it('recusa enabled sem local e médico', async () => {
    await expect(
      db.exec(`insert into public.prodoctor_connections (workspace_id, account_id, enabled, api_key_enc, api_password_enc, local_codigo)
        values ('${ws2}', '${acc}', true, 'k', 'p', null)`),
    ).rejects.toThrow(/check/)
  })

  it('authenticated não lê prodoctor_connections', async () => {
    await db.exec('set role authenticated')
    try {
      await expect(db.query('select * from public.prodoctor_connections')).rejects.toThrow(/permission denied/)
    } finally {
      await db.exec('reset role')
    }
  })
})
