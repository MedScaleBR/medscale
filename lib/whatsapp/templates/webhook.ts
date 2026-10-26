import { createAdminClient } from '@/lib/supabase/server'
import { getTemplate } from './registry'
import { mapMetaStatus } from './graph'
import { cleanReason, recordTemplateStates } from './ensure'

// Eventos de template que a Meta manda no mesmo webhook das mensagens. Vêm por
// WABA (entry.id), sem phone_number_id: nunca passam pelo roteamento de mensagem.

export const TEMPLATE_WEBHOOK_FIELDS = new Set(['message_template_status_update', 'template_category_update'])

// FLAGGED (qualidade caindo) não muda nada: o template continua enviável até a
// Meta pausar, e aí chega um PAUSED.
const STATUS_EVENTS = new Set([
  'APPROVED',
  'REINSTATED',
  'PENDING',
  'IN_APPEAL',
  'REJECTED',
  'PAUSED',
  'DISABLED',
  'DELETED',
  'PENDING_DELETION',
])

interface TemplateChangeValue {
  event?: string
  message_template_id?: number | string
  message_template_name?: string
  message_template_language?: string
  reason?: string | null
  new_category?: string
  correct_category?: string
}

export async function handleTemplateWebhookChange(
  change: { field?: string; value?: TemplateChangeValue },
  wabaId: string
): Promise<void> {
  const value = change.value ?? {}
  const name = value.message_template_name
  const language = value.message_template_language ?? 'pt_BR'
  // Só acompanha os templates do registro; os que o cliente criou por conta própria ficam de fora.
  const def = name ? getTemplate(name) : undefined
  if (!name || !def || def.language !== language) return

  const supabase = createAdminClient()
  const metaTemplateId = value.message_template_id != null ? String(value.message_template_id) : undefined

  if (change.field === 'message_template_status_update') {
    const event = (value.event ?? '').toUpperCase()
    if (!STATUS_EVENTS.has(event)) {
      console.log(`[templates] evento ignorado waba=${wabaId} template=${name} event=${event || '-'}`)
      return
    }
    const status = mapMetaStatus(event)
    await recordTemplateStates(supabase, wabaId, [
      {
        name,
        language,
        status,
        rejected_reason: status === 'rejected' || status === 'paused' || status === 'disabled' ? cleanReason(value.reason) : null,
        last_error: null,
        ...(metaTemplateId ? { meta_template_id: metaTemplateId } : {}),
      },
    ])
    return
  }

  if (change.field === 'template_category_update') {
    const category = value.new_category ?? value.correct_category
    if (!category) return
    // Recategorização não muda o status: lê o atual para a linha não perder.
    const { data: current } = await supabase
      .from('whatsapp_templates')
      .select('status')
      .eq('waba_id', wabaId)
      .eq('name', name)
      .eq('language', language)
      .maybeSingle()
    await recordTemplateStates(supabase, wabaId, [
      {
        name,
        language,
        status: current?.status ?? 'pending',
        category,
        ...(metaTemplateId ? { meta_template_id: metaTemplateId } : {}),
      },
    ])
  }
}
