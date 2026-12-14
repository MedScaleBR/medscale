import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createSupabaseMock, type SupabaseMock } from '../helpers/supabase-mock'

const g = vi.hoisted(() => ({ supabase: null as unknown as SupabaseMock }))
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => g.supabase.client,
  createAdminClient: () => g.supabase.client,
}))
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }))

import { membershipSignature, type MembershipSignatureRow } from '@/lib/session/membership-signature'
import { GET } from '@/app/api/session/signature/route'

function row(accountId: string, overrides: Partial<MembershipSignatureRow> = {}): MembershipSignatureRow {
  return {
    role: 'member',
    module_overrides: null,
    workspace_ids: null,
    account: {
      id: accountId,
      is_active: true,
      modules: ['agenda'],
      workspaces: [{ id: `${accountId}-w1`, is_active: true }],
    },
    ...overrides,
  }
}

describe('membershipSignature', () => {
  it('muda quando o usuário é atribuído a uma nova account', () => {
    expect(membershipSignature([row('a1')])).not.toBe(membershipSignature([row('a1'), row('a2')]))
  })

  it('muda quando papel, módulos ou unidades liberadas mudam', () => {
    const base = membershipSignature([row('a1')])
    expect(membershipSignature([row('a1', { role: 'admin' })])).not.toBe(base)
    expect(membershipSignature([row('a1', { module_overrides: ['agenda'] })])).not.toBe(base)
    expect(membershipSignature([row('a1', { workspace_ids: ['a1-w1'] })])).not.toBe(base)
  })

  it('não depende da ordem das linhas e ignora accounts inativas', () => {
    const inactive = row('a3', { account: { id: 'a3', is_active: false, modules: [], workspaces: [] } })
    expect(membershipSignature([row('a2'), row('a1'), inactive])).toBe(membershipSignature([row('a1'), row('a2')]))
  })

  it('sem memberships é string vazia', () => {
    expect(membershipSignature([])).toBe('')
  })
})

describe('GET /api/session/signature', () => {
  beforeEach(() => {
    g.supabase = createSupabaseMock({ memberships: { select: { data: [row('a1'), row('a2')] } } })
  })

  it('devolve a assinatura das memberships ativas do usuário logado', async () => {
    g.supabase.client.auth.getUser.mockResolvedValue({ data: { user: { id: 'u1' } }, error: null })
    const res = await GET()
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ signature: membershipSignature([row('a1'), row('a2')]) })
    const [call] = g.supabase.callsTo('memberships', 'select')
    expect(call.filters).toContainEqual(['eq', 'user_id', 'u1'])
    expect(call.filters).toContainEqual(['eq', 'status', 'active'])
  })

  it('401 sem usuário logado', async () => {
    g.supabase.client.auth.getUser.mockResolvedValue({ data: { user: null }, error: null })
    expect((await GET()).status).toBe(401)
  })
})
