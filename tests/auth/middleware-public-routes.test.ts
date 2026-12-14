import { describe, it, expect, vi } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@supabase/ssr', () => ({
  createServerClient: () => ({
    auth: { getUser: async () => ({ data: { user: null }, error: null }) },
  }),
}))

import { updateSession } from '@/lib/supabase/middleware'

const call = (path: string) => updateSession(new NextRequest(`https://medscalebr.com${path}`))

describe('updateSession — rotas de autenticação sem sessão', () => {
  it.each(['/auth/confirm?token_hash=abc&type=signup', '/auth/callback?code=abc'])(
    'deixa %s passar para o usuário deslogado',
    async (path) => {
      const res = await call(path)
      expect(res.headers.get('location')).toBeNull()
    }
  )

  it('continua mandando rota protegida para /login', async () => {
    const res = await call('/dashboard')
    expect(res.headers.get('location')).toBe('https://medscalebr.com/login')
  })
})
