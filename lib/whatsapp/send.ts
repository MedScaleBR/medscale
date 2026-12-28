import { toWhatsAppMarkup } from '@/lib/bot/rich-text'
import { graphUrl } from '@/lib/meta/graph'
import { TEMPLATE_LANGUAGE } from '@/lib/outsourced/templates'
import { RETURN_BOOK_PAYLOAD, RETURN_OPT_OUT_PAYLOAD } from '@/lib/returns/template'

interface SendMessageParams {
  to: string // formato E.164: +5511999999999
  message: string
  phoneNumberId: string
  token: string
}

export async function sendWhatsAppMessage({ to, message, phoneNumberId, token }: SendMessageParams) {
  const url = `https://graph.facebook.com/v19.0/${phoneNumberId}/messages`

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to,
      type: 'text',
      // Porta única de saída de texto livre (agente, financeiro, handoff e
      // resposta manual): normalizar aqui cobre todos de uma vez.
      text: { body: toWhatsAppMarkup(message) },
    }),
  })

  if (!response.ok) {
    const error = await response.json()
    throw new Error(`WhatsApp API error: ${JSON.stringify(error)}`)
  }

  return response.json()
}

interface SendReminderParams {
  appointmentId: string
  to: string
  phoneNumberId: string
  token: string
  patientName: string
  appointmentDate: string
  appointmentTime: string
  address: string
}

// Mensagens iniciadas pelo sistema (fora da janela de 24h) precisam usar
// um template aprovado pela Meta — texto livre é rejeitado pela API.
export async function sendReminderTemplate({
  appointmentId,
  to,
  phoneNumberId,
  token,
  patientName,
  appointmentDate,
  appointmentTime,
  address,
}: SendReminderParams) {
  const url = `https://graph.facebook.com/v19.0/${phoneNumberId}/messages`

  const response = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to,
      type: 'template',
      template: {
        name: 'appointment_reminder_2', // template aprovado pela Meta
        language: { code: 'pt_BR' },
        components: [
          {
            type: 'body',
            // Ordem das variáveis do template: {{1}} nome, {{2}} data,
            // {{3}} horário, {{4}} endereço.
            parameters: [
              { type: 'text', text: patientName },
              { type: 'text', text: appointmentDate },
              { type: 'text', text: appointmentTime },
              { type: 'text', text: address },
          ],
        },
        {
          type: 'button',
          sub_type: 'quick_reply',
          index: '0',
          parameters: [{ type: 'payload', payload: `confirm_appointment:${appointmentId}` }],
        },
      ],
      },
    }),
  })

  if (!response.ok) {
    const error = await response.json()
    throw new Error(`WhatsApp API error: ${JSON.stringify(error)}`)
  }

  return response.json()
}

interface SendWaitlistParams {
  to: string
  phoneNumberId: string
  token: string
  patientName: string
  workspaceName: string
  slots: string
}

// Aviso de vaga aberta para quem está na lista de espera — também iniciado
// pelo sistema fora da janela de 24h, precisa de template aprovado pela Meta.
export async function sendWaitlistTemplate({
  to,
  phoneNumberId,
  token,
  patientName,
  workspaceName,
  slots,
}: SendWaitlistParams) {
  const url = `https://graph.facebook.com/v19.0/${phoneNumberId}/messages`

  const response = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to,
      type: 'template',
      template: {
        name: 'waitlist_slot_available', // template aprovado pela Meta
        language: { code: 'pt_BR' },
        components: [
          {
            type: 'body',
            parameters: [
              { type: 'text', text: patientName },
              { type: 'text', text: workspaceName },
              { type: 'text', text: slots },
            ],
          },
        ],
      },
    }),
  })

  if (!response.ok) {
    const error = await response.json()
    throw new Error(`WhatsApp API error: ${JSON.stringify(error)}`)
  }

  return response.json()
}

