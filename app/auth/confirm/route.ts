import type { EmailOtpType } from '@supabase/supabase-js'
import { NextResponse, type NextRequest } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { safeNextPath } from '@/lib/auth/safe-next'

// Confirmação de e-mail via token_hash (padrão oficial do @supabase/ssr).
// Diferente do /auth/callback (PKCE), não depende de um code_verifier salvo
// no navegador que fez o cadastro nem do flow_state de 5 minutos do PKCE:
// o verifyOtp valida o token_hash direto no servidor e grava a sessão nos
// cookies desta resposta. Funciona em qualquer aparelho/navegador.
//
// Link do template "Confirm signup" no Supabase:
//   {{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=signup&next=/dashboard
export async function GET(request: NextRequest) {
  const { searchParams, origin } = new URL(request.url)
  const tokenHash = searchParams.get('token_hash')
  const type = searchParams.get('type') as EmailOtpType | null
  const next = safeNextPath(searchParams.get('next'))

  if (tokenHash && type) {
    try {
      const supabase = await createClient()
      const { error } = await supabase.auth.verifyOtp({ type, token_hash: tokenHash })
      if (!error) {
        return NextResponse.redirect(`${origin}${next}`)
      }
      console.error('verifyOtp failed em /auth/confirm:', {
        type,
        message: error.message,
        code: error.code,
        status: error.status,
      })
    } catch (err) {
      console.error('Erro inesperado em /auth/confirm:', err)
    }
  } else {
    console.error('/auth/confirm chamado sem token_hash ou type')
  }

  return NextResponse.redirect(`${origin}/login?error=confirm_failed`)
}
