import { describe, it, expect, beforeEach, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { createSupabaseMock, type SupabaseMock } from '../helpers/supabase-mock'

const g = vi.hoisted(() => ({
  supabase: null as unknown as SupabaseMock,
  afterCallbacks: [] as Array<() => unknown>,
  ensureTemplates: vi.fn(async () => [] as unknown[]),
  isAdmin: true,
}))

vi.mock('next/server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('next/server')>()
  return { ...actual, after: (fn: () => unknown) => g.afterCallbacks.push(fn) }
})
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => g.supabase.client }))
vi.mock('@/lib/whatsapp/templates/ensure', () => ({ ensureTemplates: g.ensureTemplates }))

import { PATCH } from '@/app/api/admin/accounts/[id]/route'
import { POST as SYNC } from '@/app/api/admin/templates/sync/route'

function setup(previousModules: string[]) {
  g.supabase = createSupabaseMock({
    accounts: { select: { data: { modules: previousModules } }, update: { data: { id: 'acc1' } } },
  })
  g.supabase.client.auth.getUser.mockResolvedValue({ data: { user: { id: 'admin-1' } }, error: null })
  g.supabase.client.rpc.mockImplementation(async () => ({ data: g.isAdmin, error: null }))
}

const patch = (body: Record<string, unknown>) =>
  PATCH(new NextRequest('http://localhost/api/admin/accounts/acc1', { method: 'PATCH', body: JSON.stringify(body) }), {
    params: Promise.resolve({ id: 'acc1' }),
  })

beforeEach(() => {
  g.afterCallbacks = []
  g.ensureTemplates.mockClear()
  g.isAdmin = true
})

describe('PATCH /api/admin/accounts/[id] — módulos', () => {
  it('ativar waitlist cria os templates depois da resposta', async () => {
    setup(['dashboard', 'agenda'])
    const res = await patch({ modules: ['dashboard', 'agenda', 'waitlist'] })
    expect(res?.status).toBe(200)
    expect(g.ensureTemplates).not.toHaveBeenCalled()
    for (const cb of g.afterCallbacks) await cb()
    expect(g.ensureTemplates).toHaveBeenCalledWith('acc1')
  })

  it('mexer em outro módulo não dispara nada', async () => {
    setup(['dashboard', 'agenda'])
    await patch({ modules: ['dashboard', 'agenda', 'finance'] })
    expect(g.afterCallbacks).toHaveLength(0)
  })

  it('mudar só o plano nem lê os módulos atuais', async () => {
    setup([])
    await patch({ plan: 'premium' })
    expect(g.supabase.callsTo('accounts', 'select')).toHaveLength(0)
    expect(g.afterCallbacks).toHaveLength(0)
  })
})

describe('POST /api/admin/templates/sync', () => {
  const sync = (body: unknown) =>
    SYNC(new NextRequest('http://localhost/api/admin/templates/sync', { method: 'POST', body: JSON.stringify(body) }))

  it('admin MedScale sincroniza a account', async () => {
    setup([])
    const res = await sync({ accountId: 'acc1' })
    expect(res.status).toBe(200)
    expect(g.ensureTemplates).toHaveBeenCalledWith('acc1')
  })

  it('quem não é admin MedScale recebe 403', async () => {
    setup([])
    g.isAdmin = false
    const res = await sync({ accountId: 'acc1' })
    expect(res.status).toBe(403)
    expect(g.ensureTemplates).not.toHaveBeenCalled()
  })
})
