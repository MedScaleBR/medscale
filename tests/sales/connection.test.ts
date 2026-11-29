import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createSupabaseMock, type SupabaseMock } from '../helpers/supabase-mock'

const g = vi.hoisted(() => ({ supabase: null as unknown as SupabaseMock }))
vi.mock('@/lib/supabase/server', () => ({ createAdminClient: () => g.supabase.client }))
vi.mock('@/lib/crypto', () => ({ decryptToken: (t: string) => t.replace(/^enc:/, '') }))

import { getSalesConnection, getSalesPhoneNumberId, invalidateSalesConnectionCache } from '@/lib/sales/connection'

const row = {
  waba_id: 'waba', phone_number_id: 'pn-vendas', display_phone_number: '+55 71 3000-0000',
  verified_name: 'MedScale', meta_token: 'enc:tok', templates_seeded_at: null,
}

beforeEach(() => {
  invalidateSalesConnectionCache()
  g.supabase = createSupabaseMock({ sales_whatsapp_connection: { select: { data: row } } })
})

describe('conexão comercial', () => {
  it('devolve a conexão com o token decifrado', async () => {
    await expect(getSalesConnection()).resolves.toEqual({
      wabaId: 'waba', phoneNumberId: 'pn-vendas', displayPhoneNumber: '+55 71 3000-0000',
      verifiedName: 'MedScale', token: 'tok', templatesSeededAt: null,
    })
  })

  it('sem conexão devolve null', async () => {
    g.supabase = createSupabaseMock({ sales_whatsapp_connection: { select: { data: null } } })
    await expect(getSalesConnection()).resolves.toBeNull()
  })

  it('cacheia o phone_number_id até invalidar', async () => {
    await expect(getSalesPhoneNumberId()).resolves.toBe('pn-vendas')
    await getSalesPhoneNumberId()
    expect(g.supabase.callsTo('sales_whatsapp_connection')).toHaveLength(1)
    invalidateSalesConnectionCache()
    await getSalesPhoneNumberId()
    expect(g.supabase.callsTo('sales_whatsapp_connection')).toHaveLength(2)
  })

  it('erro de banco lança e não cacheia', async () => {
    g.supabase = createSupabaseMock({ sales_whatsapp_connection: { select: { data: null, error: { message: 'x' } } } })
    await expect(getSalesPhoneNumberId()).rejects.toThrow(/lookup failed/)
    await expect(getSalesPhoneNumberId()).rejects.toThrow()
    expect(g.supabase.callsTo('sales_whatsapp_connection')).toHaveLength(2)
  })

  it('fresh ignora o cache (null cacheado e depois conectado)', async () => {
    g.supabase = createSupabaseMock({ sales_whatsapp_connection: { select: { data: null } } })
    await expect(getSalesPhoneNumberId()).resolves.toBeNull()
    g.supabase = createSupabaseMock({ sales_whatsapp_connection: { select: { data: { phone_number_id: 'pn-vendas' } } } })
    await expect(getSalesPhoneNumberId()).resolves.toBeNull()
    await expect(getSalesPhoneNumberId({ fresh: true })).resolves.toBe('pn-vendas')
    await expect(getSalesPhoneNumberId()).resolves.toBe('pn-vendas')
  })
})
