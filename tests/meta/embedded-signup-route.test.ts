import { describe, it, expect, beforeEach, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { createSupabaseMock, type SupabaseMock } from '../helpers/supabase-mock'

const g = vi.hoisted(() => ({
  supabase: null as unknown as SupabaseMock,
  session: { userId: 'u1', accountId: 'acc1', workspaceId: 'w1', role: 'owner', modules: [] },
  steps: [] as string[],
  failOn: null as string | null,
  salesPn: null as string | null | Error,
  templatesResult: { created: [], existing: [], failed: [] } as {
    created: string[]
    existing: string[]
    failed: { name: string; error: string }[]
  },
}))

vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => g.supabase.client,
  createAdminClient: () => g.supabase.client,
}))
vi.mock('@/lib/session/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/session/api')>()
  return { ...actual, requireWorkspaceSession: async () => ({ session: g.session }) }
})
vi.mock('@/lib/sales/connection', () => ({
  getSalesPhoneNumberId: async () => {
    if (g.salesPn instanceof Error) throw g.salesPn
    return g.salesPn
  },
}))
vi.mock('@/lib/crypto', () => ({ encryptToken: (t: string) => `enc:${t}`, decryptToken: (t: string) => t }))
vi.mock('@/lib/bot/config', () => ({ invalidateBotConfigCache: vi.fn() }))
vi.mock('@/lib/analytics/posthog-server', () => ({ trackBotWizardCompleted: vi.fn() }))

const step = async (name: string, value?: unknown) => {
  g.steps.push(name)
  if (g.failOn === name) throw new Error(`falhou em ${name}`)
  return value
}

vi.mock('@/lib/meta/embedded-signup', () => ({
  isEmbeddedSignupConfigured: () => true,
  exchangeEmbeddedSignupCode: () => step('exchange', 'token-negocio'),
  subscribeAppToWaba: () => step('subscribe'),
  registerPhoneNumber: () => step('register'),
  fetchWabaPhoneNumberId: () => step('lookup', 'pn-waba'),
  fetchPhoneNumberInfo: () => step('info', { displayPhoneNumber: '+55 11 98888-0000', verifiedName: 'Clínica X' }),
  generatePin: () => '123456',
}))
vi.mock('@/lib/meta/whatsapp-templates', () => ({
  ensureWhatsAppTemplates: async () => {
    g.steps.push('templates')
    return g.templatesResult
  },
}))
vi.mock('@sentry/nextjs', () => ({ captureException: vi.fn(), captureMessage: vi.fn() }))

import * as Sentry from '@sentry/nextjs'
import { POST } from '@/app/api/whatsapp/embedded-signup/route'

const req = (body: Record<string, unknown> = { code: 'c1', waba_id: 'waba-1', phone_number_id: 'pn-1' }) =>
  new NextRequest('http://localhost/api/whatsapp/embedded-signup', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json' },
  })

beforeEach(() => {
  g.steps = []
  g.failOn = null
  g.salesPn = null
  g.templatesResult = { created: [], existing: [], failed: [] }
  g.session = { userId: 'u1', accountId: 'acc1', workspaceId: 'w1', role: 'owner', modules: [] }
  g.supabase = createSupabaseMock({
    bot_config: { upsert: { data: { id: 'bc1' }, error: null } },
  })
})

describe('POST /api/whatsapp/embedded-signup', () => {
  it('recusa o número comercial da MedScale', async () => {
    g.salesPn = 'pn-1'
    const res = await POST(req())
    expect(res.status).toBe(409)
    expect(g.supabase.callsTo('bot_config', 'upsert')).toHaveLength(0)
  })

  it('sem conseguir consultar o número comercial, falha fechado', async () => {
    g.salesPn = new Error('db fora')
    const res = await POST(req())
    expect(res.status).toBe(500)
    expect(g.supabase.callsTo('bot_config', 'upsert')).toHaveLength(0)
  })

  it('executa os quatro passos da Meta na ordem e salva a conexão ativa', async () => {
    const res = await POST(req())

    expect(res.status).toBe(200)
    expect(g.steps).toEqual(['exchange', 'subscribe', 'register', 'info', 'templates'])

    const upsert = g.supabase.callsTo('bot_config', 'upsert')[0]
    expect(upsert.payload).toMatchObject({
      account_id: 'acc1',
      waba_id: 'waba-1',
      phone_number_id: 'pn-1',
      meta_token: 'enc:token-negocio',
      whatsapp_pin: 'enc:123456',
      whatsapp_number: '+55 11 98888-0000',
      is_active: true,
      number_source: 'own',
    })
  })

  it('falha na inscrição do App não persiste conexão nenhuma', async () => {
    g.failOn = 'subscribe'

    const res = await POST(req())

    expect(res.status).toBe(400)
    expect(g.steps).toEqual(['exchange', 'subscribe'])
    expect(g.supabase.callsTo('bot_config', 'upsert')).toHaveLength(0)
  })

  it('member recebe 403', async () => {
    g.session = { ...g.session, role: 'member' }

    const res = await POST(req())

    expect(res.status).toBe(403)
    expect(g.steps).toEqual([])
  })

  it('exige code, waba_id e phone_number_id', async () => {
    const res = await POST(
      new NextRequest('http://localhost/api/whatsapp/embedded-signup', {
        method: 'POST',
        body: JSON.stringify({ code: 'c1' }),
        headers: { 'Content-Type': 'application/json' },
      })
    )

    expect(res.status).toBe(400)
  })

  it('coexistence busca o número no WABA, pula o register e não guarda PIN', async () => {
    const res = await POST(req({ code: 'c1', waba_id: 'waba-1', coexistence: true }))

    expect(res.status).toBe(200)
    expect(g.steps).toEqual(['exchange', 'subscribe', 'lookup', 'info', 'templates'])
    expect(g.supabase.callsTo('bot_config', 'upsert')[0].payload).toMatchObject({
      waba_id: 'waba-1',
      phone_number_id: 'pn-waba',
      whatsapp_pin: null,
      is_active: true,
    })
  })

  it('sem coexistence, phone_number_id continua obrigatório', async () => {
    const res = await POST(req({ code: 'c1', waba_id: 'waba-1' }))

    expect(res.status).toBe(400)
    expect(g.steps).toEqual([])
  })

  it('falha nos templates não derruba a conexão, mas vai para o Sentry', async () => {
    g.templatesResult = { created: [], existing: [], failed: [{ name: 'appointment_reminder_2', error: 'x' }] }

    const res = await POST(req())

    expect(res.status).toBe(200)
    expect(g.supabase.callsTo('bot_config', 'upsert')).toHaveLength(1)
    expect(Sentry.captureMessage).toHaveBeenCalled()
  })
})
