import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const acc1 = '00000000-0000-0000-0000-000000000001'
const acc2 = '00000000-0000-0000-0000-000000000002'
const ws1 = '00000000-0000-0000-0000-0000000000a1'
const ws2 = '00000000-0000-0000-0000-0000000000a2'
const wsOther = '00000000-0000-0000-0000-0000000000b1'
const read = (f: string) => readFileSync(resolve(f), 'utf8').replace(/\r\n/g, '\n')

describe('migração do lembrete de retorno', () => {
  let db: PGlite

  beforeAll(async () => {
    db = new PGlite()
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create schema auth; create table auth.users (id uuid primary key);
      create table public.accounts (id uuid primary key);
      create table public.workspaces (id uuid primary key, account_id uuid references public.accounts(id));
      grant usage on schema public to anon, authenticated;
      alter default privileges in schema public grant select on tables to anon, authenticated;
      create function public.my_workspace_ids() returns uuid[] language sql stable as $$
        select coalesce(nullif(current_setting('test.workspaces', true), ''), '{}')::uuid[]
      $$;
      insert into public.accounts values ('${acc1}'), ('${acc2}');
      insert into public.workspaces values ('${ws1}', '${acc1}'), ('${ws2}', '${acc1}'), ('${wsOther}', '${acc2}');
    `)
    const sql = read('supabase/migration_lembrete_retorno.sql')
    await db.exec(sql)
    await db.exec(sql)
  })
  afterAll(async () => { await db?.close() })
  beforeEach(async () => { await db.exec('delete from public.return_reminders; delete from public.return_reminder_opt_outs;') })

  const add = async (ws = ws1, opts: { key?: string; consent?: boolean } = {}) => {
    const consent = opts.consent ?? true
    const r = await db.query<{ id: string }>(`insert into public.return_reminders
      (workspace_id, account_id, patient_name, patient_phone, phone_key, patient_key, due_date, send_from, consent, consent_at)
      values ('${ws}', '${acc2}', 'Maria', '5511988887777', '551188887777', '${opts.key ?? '551188887777|maria'}',
        '2027-03-28', '2027-03-13', ${consent}, ${consent ? 'now()' : 'null'}) returning id`)
    return r.rows[0].id
  }
  const claim = async (id: string, attempt: number) =>
    (await db.query<{ id: string | null }>(`select public.claim_return_reminder_send('${id}', ${attempt}) as id`)).rows[0].id
  const setSend = (id: string, set: string) => db.exec(`update public.return_reminder_sends set ${set} where reminder_id = '${id}'`)

  it('schema.sql traz o mesmo SQL', () => {
    const sql = read('supabase/migration_lembrete_retorno.sql')
    expect(read('supabase/schema.sql')).toContain(sql.slice(sql.indexOf('create table if not exists')).trim())
  })

  it('a mesma tentativa só é reservada uma vez, mesmo com pedidos simultâneos', async () => {
    const id = await add()
    const got = await Promise.all([claim(id, 1), claim(id, 1), claim(id, 1)])
    expect(got.filter(Boolean)).toHaveLength(1)
  })

  it('resultado incerto (reserved) nunca libera outro envio', async () => {
    const id = await add()
    await claim(id, 1)
    await setSend(id, `reserved_at = now() - interval '30 days'`)
    expect(await claim(id, 1)).toBeNull()
    expect(await claim(id, 2)).toBeNull()
  })

  it('segunda tentativa só 7 dias depois da primeira enviada, e uma única vez', async () => {
    const id = await add()
    await claim(id, 1)
    await setSend(id, `status = 'sent', reserved_at = now() - interval '6 days'`)
    expect(await claim(id, 2)).toBeNull()
    await setSend(id, `reserved_at = now() - interval '7 days 1 hour'`)
    expect(await claim(id, 2)).not.toBeNull()
    expect(await claim(id, 2)).toBeNull()
    expect(await claim(id, 3)).toBeNull()
  })

  it('recusado pela Meta pode ser tentado de novo só no dia seguinte', async () => {
    const id = await add()
    await claim(id, 1)
    await setSend(id, `status = 'failed'`)
    expect(await claim(id, 1)).toBeNull()
    await setSend(id, `reserved_at = now() - interval '21 hours'`)
    expect(await claim(id, 1)).not.toBeNull()
  })

  it('o mesmo paciente em outra unidade não recebe dois avisos; outra pessoa do mesmo telefone recebe', async () => {
    expect(await claim(await add(ws1), 1)).not.toBeNull()
    expect(await claim(await add(ws2), 1)).toBeNull()
    expect(await claim(await add(ws1, { key: '551188887777|joao' }), 1)).not.toBeNull()
  })

  it('sem aceite, encerrado ou com pedido para não receber: não reserva', async () => {
    expect(await claim(await add(ws1, { consent: false }), 1)).toBeNull()
    const closed = await add(ws1, { key: 'x' })
    await db.exec(`update public.return_reminders set status = 'closed' where id = '${closed}'`)
    expect(await claim(closed, 1)).toBeNull()
    const open = await add(ws1, { key: 'y' })
    await db.exec(`insert into public.return_reminder_opt_outs values ('${acc1}', '551188887777', 'button')`)
    expect(await claim(open, 1)).toBeNull()
  })

  it('um retorno em aberto por paciente e account_id sempre da unidade', async () => {
    const id = await add()
    await expect(add()).rejects.toThrow(/duplicate|unique/)
    const r = await db.query<{ account_id: string }>(`select account_id from public.return_reminders where id = '${id}'`)
    expect(r.rows[0].account_id).toBe(acc1)
  })

  it('RLS: lê só as próprias unidades, não grava e não reserva envio', async () => {
    const mine = await add(ws1)
    const other = await add(wsOther)
    await claim(mine, 1)
    await claim(other, 1)
    await db.exec(`set role authenticated; select set_config('test.workspaces', '{${ws1}}', false);`)
    try {
      expect((await db.query(`select id from public.return_reminders`)).rows).toEqual([{ id: mine }])
      expect((await db.query(`select reminder_id from public.return_reminder_sends`)).rows).toEqual([{ reminder_id: mine }])
      await expect(db.query(`select * from public.return_reminder_opt_outs`)).rejects.toThrow(/permission denied/)
      await expect(db.exec(`update public.return_reminders set consent = false`)).rejects.toThrow(/permission denied/)
      await expect(claim(mine, 1)).rejects.toThrow(/permission denied/)
    } finally {
      await db.exec(`reset role; select set_config('test.workspaces', '', false);`)
    }
  })
})
