import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/types/database'

// Template com problema é texto nosso, não do cliente: vira tarefa na fila do
// /admin (account_tasks, source_type 'template_alert'). Uma por template, status
// e dia — o índice único em (source_type, source_ref) segura a duplicata.

type Supabase = SupabaseClient<Database>

const STATUS_LABEL: Record<string, string> = {
  rejected: 'rejeitado',
  paused: 'pausado',
  disabled: 'desativado',
  marketing: 'recategorizado como MARKETING',
}

export async function alertTemplateProblem(
  supabase: Supabase,
  input: { wabaId: string; name: string; language: string; problem: 'rejected' | 'paused' | 'disabled' | 'marketing'; reason?: string | null }
): Promise<void> {
  const { wabaId, name, language, problem } = input
  const day = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Sao_Paulo' })
  const sourceRef = `${wabaId}:${name}:${language}:${problem}:${day}`

  try {
    // WABA da MedScale é compartilhada por várias accounts: aí a tarefa é interna.
    const { data: conns } = await supabase.from('bot_config').select('account_id').eq('waba_id', wabaId)
    const accountIds = [...new Set((conns ?? []).map((c) => c.account_id))]
    const accountId = accountIds.length === 1 ? accountIds[0] : null

    const description = [
      `WABA ${wabaId}, idioma ${language}.`,
      input.reason ? `Motivo da Meta: ${input.reason}.` : null,
      accountIds.length > 1 ? `WABA compartilhada por ${accountIds.length} accounts.` : null,
      'Revise o texto em lib/whatsapp/templates/registry.ts e use "Sincronizar templates" na account.',
    ]
      .filter(Boolean)
      .join(' ')

    const { error } = await supabase.from('account_tasks').insert({
      account_id: accountId,
      title: `Template do WhatsApp ${STATUS_LABEL[problem]}: ${name}`,
      description,
      status: 'todo',
      source_type: 'template_alert',
      source_ref: sourceRef,
    })
    // 23505: o mesmo alerta já virou tarefa hoje.
    if (error && (error as { code?: string }).code !== '23505') {
      console.error(`[templates] alerta não gravado waba=${wabaId} template=${name} problem=${problem}`)
    }
  } catch {
    console.error(`[templates] alerta falhou waba=${wabaId} template=${name} problem=${problem}`)
  }
}
