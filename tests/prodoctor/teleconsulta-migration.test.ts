import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const ws = '00000000-0000-0000-0000-0000000000a1'
const appt = '00000000-0000-0000-0000-0000000000c1'

describe('migração da teleconsulta', () => {
  let db: PGlite
  const sql = readFileSync(resolve('supabase/migration_prodoctor_teleconsulta.sql'), 'utf8')

  beforeAll(async () => {
    db = new PGlite()
    await db.exec(`
      create table public.prodoctor_connections (workspace_id uuid primary key);
      create table public.appointments (id uuid primary key);
      insert into public.prodoctor_connections values ('${ws}');
      insert into public.appointments values ('${appt}');
    `)
    await db.exec(sql)
    await db.exec(sql)
  })
  afterAll(async () => { await db?.close() })

  it('unidades existentes ficam com a opção desligada e consultas antigas sem modalidade', async () => {
    expect((await db.query('select teleconsulta_enabled from public.prodoctor_connections')).rows).toEqual([{ teleconsulta_enabled: false }])
    expect((await db.query('select modality from public.appointments')).rows).toEqual([{ modality: null }])
  })

  it('só aceita presencial ou teleconsulta', async () => {
    await db.exec(`update public.appointments set modality = 'teleconsulta'`)
    await db.exec(`update public.appointments set modality = 'presencial'`)
    await expect(db.exec(`update public.appointments set modality = 'hibrida'`)).rejects.toThrow(/check/)
  })

  it('schema.sql tem o mesmo SQL', () => {
    const norm = (s: string) => s.replace(/\r\n/g, '\n').trim()
    const body = norm(sql).slice(norm(sql).indexOf('alter table'))
    expect(norm(readFileSync(resolve('supabase/schema.sql'), 'utf8'))).toContain(body)
  })
})
