import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database, WhatsAppTemplateStatus } from '@/types/database'
import { requiredTemplates, type TemplateDefinition } from './registry'
import { loadTemplateContext } from './context'

export interface AccountTemplateStatus {
  name: string
  label: string
  status: WhatsAppTemplateStatus | null
}

/**
 * Templates que a account precisa, com o status na WABA dela. Lê com o client
 * do usuário: a RLS de whatsapp_templates só devolve linhas para owner/admin.
 */
export async function getAccountTemplateStatuses(
  supabase: SupabaseClient<Database>,
  accountId: string,
  wabaId: string | null
): Promise<AccountTemplateStatus[]> {
  const defs: TemplateDefinition[] = requiredTemplates(await loadTemplateContext(supabase, accountId))
  if (defs.length === 0) return []

  const { data: rows } = wabaId
    ? await supabase.from('whatsapp_templates').select('name, language, status').eq('waba_id', wabaId)
    : { data: [] }

  return defs.map((d) => ({
    name: d.name,
    label: d.label,
    status: (rows ?? []).find((r) => r.name === d.name && r.language === d.language)?.status ?? null,
  }))
}
