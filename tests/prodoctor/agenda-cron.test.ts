import { describe, it, expect, vi, beforeEach } from 'vitest'

const g = vi.hoisted(() => ({ sync: vi.fn() }))
vi.mock('@/lib/supabase/server', () => ({ createAdminClient: () => ({}) }))
vi.mock('@/lib/prodoctor/agenda-sync', () => ({ syncProdoctorAgenda: g.sync }))

import { POST, maxDuration } from '@/app/api/cron/prodoctor-agenda/route'

const req = (body: unknown, auth = 'Bearer segredo-do-cron-de-teste') =>
  new Request('https://app.test/api/cron/prodoctor-agenda', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: auth },
    body: JSON.stringify(body),
  }) as never

beforeEach(() => {
  process.env.CRON_SECRET = 'segredo-do-cron-de-teste'
  g.sync.mockReset()
  g.sync.mockResolvedValue({ full: false, units: [], retentionDeleted: false })
})

describe('POST /api/cron/prodoctor-agenda', () => {
  it('sem o segredo: recusado, sem sincronizar', async () => {
    const res = await POST(req({ full: true }, 'Bearer errado'))
    expect(res.status).toBe(401)
    expect(g.sync).not.toHaveBeenCalled()
  })
  it('o alcance vem do corpo: full true = rodada completa', async () => {
    await POST(req({ full: true }))
    expect(g.sync.mock.calls[0][1]).toMatchObject({ full: true })
  })
  it('sem full (ou false): rodada curta', async () => {
    await POST(req({}))
    expect(g.sync.mock.calls[0][1]).toMatchObject({ full: false })
  })
  it('tempo de função de 300 s', () => {
    expect(maxDuration).toBe(300)
  })
})
