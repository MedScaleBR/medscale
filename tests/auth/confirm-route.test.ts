import { describe, it, expect, beforeEach, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { safeNextPath } from '@/lib/auth/safe-next'

const g = vi.hoisted(() => ({
  verifyOtp: null as unknown as ReturnType<typeof vi.fn>,
}))

vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({ auth: { verifyOtp: g.verifyOtp } }),
}))

import { GET } from '@/app/auth/confirm/route'

const call = (qs: string) => GET(new NextRequest(`https://medscalebr.com/auth/confirm${qs}`))

beforeEach(() => {
  g.verifyOtp = vi.fn(async () => ({ data: {}, error: null }))
})

describe('GET /auth/confirm', () => {
  it('valida o token_hash e redireciona para o next', async () => {
    const res = await call('?token_hash=abc&type=signup&next=/dashboard')

    expect(g.verifyOtp).toHaveBeenCalledWith({ type: 'signup', token_hash: 'abc' })
    expect(res.headers.get('location')).toBe('https://medscalebr.com/dashboard')
  })

  it('usa /dashboard quando next não é informado', async () => {
    const res = await call('?token_hash=abc&type=signup')
    expect(res.headers.get('location')).toBe('https://medscalebr.com/dashboard')
  })

  it('preserva next relativo com query (ex: convite)', async () => {
    const res = await call(`?token_hash=abc&type=signup&next=${encodeURIComponent('/invite/tok?x=1')}`)
    expect(res.headers.get('location')).toBe('https://medscalebr.com/invite/tok?x=1')
  })

  it.each(['https://evil.com', '//evil.com', '/\\evil.com', 'dashboard'])(
    'ignora next inseguro (%s) e cai no /dashboard',
    async (next) => {
      const res = await call(`?token_hash=abc&type=signup&next=${encodeURIComponent(next)}`)
      expect(res.headers.get('location')).toBe('https://medscalebr.com/dashboard')
    }
  )

  it('redireciona para /login?error=confirm_failed quando o verifyOtp falha', async () => {
    g.verifyOtp = vi.fn(async () => ({
      data: {},
      error: { message: 'Token has expired or is invalid', code: 'otp_expired', status: 403 },
    }))
    const res = await call('?token_hash=abc&type=signup&next=/dashboard')
    expect(res.headers.get('location')).toBe('https://medscalebr.com/login?error=confirm_failed')
  })

  it('redireciona para confirm_failed quando o verifyOtp lança', async () => {
    g.verifyOtp = vi.fn(async () => {
      throw new Error('boom')
    })
    const res = await call('?token_hash=abc&type=signup')
    expect(res.headers.get('location')).toBe('https://medscalebr.com/login?error=confirm_failed')
  })

  it('não chama o Supabase sem token_hash ou type', async () => {
    for (const qs of ['?type=signup', '?token_hash=abc', '']) {
      const res = await call(qs)
      expect(res.headers.get('location')).toBe('https://medscalebr.com/login?error=confirm_failed')
    }
    expect(g.verifyOtp).not.toHaveBeenCalled()
  })
})

describe('safeNextPath', () => {
  it('aceita só caminho relativo', () => {
    expect(safeNextPath('/dashboard')).toBe('/dashboard')
    expect(safeNextPath(null)).toBe('/dashboard')
    expect(safeNextPath('')).toBe('/dashboard')
    expect(safeNextPath('//evil.com')).toBe('/dashboard')
    expect(safeNextPath('https://evil.com')).toBe('/dashboard')
    expect(safeNextPath('/\\evil.com')).toBe('/dashboard')
  })
})
