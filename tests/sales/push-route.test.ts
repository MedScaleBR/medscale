import { describe, it, expect, beforeEach, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'
import { createSupabaseMock, filterValue, type SupabaseMock } from '../helpers/supabase-mock'

const g = vi.hoisted(() => ({ supabase: null as unknown as SupabaseMock, isAdmin: true }))
vi.mock('@/lib/admin/require-admin', () => ({
  requireMedscaleAdmin: async () =>
    g.isAdmin ? { supabase: g.supabase.client, user: { id: 'u1' } } : { error: NextResponse.json({}, { status: 403 }) },
}))

import { POST, DELETE } from '@/app/api/admin/sales/push/route'

const req = (method: string, body: unknown) => new NextRequest('http://x/api/admin/sales/push', { method, body: JSON.stringify(body) })

beforeEach(() => {
  g.isAdmin = true
  g.supabase = createSupabaseMock()
})

describe('/api/admin/sales/push', () => {
  it('só admin', async () => {
    g.isAdmin = false
    expect((await POST(req('POST', {}))).status).toBe(403)
  })
  it('grava a inscrição do próprio usuário', async () => {
    const res = await POST(req('POST', { endpoint: 'https://push/e1', keys: { p256dh: 'p', auth: 'a' }, userAgent: 'iPhone' }))
    expect(res.status).toBe(201)
    const up = g.supabase.callsTo('sales_push_subscriptions', 'upsert')[0]
    expect(up.payload).toEqual({ user_id: 'u1', endpoint: 'https://push/e1', p256dh: 'p', auth: 'a', user_agent: 'iPhone' })
    expect(up.options).toEqual({ onConflict: 'endpoint' })
  })
  it('valida as chaves', async () => {
    expect((await POST(req('POST', { endpoint: 'e' }))).status).toBe(400)
  })
  it('remove a inscrição do próprio usuário', async () => {
    expect((await DELETE(req('DELETE', { endpoint: 'https://push/e1' }))).status).toBe(200)
    const del = g.supabase.callsTo('sales_push_subscriptions', 'delete')[0]
    expect(filterValue(del, 'eq', 'endpoint')).toBe('https://push/e1')
    expect(filterValue(del, 'eq', 'user_id')).toBe('u1')
  })
})
