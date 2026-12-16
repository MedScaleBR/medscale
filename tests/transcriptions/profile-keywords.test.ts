import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { describe, it, expect, beforeEach, afterAll, beforeAll, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { createSupabaseMock, filterValue, type SupabaseMock } from '../helpers/supabase-mock'

const g = vi.hoisted(() => ({ supabase: null as unknown as SupabaseMock }))

vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => g.supabase.client,
  createAdminClient: () => g.supabase.client,
}))

import { PATCH } from '@/app/api/profile/route'

function setup(user = true) {
  g.supabase = createSupabaseMock({ profiles: { update: { data: { id: 'u1' } } } })
  g.supabase.client.auth.getUser.mockResolvedValue({ data: { user: user ? { id: 'u1' } : null }, error: null })
  return g.supabase
}

const patch = (body: unknown) =>
  PATCH(
    new NextRequest('https://app.test/api/profile', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  )

describe('PATCH /api/profile — vocabulário da transcrição', () => {
  beforeEach(() => setup())

  it('salva os termos limpos, sem repetidos, só no perfil de quem está logado', async () => {
    const s = setup()
    const res = await patch({ transcription_keywords: [' Tirzepatida ', 'tirzepatida', '', 'Fórmula <manipulada>'] })

    expect(res.status).toBe(200)
    const update = s.callsTo('profiles', 'update')[0]
    expect(update.payload).toEqual({ transcription_keywords: ['Tirzepatida', 'Fórmula manipulada'] })
    expect(filterValue(update, 'eq', 'id')).toBe('u1')
  })

  it('salvar só os termos não mexe nos outros campos do perfil', async () => {
    const s = setup()
    await patch({ transcription_keywords: ['Tirzepatida'] })
    expect(Object.keys(s.callsTo('profiles', 'update')[0].payload as object)).toEqual(['transcription_keywords'])
  })

  it('salvar o perfil sem mandar os termos não apaga os termos', async () => {
    const s = setup()
    await patch({ full_name: 'Dra. Ana' })
    expect(s.callsTo('profiles', 'update')[0].payload).not.toHaveProperty('transcription_keywords')
  })

  it('termo comprido demais volta 400 e nada é gravado', async () => {
    const s = setup()
    const res = await patch({ transcription_keywords: ['x'.repeat(61)] })
    expect(res.status).toBe(400)
    expect((await res.json()).error).toMatch(/até 60 caracteres/)
    expect(s.callsTo('profiles', 'update')).toHaveLength(0)
  })

  it('sem sessão recebe 401', async () => {
    setup(false)
    expect((await patch({ transcription_keywords: [] })).status).toBe(401)
  })
})

describe('migration do vocabulário da transcrição', () => {
  let db: PGlite

  beforeAll(async () => {
    const migration = readFileSync(resolve('supabase/migration_transcription_keywords.sql'), 'utf8')
    db = new PGlite()
    await db.exec(`create table public.profiles (id uuid primary key, full_name text not null);
      insert into public.profiles values ('00000000-0000-0000-0000-000000000001', 'Ana');`)
    await db.exec(migration)
    await db.exec(migration)
  })

  afterAll(async () => {
    await db?.close()
  })

  it('aplica duas vezes e perfis existentes começam sem termos', async () => {
    const r = await db.query(`select transcription_keywords from public.profiles`)
    expect(r.rows).toEqual([{ transcription_keywords: [] }])
  })

  it('schema.sql traz a mesma coluna', () => {
    const schema = readFileSync(resolve('supabase/schema.sql'), 'utf8')
    expect(schema).toMatch(/transcription_keywords\s+text\[\] not null default '\{\}'/)
  })
})
