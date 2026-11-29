import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { isEmbeddedSignupConfigured } from '@/lib/meta/embedded-signup'
import { SalesInbox } from '@/components/admin/conversas/SalesInbox'
import { ConnectCard } from '@/components/admin/conversas/ConnectCard'

export default async function ConversasPage({ searchParams }: { searchParams: Promise<{ lead?: string }> }) {
  const supabase = await createClient()
  // O layout já confere, mas a página pode renderizar sozinha num request RSC.
  const { data: isAdmin } = await supabase.rpc('is_medscale_admin')
  if (!isAdmin) redirect('/dashboard')

  const [{ data: conn }, { data: leads }, { lead }] = await Promise.all([
    supabase.from('sales_whatsapp_connection').select('display_phone_number, verified_name, templates_seeded_at').maybeSingle(),
    supabase.from('sales_leads').select('*').order('last_message_at', { ascending: false, nullsFirst: false }).limit(500),
    searchParams,
  ])

  return (
    <div className="mx-auto flex h-[calc(100dvh-var(--admin-header-h))] max-w-[1400px] flex-col gap-4 px-4 py-4 sm:px-6">
      {conn ? (
        <SalesInbox
          connection={{
            displayPhoneNumber: conn.display_phone_number,
            verifiedName: conn.verified_name,
            templatesSeeded: Boolean(conn.templates_seeded_at),
          }}
          initialLeads={leads ?? []}
          initialLeadId={lead ?? null}
        />
      ) : (
        <ConnectCard
          isConfigured={isEmbeddedSignupConfigured()}
          appId={process.env.NEXT_PUBLIC_META_APP_ID ?? ''}
          configId={process.env.META_ES_CONFIG_ID ?? ''}
        />
      )}
    </div>
  )
}
