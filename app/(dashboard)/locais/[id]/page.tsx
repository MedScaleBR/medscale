import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowLeft } from 'lucide-react'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { resolveActiveSession } from '@/lib/session/server'
import { UnitDetailForm } from '@/components/locais/UnitDetailForm'
import { AvailabilitySettings } from '@/components/configuracoes/AvailabilitySettings'
import { UnitBotSummary } from '@/components/locais/UnitBotSummary'
import { BookingWindowSetting } from '@/components/locais/BookingWindowSetting'
import { getWorkspaceBotSettings } from '@/lib/bot/unit-settings'

export default async function UnitPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const session = await resolveActiveSession()
  if (!session) return null

  const supabase = await createClient()
  const { data: workspace } = await supabase
    .from('workspaces')
    .select('id, name, address, city, state, zip_code, directions_parking, contact_info, handoff_number, is_outsourced, external_clinic_phone')
    .eq('id', id)
    .eq('account_id', session.accountId)
    .eq('is_active', true)
    .maybeSingle()
  if (!workspace) notFound()
  const canManage = session.role === 'owner' || session.role === 'admin'
  const [{ data: rules }, { data: exceptions }, botSettingsResult, bookingWindowResult] = await Promise.all([
    supabase.from('availability_rules').select('*').eq('workspace_id', id).order('day_of_week').order('start_time'),
    supabase.from('availability_exceptions').select('*').eq('workspace_id', id).order('date'),
    // Só owner/admin veem o resumo. À parte para a página abrir mesmo antes da
    // migration da Clara por unidade.
    canManage
      ? supabase.from('workspaces').select('scheduling_mode, intake_fields').eq('id', id).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    // À parte: sem a migration da agenda aberta, a página abre sem o campo.
    supabase.from('workspaces').select('booking_open_until').eq('id', id).maybeSingle(),
  ])
  // prodoctor_connections não tem policy: leitura pelo service role, só colunas seguras.
  // Falha (ex.: migration ainda não aplicada) = página abre sem o aviso.
  let prodoctor: { usuarioNome: string } | null = null
  if (canManage) {
    const { data: pd, error: pdError } = await createAdminClient()
      .from('prodoctor_connections')
      .select('enabled, usuario_nome')
      .eq('workspace_id', id)
      .maybeSingle()
    if (!pdError && pd?.enabled) prodoctor = { usuarioNome: pd.usuario_nome ?? 'médico não informado' }
  }
  const bookingWindowReady = !bookingWindowResult.error
  const bookingOpenUntil = bookingWindowResult.data?.booking_open_until ?? null
  const botSettings =
    canManage && !botSettingsResult.error && botSettingsResult.data
      ? getWorkspaceBotSettings(botSettingsResult.data)
      : null

  return (
    <div className="max-w-3xl space-y-6">
      <div>
        <Link href="/locais" className="mb-2 flex items-center gap-1 text-xs text-gray-400 hover:text-gray-600">
          <ArrowLeft className="h-3.5 w-3.5" />
          Meus locais
        </Link>
        <h1 className="text-xl font-medium text-gray-900">{workspace.name}</h1>
        <p className="text-sm text-gray-400">Dados que aparecem para o paciente e que a Clara usa nesta unidade.</p>
      </div>
      <UnitDetailForm
        workspace={workspace}
        canManage={canManage}
      />
      {botSettings && <UnitBotSummary settings={botSettings} prodoctor={prodoctor} />}
      <section className="rounded-xl border border-[var(--navy-06)] bg-white p-6 shadow-[var(--shadow-sm)]">
        <h2 className="mb-4 text-xs font-medium uppercase tracking-wide text-gray-500">Expediente presencial</h2>
        {prodoctor && (
          <p className="mb-4 rounded-lg bg-[var(--navy-06)] px-3 py-2 text-xs text-gray-600">
            A Clara só oferece horários que estejam livres no ProDoctor e também dentro do expediente abaixo. Mantenha os dois iguais: um dia que esteja só em um deles não é oferecido.
          </p>
        )}
        {bookingWindowReady && (
          <BookingWindowSetting workspaceId={workspace.id} initialValue={bookingOpenUntil} canManage={canManage} />
        )}
        <AvailabilitySettings
          key={workspace.id}
          initialRules={rules ?? []}
          initialExceptions={exceptions ?? []}
          workspaces={[workspace]}
          initialWorkspaceId={workspace.id}
        />
      </section>
    </div>
  )
}