interface SendWaitlistSpecificParams {
  to: string
  phoneNumberId: string
  token: string
  patientName: string
  workspaceName: string
  slot: string // "quarta-feira, 16/09 às 15:00" | "quarta-feira, 16/09 — 14:00, 15:30"
}

// Aviso de vaga para quem entrou na lista de espera pela Clara — nomeia o
// dia/horário específico que a pessoa queria. Template aprovado pela Meta.
export async function sendWaitlistSpecificTemplate({
  to,
  phoneNumberId,
  token,
  patientName,
  workspaceName,
  slot,
}: SendWaitlistSpecificParams) {
  const url = `https://graph.facebook.com/v19.0/${phoneNumberId}/messages`

  const response = await fetch(url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to,
      type: 'template',
      template: {
        name: 'waitlist_slot_specific',
        language: { code: 'pt_BR' },
        components: [
          {
            type: 'body',
            parameters: [
              { type: 'text', text: patientName },
              { type: 'text', text: workspaceName },
              { type: 'text', text: slot },
            ],
          },
        ],
      },
    }),
  })

  if (!response.ok) {
    const error = await response.json()
    throw new Error(`WhatsApp API error: ${JSON.stringify(error)}`)
  }

  return response.json()
}

interface SendTemplateParams {
  to: string
  phoneNumberId: string
  token: string
  templateName: string
  parameters: string[]
}

/** Envia um template de corpo com parâmetros de texto. O erro não ecoa a resposta: ela pode trazer dado de paciente. */
export async function sendTemplateMessage({ to, phoneNumberId, token, templateName, parameters }: SendTemplateParams): Promise<{ messages?: { id: string }[] }> {
  const response = await fetch(graphUrl(`/${phoneNumberId}/messages`), {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to,
      type: 'template',
      template: {
        name: templateName,
        language: { code: TEMPLATE_LANGUAGE },
        components: [{ type: 'body', parameters: parameters.map((text) => ({ type: 'text', text })) }],
      },
    }),
  })

  if (!response.ok) throw new Error(`WhatsApp API error: ${response.status}`)

  return response.json()
}

export type ReturnSendResult =
  /** messageId/waId null se a Meta aceitou mas a resposta veio ilegível. */
  | { kind: 'sent'; messageId: string | null; waId: string | null }
  /** Recusado: com certeza não saiu. */
  | { kind: 'rejected'; code: number | null }
  /** Rede, tempo esgotado ou erro 5xx: pode ter saído. Nunca reenviar. */
  | { kind: 'uncertain' }

/** Lembrete de retorno. Não lança: quem chama precisa distinguir "não saiu" de "não sei". */
export async function sendReturnReminderTemplate(p: {
  to: string
  phoneNumberId: string
  token: string
  reminderId: string
  params: string[]
}): Promise<ReturnSendResult> {
  let response: Response
  try {
    response = await fetch(graphUrl(`/${p.phoneNumberId}/messages`), {
      method: 'POST',
      headers: { Authorization: `Bearer ${p.token}`, 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(15_000),
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: p.to,
        type: 'template',
        template: {
          name: 'return_reminder',
          language: { code: TEMPLATE_LANGUAGE },
          components: [
            { type: 'body', parameters: p.params.map((text) => ({ type: 'text', text })) },
            ...[RETURN_BOOK_PAYLOAD, RETURN_OPT_OUT_PAYLOAD].map((prefix, index) => ({
              type: 'button',
              sub_type: 'quick_reply',
              index: String(index),
              parameters: [{ type: 'payload', payload: `${prefix}${p.reminderId}` }],
            })),
          ],
        },
      }),
    })
  } catch {
    return { kind: 'uncertain' }
  }
  const body = await response.json().catch(() => null)
  if (response.ok) {
    return { kind: 'sent', messageId: body?.messages?.[0]?.id ?? null, waId: body?.contacts?.[0]?.wa_id ?? null }
  }
  if (response.status >= 500) return { kind: 'uncertain' }
  return { kind: 'rejected', code: typeof body?.error?.code === 'number' ? body.error.code : null }
}
