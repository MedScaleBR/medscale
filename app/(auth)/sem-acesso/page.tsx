import { redirect } from 'next/navigation'
import { AuthLayout } from '@/components/auth/AuthLayout'
import { LogoutButton } from '@/components/auth/LogoutButton'
import { MembershipWatcher } from '@/components/layout/MembershipWatcher'
import { loadMembershipSignature, resolveAccountWithoutWorkspace, resolveActiveSession } from '@/lib/session/server'

export default async function SemAcessoPage() {
  // Account sem nenhuma unidade ainda não é "sem acesso" — é primeiro acesso.
  if (await resolveAccountWithoutWorkspace()) redirect('/primeira-unidade')
  // Ganhou acesso (ex: admin atribuiu a uma account) — o MembershipWatcher
  // abaixo dá refresh e esta checagem leva direto ao dashboard.
  if (await resolveActiveSession()) redirect('/dashboard')
  const signature = (await loadMembershipSignature()) ?? ''

  return (
    <AuthLayout title="Sem acesso a nenhuma clínica" subtitle="Sua conta ainda não está vinculada a nenhuma organização">
      <MembershipWatcher signature={signature} />
      <div className="space-y-4 text-sm text-gray-600">
        <p>
          Você está logado, mas ainda não tem acesso a nenhuma conta MedScale. Aguarde o e-mail de convite chegar na
          sua caixa de entrada.
        </p>
        <LogoutButton />
      </div>
    </AuthLayout>
  )
}
