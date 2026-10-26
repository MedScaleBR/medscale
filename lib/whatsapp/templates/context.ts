import type { SupabaseClient } from '@supabase/supabase-js'
import { isOutsourcedWorkspace } from '@/lib/outsourced/config'
import type { Database } from '@/types/database'
import type { TemplateContext } from './registry'

// Sem import de servidor de propósito: lib/admin/accounts.ts (que chega aqui
// via ./admin) também é importado por client components.

/** Módulos da account e se ela tem unidade terceirizada ativa. */
export async function loadTemplateContext(supabase: SupabaseClient<Database>, accountId: string): Promise<TemplateContext> {
  const [{ data: account }, { data: workspaces, error: wsError }] = await Promise.all([
    supabase.from('accounts').select('modules').eq('id', accountId).maybeSingle(),
    supabase.from('workspaces').select('is_outsourced, external_clinic_phone').eq('account_id', accountId).eq('is_active', true),
  ])
  return {
    modules: (account?.modules as string[] | null) ?? [],
    // Sem as colunas do agendamento terceirizado (migration pendente), conta como não.
    hasOutsourcedWorkspace: !wsError && (workspaces ?? []).some((w) => isOutsourcedWorkspace(w)),
  }
}
