import { describe, it, expect, beforeEach, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'
import { createSupabaseMock, type SupabaseMock } from '../helpers/supabase-mock'

const g = vi.hoisted(() => ({
  supabase: null as unknown as SupabaseMock,
  isAdmin: true,
  steps: [] as string[],
  failOn: null as string | null,
  templates: { created: [] as string[], existing: [] as string[], failed: [] as { name: string; error: string }[] },
  invalidate: vi.fn(),
  existing: null as null | { wabaId: string; phoneNumberId: string; token: string },
  templatesThrow: false,
  unsubscribeFails: false,
}))

vi.mock('@/lib/supabase/server', () => ({ createAdminClient: () => g.supabase.client, createClient: async () => g.supabase.client }))
vi.mock('@/lib/admin/require-admin', () => ({
  requireMedscaleAdmin: async () =>
    g.isAdmin ? { supabase: g.supabase.client, user: { id: 'admin-1' } } : { error: NextResponse.json({ error: 'Acesso negado' }, { status: 403 }) },
}))
vi.mock('@/lib/crypto', () => ({ encryptToken: (t: string) => `enc:${t}`, decryptToken: (t: string) => t }))
const step = async (name: string, value?: unknown) => {
  g.steps.push(name)
  if (g.failOn === name) throw new Error(`falhou em ${name}`)
  return value
}
vi.mock('@/lib/meta/embedded-signup', () => ({
  isEmbeddedSignupConfigured: () => true,
  exchangeEmbeddedSignupCode: () => step('exchange', 'tok'),
  subscribeAppToWaba: () => step('subscribe'),
  unsubscribeAppFromWaba: async () => {
    await step('unsubscribe')
    if (g.unsubscribeFails) throw new Error('unsub falhou')
  },
  registerPhoneNumber: () => step('register'),
  fetchPhoneNumberInfo: () => step('info', { displayPhoneNumber: '+55 71 3000-0000', verifiedName: 'MedScale' }),
  generatePin: () => '654321',
}))
vi.mock('@/lib/meta/whatsapp-templates', () => ({
  ensureWhatsAppTemplates: async (_w: string, _t: string, list: { name: string }[]) => {
    g.steps.push(`templates:${list.length}`)
    if (g.templatesThrow) throw new Error('boom')
    return g.templates
  },
}))
vi.mock('@/lib/sales/connection', () => ({
  invalidateSalesConnectionCache: g.invalidate,
  getSalesConnection: async () => g.existing,
}))
vi.mock('@sentry/nextjs', () => ({ captureException: vi.fn(), captureMessage: vi.fn() }))

vi.mock('@/lib/sales/meta', () => ({ clearTemplateCache: vi.fn() }))

import * as Sentry from '@sentry/nextjs'
import { POST, DELETE } from '@/app/api/admin/sales/whatsapp/connect/route'
import { POST as RECREATE } from '@/app/api/admin/sales/whatsapp/templates/route'

const req = () =>
  new NextRequest('http://localhost/api/admin/sales/whatsapp/connect', {
    method: 'POST',
    body: JSON.stringify({ code: 'c', waba_id: 'waba-1', phone_number_id: 'pn-1' }),
  })

beforeEach(() => {
  g.isAdmin = true
  g.steps = []
  g.failOn = null
  g.templates = { created: ['a', 'b', 'c'], existing: [], failed: [] }
  g.invalidate.mockClear()
  g.existing = null
  g.templatesThrow = false
  g.unsubscribeFails = false
  vi.mocked(Sentry.captureMessage).mockClear()
  vi.mocked(Sentry.captureException).mockClear()
  g.supabase = createSupabaseMock({ bot_config: { select: { data: null } } })
})

describe('POST connect', () => {
  it('recusa quem não é admin', async () => {
    g.isAdmin = false
    expect((await POST(req())).status).toBe(403)
    expect(g.steps).toEqual([])
  })

  it('faz os passos da Meta, grava a conexão e cria os templates comerciais', async () => {
    const res = await POST(req())
    expect(res.status).toBe(200)
    expect(g.steps).toEqual(['exchange', 'subscribe', 'register', 'info', 'templates:3'])
    const upsert = g.supabase.callsTo('sales_whatsapp_connection', 'upsert')[0]
    expect(upsert.payload).toMatchObject({
      singleton: true, waba_id: 'waba-1', phone_number_id: 'pn-1', meta_token: 'enc:tok',
      whatsapp_pin: 'enc:654321', display_phone_number: '+55 71 3000-0000', connected_by: 'admin-1',
    })
    const seeded = g.supabase.callsTo('sales_whatsapp_connection', 'update')[0]
    expect(seeded.payload).toHaveProperty('templates_seeded_at')
    expect(g.invalidate).toHaveBeenCalled()
  })

  it('não marca templates como criados se algum falhou', async () => {
    g.templates = { created: [], existing: [], failed: [{ name: 'x', error: 'y' }] }
    expect((await POST(req())).status).toBe(200)
    expect(g.supabase.callsTo('sales_whatsapp_connection', 'update')).toHaveLength(0)
  })

  it('recusa número que já é de uma clínica, sem gravar', async () => {
    g.supabase = createSupabaseMock({ bot_config: { select: { data: { account_id: 'acc' } } } })
    expect((await POST(req())).status).toBe(409)
    expect(g.supabase.callsTo('sales_whatsapp_connection', 'upsert')).toHaveLength(0)
  })

  it('recusa o número financeiro da MedScale, sem chamar a Meta', async () => {
    vi.stubEnv('FINANCE_PHONE_NUMBER_ID', 'pn-1')
    try {
      expect((await POST(req())).status).toBe(409)
      expect(g.steps).toEqual([])
      expect(g.supabase.callsTo('sales_whatsapp_connection', 'upsert')).toHaveLength(0)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('reconexão com outra WABA desinscreve a antiga e ainda grava', async () => {
    g.existing = { wabaId: 'old-waba', phoneNumberId: 'old', token: 'old-tok' }
    expect((await POST(req())).status).toBe(200)
    expect(g.steps).toContain('unsubscribe')
    expect(g.supabase.callsTo('sales_whatsapp_connection', 'upsert')).toHaveLength(1)
  })

  it('reconexão com a mesma WABA não desinscreve', async () => {
    g.existing = { wabaId: 'waba-1', phoneNumberId: 'pn-1', token: 'tok' }
    expect((await POST(req())).status).toBe(200)
    expect(g.steps).not.toContain('unsubscribe')
  })

  it('exceção ao criar templates não vira 500 nem marca como criados', async () => {
    g.templatesThrow = true
    expect((await POST(req())).status).toBe(200)
    expect(g.supabase.callsTo('sales_whatsapp_connection', 'update')).toHaveLength(0)
  })

  it('upsert com erro devolve 500 e não desinscreve a WABA antiga', async () => {
    g.existing = { wabaId: 'old-waba', phoneNumberId: 'old', token: 'old-tok' }
    g.supabase = createSupabaseMock({
      bot_config: { select: { data: null } },
      sales_whatsapp_connection: { upsert: { error: { message: 'db' } } },
    })
    expect((await POST(req())).status).toBe(500)
    expect(g.steps).not.toContain('unsubscribe')
  })

  it('erro ao marcar templates como criados continua 200 e avisa o Sentry', async () => {
    g.supabase = createSupabaseMock({
      bot_config: { select: { data: null } },
      sales_whatsapp_connection: { update: { error: { message: 'db' } } },
    })
    expect((await POST(req())).status).toBe(200)
    expect(Sentry.captureMessage).toHaveBeenCalled()
  })

  it('unsubscribe da WABA antiga rejeitado não impede a reconexão', async () => {
    g.existing = { wabaId: 'old-waba', phoneNumberId: 'old', token: 'old-tok' }
    g.unsubscribeFails = true
    expect((await POST(req())).status).toBe(200)
    expect(g.supabase.callsTo('sales_whatsapp_connection', 'upsert')).toHaveLength(1)
    expect(Sentry.captureException).toHaveBeenCalled()
  })

  it('falha da Meta não grava nada', async () => {
    g.failOn = 'register'
    expect((await POST(req())).status).toBe(400)
    expect(g.supabase.callsTo('sales_whatsapp_connection', 'upsert')).toHaveLength(0)
  })
})

describe('DELETE connect', () => {
  it('apaga só a conexão e invalida o cache', async () => {
    expect((await DELETE()).status).toBe(200)
    expect(g.supabase.callsTo('sales_whatsapp_connection', 'delete')).toHaveLength(1)
    expect(g.supabase.callsTo('sales_leads')).toHaveLength(0)
    expect(g.supabase.callsTo('sales_messages')).toHaveLength(0)
    expect(g.invalidate).toHaveBeenCalled()
  })
})

describe('POST templates (recriar)', () => {
  it('erro ao gravar templates_seeded_at devolve 500 com ok:false', async () => {
    g.existing = { wabaId: 'waba-1', phoneNumberId: 'pn-1', token: 'tok' }
    g.supabase = createSupabaseMock({ sales_whatsapp_connection: { update: { error: { message: 'db' } } } })
    const res = await RECREATE()
    expect(res.status).toBe(500)
    expect((await res.json()).ok).toBe(false)
    expect(Sentry.captureMessage).toHaveBeenCalled()
  })
})
