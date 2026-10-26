import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database, WhatsAppTemplateStatus } from '@/types/database'
import { requiredTemplates } from './registry'
import { loadTemplateContext } from './context'
import { PROBLEM_STATUSES } from './status-labels'

// Leituras do /admin com o client do admin MedScale. O vínculo account → WABA
// vem de admin_account_wabas() (o admin não lê bot_config, que tem o token).

type Supabase = SupabaseClient<Database>

export interface AdminAccountTemplates {
  wabaId: string | null
  sharedWaba: boolean
  rows: {
    name: string
    language: string
    status: WhatsAppTemplateStatus | null
    required: boolean
    category: string | null
    rejectedReason: string | null
    lastError: string | null
    lastSyncedAt: string | null
  }[]
}

export async function getAdminAccountTemplates(supabase: Supabase, accountId: string): Promise<AdminAccountTemplates> {
  const { data: links, error } = await supabase.rpc('admin_account_wabas')
  if (error) return { wabaId: null, sharedWaba: false, rows: [] }

  const wabaId = (links ?? []).find((l) => l.account_id === accountId)?.waba_id ?? null
  if (!wabaId) return { wabaId: null, sharedWaba: false, rows: [] }
  const sharedWaba = (links ?? []).filter((l) => l.waba_id === wabaId).length > 1

  const [ctx, { data: stored }] = await Promise.all([
    loadTemplateContext(supabase, accountId),
    supabase
      .from('whatsapp_templates')
      .select('name, language, status, category, rejected_reason, last_error, last_synced_at')
      .eq('waba_id', wabaId)
      .order('name'),
  ])
  const required = requiredTemplates(ctx)
  const storedRows = stored ?? []

  const rows: AdminAccountTemplates['rows'] = required.map((d) => {
    const r = storedRows.find((s) => s.name === d.name && s.language === d.language)
    return {
      name: d.name,
      language: d.language,
      status: r?.status ?? null,
      required: true,
      category: r?.category ?? null,
      rejectedReason: r?.rejected_reason ?? null,
      lastError: r?.last_error ?? null,
      lastSyncedAt: r?.last_synced_at ?? null,
    }
  })
  // O que está registrado para a WABA mas a account não precisa mais (ou é de outra account da mesma WABA).
  for (const r of storedRows) {
    if (rows.some((x) => x.name === r.name && x.language === r.language)) continue
    rows.push({
      name: r.name,
      language: r.language,
      status: r.status,
      required: false,
      category: r.category,
      rejectedReason: r.rejected_reason,
      lastError: r.last_error,
      lastSyncedAt: r.last_synced_at,
    })
  }

  return { wabaId, sharedWaba, rows }
}

/** Account → quantos templates com problema na WABA dela. Falha (ex.: migration pendente) = mapa vazio. */
export async function getTemplateProblemCounts(supabase: Supabase): Promise<Map<string, number>> {
  const counts = new Map<string, number>()
  const [{ data: links, error: linksError }, { data: problems, error }] = await Promise.all([
    supabase.rpc('admin_account_wabas'),
    supabase.from('whatsapp_templates').select('waba_id').in('status', PROBLEM_STATUSES),
  ])
  if (linksError || error) return counts

  const byWaba = new Map<string, number>()
  for (const p of problems ?? []) byWaba.set(p.waba_id, (byWaba.get(p.waba_id) ?? 0) + 1)
  for (const l of links ?? []) {
    const n = byWaba.get(l.waba_id)
    if (n) counts.set(l.account_id, n)
  }
  return counts
}
