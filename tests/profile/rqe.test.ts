import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { describe, it, expect, afterAll, beforeAll, beforeEach, vi } from 'vitest'
import { NextRequest } from 'next/server'

// GET e PATCH rodam contra uma tabela real (PGlite, já com a migration), para
// provar salvar, recarregar e limpar — e não só o que foi mandado ao banco.
const g = vi.hoisted(() => ({ db: null as unknown as PGlite, userId: null as string | null }))

const ME = '00000000-0000-0000-0000-000000000001'
const OTHER = '00000000-0000-0000-0000-000000000002'

vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: g.userId ? { id: g.userId } : null }, error: null }) },
    from: () => ({
      select: () => ({
        eq: (_column: string, id: string) => ({
          single: async () => {
            const r = await g.db.query('select * from public.profiles where id = $1', [id])
            return { data: r.rows[0], error: null }
          },
        }),
      }),
      update: (values: Record<string, unknown>) => ({
        eq: (_column: string, id: string) => ({
          select: () => ({
            single: async () => {
              const set = Object.keys(values).map((key, i) => `"${key}" = $${i + 2}`)
              const r = await g.db.query(
                `update public.profiles set ${set.join(', ')} where id = $1 returning *`,
                [id, ...Object.values(values)]
              )
              return { data: r.rows[0], error: null }
            },
          }),
        }),
      }),
    }),
  }),
}))

import { GET, PATCH } from '@/app/api/profile/route'

const patch = (body: unknown) =>
  PATCH(new NextRequest('https://app.test/api/profile', { method: 'PATCH', body: JSON.stringify(body) }))
const reload = async () => (await GET()).json()

beforeAll(async () => {
  const migration = readFileSync(resolve('supabase/migration_profile_rqe.sql'), 'utf8')
  g.db = new PGlite()
  await g.db.exec(`create table public.profiles (id uuid primary key, full_name text not null, crm text);
    insert into public.profiles values ('${ME}', 'Dra. Ana', '123456'), ('${OTHER}', 'Dr. Beto', '654321');`)
  await g.db.exec(migration)
  await g.db.exec(migration)
})

afterAll(async () => {
  await g.db?.close()
})

beforeEach(async () => {
  g.userId = ME
  await g.db.exec(`update public.profiles set rqe = null, crm = '123456'`)
})

describe('/api/profile — RQE', () => {
  it('salva mais de um RQE e devolve o mesmo valor ao recarregar', async () => {
    expect((await reload()).rqe).toBeNull()
    expect((await patch({ rqe: ' 12345 / 67890 ' })).status).toBe(200)
    expect(await reload()).toMatchObject({ rqe: '12345 / 67890', crm: '123456', full_name: 'Dra. Ana' })
  })

  it('campo vazio ou só com espaços limpa o RQE', async () => {
    for (const empty of ['', '   ']) {
      await patch({ rqe: '12345' })
      expect((await reload()).rqe).toBe('12345')
      expect((await patch({ rqe: empty })).status).toBe(200)
      expect((await reload()).rqe).toBeNull()
    }
  })

  it('salvar outro campo não apaga o RQE', async () => {
    await patch({ rqe: '12345' })
    await patch({ crm: '999' })
    expect(await reload()).toMatchObject({ rqe: '12345', crm: '999' })
  })

  it('corta em 60 caracteres e troca quebra de linha por espaço', async () => {
    await patch({ rqe: '12345\n67890' })
    expect((await reload()).rqe).toBe('12345 67890')
    await patch({ rqe: '1'.repeat(80) })
    expect((await reload()).rqe).toHaveLength(60)
  })

  it('só altera o perfil de quem está logado', async () => {
    await patch({ rqe: '12345', id: OTHER })
    g.userId = OTHER
    expect((await reload()).rqe).toBeNull()
  })

  it('sem sessão recebe 401 e nada é gravado', async () => {
    g.userId = null
    expect((await patch({ rqe: '12345' })).status).toBe(401)
    g.userId = ME
    expect((await reload()).rqe).toBeNull()
  })
})
