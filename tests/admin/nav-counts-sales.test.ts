import { describe, it, expect } from 'vitest'
import { createSupabaseMock, filterValue } from '../helpers/supabase-mock'
import { getNavCounts } from '@/lib/admin/nav-counts'

describe('getNavCounts', () => {
  it('conta conversas comerciais com mensagem não lida', async () => {
    const mock = createSupabaseMock({ sales_leads: { select: { count: 3 } } })
    const counts = await getNavCounts(mock.client as never)
    expect(counts.unreadConversations).toBe(3)
    expect(filterValue(mock.callsTo('sales_leads', 'select')[0], 'gt', 'unread_count')).toBe(0)
  })
})
