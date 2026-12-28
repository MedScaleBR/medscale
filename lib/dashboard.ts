import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/types/database'
import type { DashboardStats } from '@/lib/types'
import { loadModalities } from '@/lib/appointment-modality'
import { summarizeRevenueEntries } from '@/lib/revenue/summary'
import { getDashboardForecast } from '@/lib/revenue/dashboard-forecast'

// workspaceIds: uma workspace (visão normal) ou várias (visão consolidada,
// ver WorkspaceTabs no dashboard) — todas já vêm filtradas por RLS/sessão.
export async function getDashboardStats(
  supabase: SupabaseClient<Database>,
  workspaceIds: string[]
): Promise<DashboardStats> {
  const now = new Date()
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).toISOString()
  const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59).toISOString()
  const today = now.toISOString().split('T')[0]

  const [appts, revenue, noshow, todayAppts, campaigns, revenueForecast, pendingConfirmations] = await Promise.all([
    supabase
      .from('appointments')
      .select('id, source, workspace_id', { count: 'exact' })
      .in('workspace_id', workspaceIds)
      .gte('scheduled_at', monthStart)
      .lte('scheduled_at', monthEnd)
      .not('status', 'in', '("cancelado")'),

    supabase
      .from('revenue_entries')
      .select('amount, payment_status, workspace_id')
      .in('workspace_id', workspaceIds)
      .gte('entry_date', today.slice(0, 7) + '-01')
      .lte('entry_date', monthEnd.slice(0, 10)),

    supabase
      .from('appointments')
      .select('id, source', { count: 'exact' })
      .in('workspace_id', workspaceIds)
      .gte('scheduled_at', monthStart)
      .lte('scheduled_at', monthEnd)
      .eq('status', 'no_show'),

    supabase
      .from('appointments')
      .select('id, patient_name, patient_phone, scheduled_at, type, source, status')
      .in('workspace_id', workspaceIds)
      .gte('scheduled_at', `${today}T00:00:00`)
      .lte('scheduled_at', `${today}T23:59:59`)
      .not('status', 'in', '("cancelado")')
      .order('scheduled_at'),

    supabase
      .from('ad_campaigns')
      .select('channel, spend, leads, clicks, impressions')
      .in('workspace_id', workspaceIds)
      .gte('period_start', today.slice(0, 7) + '-01'),
    getDashboardForecast(supabase, workspaceIds, now),
    supabase
      .from('appointments')
      .select('id, patient_name, scheduled_at, workspace_id')
      .in('workspace_id', workspaceIds)
      .eq('status', 'agendado')
      .gte('scheduled_at', now.toISOString())
      .lte('scheduled_at', new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString())
      .order('scheduled_at'),
  ])

  const modalities = await loadModalities(supabase, (todayAppts.data ?? []).map((a) => a.id))

  const totalAppts = appts.count ?? 0
  const botAppts = appts.data?.filter((a) => a.source === 'bot').length ?? 0

  // Receita do ciclo (previsto / realizado / recebido) só via payment_status —
  // exatamente a regra de summarizeRevenueEntries usada na tela /ciclo-receita,
  // pra dashboard e ciclo nunca divergirem. Sem ponte para o `status` legado:
  // lançamentos antigos da tela /receita que ficaram em payment_status 'pending'
  // contam como previstos, não como recebidos.
  const revenueRows = revenue.data ?? []
  const revTotals = summarizeRevenueEntries(revenueRows)

  const noShowRate = totalAppts > 0 ? Math.round(((noshow.count ?? 0) / totalAppts) * 100) : 0

  const trafficByChannel = (campaigns.data ?? []).reduce(
    (acc: Record<string, { spend: number; leads: number; clicks: number }>, c) => {
      if (!acc[c.channel]) acc[c.channel] = { spend: 0, leads: 0, clicks: 0 }
      acc[c.channel].spend += Number(c.spend)
      acc[c.channel].leads += c.leads ?? 0
      acc[c.channel].clicks += c.clicks ?? 0
      return acc
    },
    {}
  )

  const byWorkspace = workspaceIds.map((workspaceId) => ({
    workspaceId,
    appointments: appts.data?.filter((a) => a.workspace_id === workspaceId).length ?? 0,
    // previsto do workspace = tudo que não foi cancelado/reembolsado
    revenue: summarizeRevenueEntries(revenueRows.filter((r) => r.workspace_id === workspaceId)).projected,
  }))

  return {
    revenueForecast,
    appointments: { total: totalAppts, bot: botAppts, manual: totalAppts - botAppts },
    revenue: {
      total: revTotals.projected,
      confirmed: revTotals.received,
      projected: revTotals.projected,
      realized: revTotals.realized,
      received: revTotals.received,
    },
    noShow: { rate: noShowRate, total: noshow.count ?? 0 },
    pendingConfirmations: pendingConfirmations.error ? null : pendingConfirmations.data ?? [],
    todayAgenda: (todayAppts.data ?? []).map((a) => ({ ...a, modality: modalities.get(a.id) ?? null })),
    traffic: trafficByChannel,
    byWorkspace,
  }
}
