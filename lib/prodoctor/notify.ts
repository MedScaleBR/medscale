import { format } from 'date-fns'
import { TZDate } from '@date-fns/tz'
import { createAdminClient } from '@/lib/supabase/server'
import { isMailerConfigured, sendMail } from '@/lib/email/mailer'
import { buildProdoctorFailureEmail } from '@/lib/email/templates/prodoctor-failure'

const EMAIL_WAIT_MS = 8000

// Falha do ProDoctor na hora de marcar/desmarcar: a conversa vai para a equipe
// (pausa a Clara), fica o rastro em handoff_logs e a unidade recebe push e
// e-mail (workspaces.notification_emails).
// LGPD: o log só leva ids; o `detail` (texto pt-BR do ProDoctor) fica em
// handoff_logs (RLS) e no push e no e-mail da equipe, nunca no console.
export async function escalateProdoctorFailure(input: {
  accountId: string
  workspaceId: string
  conversationId: string
  detail: string
  /** Horário que o paciente pediu, quando a falha foi ao marcar. */
  requestedStart?: Date
}): Promise<void> {
  const { workspaceId, conversationId, detail } = input
  console.warn(`[prodoctor] falha encaminhada à equipe workspace=${workspaceId} conversation=${conversationId}`)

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
      body: `ProDoctor: ${detail}`,
      url: `/bot?c=${conversationId}`,
    })
  } catch {
    console.error(`[prodoctor] push da falha falhou workspace=${workspaceId} conversation=${conversationId}`)
  }

  // A mensagem ao paciente sai depois disto: um SMTP lento não pode segurá-la.
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([
    sendFailureEmail(input),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, EMAIL_WAIT_MS)
    }),
  ])
  clearTimeout(timer)
}

/** Nunca lança. Sem SMTP ou sem e-mail cadastrado na unidade, pula. */
async function sendFailureEmail(input: {
  workspaceId: string
  conversationId: string
  detail: string
  requestedStart?: Date
}): Promise<void> {
  const { workspaceId, conversationId, detail, requestedStart } = input
  try {
    if (!isMailerConfigured()) return
    const supabase = createAdminClient()
    const { data: unit } = await supabase
      .from('workspaces')
      .select('name, notification_emails')
      .eq('id', workspaceId)
      .maybeSingle()
    const recipients = unit?.notification_emails ?? []
    if (!unit || recipients.length === 0) return

    const { data: convo } = await supabase
      .from('conversations')
      .select('patient_phone, patients(full_name, birth_date)')
      .eq('id', conversationId)
      .maybeSingle()
    const patient = (convo?.patients ?? null) as unknown as { full_name: string | null; birth_date: string | null } | null

    const lines: string[] = []
    if (patient?.full_name) lines.push(`Paciente: ${patient.full_name}`)
    if (patient?.birth_date) lines.push(`Nascimento: ${patient.birth_date.split('-').reverse().join('/')}`)
    if (convo?.patient_phone) lines.push(`Telefone: +${convo.patient_phone.replace(/\D/g, '')}`)
    if (requestedStart) {
      lines.push(`Horário pedido: ${format(new TZDate(requestedStart, 'America/Sao_Paulo'), "dd/MM/yyyy 'às' HH:mm")}`)
    }
    lines.push(`Local: ${unit.name}`)

    const appUrl = (process.env.NEXT_PUBLIC_APP_URL ?? '').replace(/\/$/, '')
    const email = buildProdoctorFailureEmail({
      unitName: unit.name,
      lines,
      detail,
      conversationUrl: `${appUrl}/bot?c=${conversationId}`,
    })
    const result = await sendMail({ to: recipients, ...email })
    if (!result.sent) console.error(`[prodoctor] e-mail da falha não enviado workspace=${workspaceId} conversation=${conversationId}`)
    else console.log(`[prodoctor] e-mail da falha enviado workspace=${workspaceId} conversation=${conversationId} recipients=${recipients.length}`)
  } catch {
    console.error(`[prodoctor] e-mail da falha falhou workspace=${workspaceId} conversation=${conversationId}`)
  }
}
