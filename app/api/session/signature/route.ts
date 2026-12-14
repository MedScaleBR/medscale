import { NextResponse } from 'next/server'
import { loadMembershipSignature } from '@/lib/session/server'

// Usado pelo MembershipWatcher para detectar que o acesso do usuário mudou
// (ex: foi atribuído a uma nova account) sem precisar sair e entrar de novo.
export async function GET() {
  const signature = await loadMembershipSignature()
  if (signature === null) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  return NextResponse.json({ signature }, { headers: { 'Cache-Control': 'no-store' } })
}
