import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createSupabaseMock, filterValue, type SupabaseMock } from '../helpers/supabase-mock'

const g = vi.hoisted(() => ({
  supabase: null as unknown as SupabaseMock,
  send: vi.fn(),
}))
vi.mock('@/lib/supabase/server', () => ({ createAdminClient: () => g.supabase.client }))
vi.mock('@/lib/push/vapid', () => ({ pushConfigured: true, webpush: { sendNotification: g.send } }))

import { sendSalesPush } from '@/lib/sales/push'

const payload = { title: 'Ana', body: 'oi', url: '/admin/conversas?lead=l1' }

beforeEach(() => {
  g.send.mockReset()
  g.supabase = createSupabaseMock({
    medscale_admins: { select: { data: [{ user_id: 'a1' }, { user_id: 'a2' }] } },
    sales_push_subscriptions: {
      select: { data: [{ id: 's1', endpoint: 'e1', p256dh: 'p', auth: 'a' }, { id: 's2', endpoint: 'e2', p256dh: 'p', auth: 'a' }] },
    },
  })
})

describe('sendSalesPush', () => {
  it('envia só para inscrições de admins da MedScale', async () => {
    g.send.mockResolvedValue({})
    await sendSalesPush(payload)
    const subs = g.supabase.callsTo('sales_push_subscriptions', 'select')[0]
    expect(filterValue(subs, 'in', 'user_id')).toEqual(['a1', 'a2'])
    expect(g.send).toHaveBeenCalledTimes(2)
    expect(JSON.parse(g.send.mock.calls[0][1])).toEqual(payload)
    expect(g.supabase.callsTo('memberships')).toHaveLength(0)
    expect(g.supabase.callsTo('push_subscriptions')).toHaveLength(0)
  })

  it('apaga inscrição expirada (410) e segue com as outras', async () => {
    g.send.mockRejectedValueOnce({ statusCode: 410 }).mockResolvedValueOnce({})
    await sendSalesPush(payload)
    const del = g.supabase.callsTo('sales_push_subscriptions', 'delete')
    expect(del).toHaveLength(1)
    expect(filterValue(del[0], 'eq', 'id')).toBe('s1')
  })

  it('sem admins não consulta inscrições', async () => {
    g.supabase = createSupabaseMock({ medscale_admins: { select: { data: [] } } })
    await sendSalesPush(payload)
    expect(g.supabase.callsTo('sales_push_subscriptions')).toHaveLength(0)
  })

  it('nunca lança', async () => {
    g.supabase = createSupabaseMock({ medscale_admins: { select: () => { throw new Error('caiu') } } })
    await expect(sendSalesPush(payload)).resolves.toBeUndefined()
  })
})
