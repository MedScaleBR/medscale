import { createAdminClient } from '@/lib/supabase/server'

// Falha do ProDoctor na hora de marcar/desmarcar: a conversa vai para a equipe
// (pausa a Clara), fica o rastro em handoff_logs e a unidade recebe push.
// LGPD: o log só leva ids; o `detail` (texto pt-BR do ProDoctor) fica em
// handoff_logs (RLS) e no push da equipe, nunca no console.
export async function escalateProdoctorFailure(input: {
  accountId: string
  workspaceId: string
  conversationId: string
  detail: string
  urgent?: boolean
}): Promise<void> {
  const { workspaceId, conversationId, detail, urgent } = input
  console.warn(`[prodoctor] falha encaminhada à equipe workspace=${workspaceId} conversation=${conversationId} urgent=${urgent === true}`)

  try {
    const supabase = createAdminClient()

    const { data: convo } = await supabase
      .from('conversations')
      .update({ status: 'handoff', bot_paused: true, workspace_id: workspaceId })
      .eq('id', conversationId)
      .select('patient_phone')
      .maybeSingle()

    const { error } = await supabase.from('handoff_logs').insert({
      workspace_id: workspaceId,
      conversation_id: conversationId,
      patient_phone: convo?.patient_phone ?? null,
      trigger_reason: 'prodoctor_falha',
      handoff_to: null,
      flagged_content: detail,
    })
    if (error) console.error(`[prodoctor] handoff_logs falhou workspace=${workspaceId} conversation=${conversationId}`)
  } catch {
    console.error(`[prodoctor] pausa/log da falha falhou workspace=${workspaceId} conversation=${conversationId}`)
  }

  try {
    const { sendHandoffPush } = await import('@/lib/push/send')
    await sendHandoffPush(workspaceId, {
      title: '⚠️ ProDoctor',
      body: `${urgent ? 'URGENTE — ' : ''}ProDoctor: ${detail}`,
      url: `/bot?c=${conversationId}`,
    })
  } catch {
    console.error(`[prodoctor] push da falha falhou workspace=${workspaceId} conversation=${conversationId}`)
  }
}
