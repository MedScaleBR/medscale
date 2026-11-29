import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import Link from 'next/link'
import Image from 'next/image'
import { ArrowLeft } from 'lucide-react'
import { createClient } from '@/lib/supabase/server'
import { LogoutButton } from '@/components/auth/LogoutButton'
import { AdminNav } from '@/components/admin/AdminNav'
import { initialsFrom } from '@/lib/admin/format'
import { getNavCounts } from '@/lib/admin/nav-counts'

// O app salvo na tela de início (push das conversas comerciais) é só do
// admin: o manifest não existe nas páginas das clínicas.
export const metadata: Metadata = {
  manifest: '/admin.webmanifest',
  appleWebApp: { capable: true, title: 'MedScale Admin', statusBarStyle: 'default' },
  icons: { apple: '/admin-icon-192.png' },
}

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect('/login')

  const { data: isAdmin } = await supabase.rpc('is_medscale_admin')
  if (!isAdmin) redirect('/dashboard')

  const [counts, { data: profile }] = await Promise.all([
    getNavCounts(supabase),
    supabase.from('profiles').select('full_name, email').eq('id', user.id).maybeSingle(),
  ])
  const displayName = profile?.full_name?.trim() || profile?.email || user.email || ''
  const initials = initialsFrom(profile?.full_name, profile?.email ?? user.email)

  return (
    // A altura do header vira variável porque no celular ele tem duas linhas
    // (marca/conta em cima, navegação embaixo) e páginas de tela cheia, como
    // Conversas, descontam essa altura.
    <div className="min-h-screen bg-[var(--navy-06)] [--admin-header-h:6.5rem] md:[--admin-header-h:4rem]">
      {/* Abaixo de md a nav desce para uma linha própria, com rolagem lateral.
          Em 1024px (lg, rótulos da nav visíveis) o nome "MedScale Admin" sai e os
          espaços apertam para caber com os dois contadores; ele volta em xl. */}
      <header className="flex h-[var(--admin-header-h)] flex-wrap items-center gap-x-4 bg-[var(--navy-dark)] px-4 md:flex-nowrap md:justify-between md:px-6 xl:gap-x-6">
        <Link
          href="/admin"
          aria-label="MedScale Admin"
          className="flex h-14 shrink-0 items-center gap-2.5 rounded-[10px] whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-[var(--cyan)] md:h-auto"
        >
          <div className="flex h-8 items-center justify-center rounded-lg bg-white px-3">
            <Image src="/logo-icon.png" alt="MedScale" width={138} height={96} className="h-[22px] w-auto" priority />
          </div>
          <span className="hidden text-sm font-medium text-white xl:inline">MedScale Admin</span>
        </Link>
        <div className="order-last -mx-4 h-12 w-[calc(100%+2rem)] border-t border-[var(--w15)] md:order-none md:mx-0 md:h-auto md:w-auto md:min-w-0 md:flex-1 md:border-t-0">
          <AdminNav counts={counts} />
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-2 whitespace-nowrap md:ml-0 md:gap-3 xl:gap-4">
          <Link
            href="/dashboard"
            aria-label="Voltar ao painel"
            className="flex items-center gap-1 rounded-[10px] text-xs text-[var(--w70)] outline-none hover:text-white focus-visible:ring-2 focus-visible:ring-[var(--cyan)]"
          >
            <ArrowLeft className="h-3.5 w-3.5 sm:hidden" aria-hidden="true" />
            <span className="sm:hidden">Painel</span>
            <span className="hidden sm:inline">Voltar ao painel</span>
          </Link>
          <span aria-hidden="true" className="h-6 w-px bg-[var(--w15)]" />
          <div className="flex items-center gap-1">
            <span
              role="img"
              title={displayName}
              aria-label={displayName ? `Conectado como ${displayName}` : 'Conectado'}
              className="flex h-7 w-7 items-center justify-center rounded-full bg-[var(--w15)] text-[11px] font-medium text-white"
            >
              {initials}
            </span>
            {/* LogoutButton é um Button outline fixo (fundo branco); aqui ele vira texto sobre navy. */}
            <div className="[&_button]:h-8 [&_button]:rounded-[10px] [&_button]:border-0 [&_button]:bg-transparent [&_button]:px-2 [&_button]:text-xs [&_button]:font-normal [&_button]:text-[var(--w70)] [&_button:hover]:bg-white/10 [&_button:hover]:text-white [&_button:focus-visible]:ring-2 [&_button:focus-visible]:ring-[var(--cyan)]">
              <LogoutButton />
            </div>
          </div>
        </div>
      </header>
      <main className="mx-auto max-w-6xl p-4 md:p-6">{children}</main>
    </div>
  )
}
