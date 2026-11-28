import * as Sentry from '@sentry/nextjs'
import { createAdminClient } from '@/lib/supabase/server'
import { MetaApiError } from '@/lib/meta/graph'
import type { SalesMessageType } from '@/types/database'
import { getSalesConnection, type SalesConnection } from './connection'
import { listApprovedTemplates, sendSalesMedia, sendSalesTemplate, sendSalesText, uploadSalesMedia, type SentMessage } from './meta'
import { isWindowOpen, messagePreview, validateOutboundMedia, baseMime, SALES_MEDIA_BUCKET } from './rules'
import { renderTemplate } from './templates'

// Único caminho de envio do painel (mensagem nova, retry e nova conversa).
// Regras que valem no servidor, não só na tela: janela de 24h, template
// aprovado e suportado, mídia do próprio lead e dentro do limite.

export type OutboundRequest =
  | { type: 'text'; body: string }
  | { type: 'template'; templateName: string; language: string; variables: string[] }
  | { type: 'media'; mediaPath: string; mime: string; filename: string | null; caption: string | null }

export type SendResult =
  | { ok: true; messageId: string }
  | { ok: false; status: number; error: string; tokenExpired?: boolean; messageId?: string }

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const str = (v: unknown) => (typeof v === 'string' ? v : null)

export function parseOutboundRequest(body: unknown): OutboundRequest | null {
  const b = (body ?? {}) as Record<string, unknown>
  if (b.type === 'text') {
    const text = str(b.body)?.trim()
    return text ? { type: 'text', body: text } : null
  }
  if (b.type === 'template') {
    const templateName = str(b.templateName)
    const language = str(b.language)
    const variables = Array.isArray(b.variables) ? b.variables.map((v) => String(v)) : []
    return templateName && language ? { type: 'template', templateName, language, variables } : null
  }
  if (b.type === 'media') {
    const mediaPath = str(b.mediaPath)
    const mime = str(b.mime)
    if (!mediaPath || !mime) return null
    return { type: 'media', mediaPath, mime, filename: str(b.filename), caption: str(b.caption)?.trim() || null }
  }
  return null
}

type Prepared = {
  row: { type: SalesMessageType; body: string | null; media_path?: string; media_mime?: string; media_filename?: string | null; template_name?: string; template_language?: string; template_variables?: string[] }
  send: (conn: SalesConnection, to: string) => Promise<SentMessage>
}

const fail = (status: number, error: string, extra: Partial<Extract<SendResult, { ok: false }>> = {}): SendResult => ({ ok: false, status, error, ...extra })

async function prepare(conn: SalesConnection, leadId: string, request: OutboundRequest): Promise<Prepared | SendResult> {
  if (request.type === 'text') {
    return {
      row: { type: 'text', body: request.body },
      send: (c, to) => sendSalesText({ phoneNumberId: c.phoneNumberId, token: c.token, to, body: request.body }),
    }
  }

  if (request.type === 'template') {
    let templates: Awaited<ReturnType<typeof listApprovedTemplates>>
    try {
      templates = await listApprovedTemplates(conn.wabaId, conn.token)
    } catch (err) {
      // Falha da Meta ao listar templates (ex.: token expirado) não pode virar 500 genérico.
      return fail(502, err instanceof Error ? err.message : 'Falha ao consultar templates.', {
        tokenExpired: err instanceof MetaApiError && err.isTokenExpired,
      })
    }
    const t = templates.find((x) => x.name === request.templateName && x.language === request.language)
    if (!t) return fail(400, 'Template não encontrado entre os aprovados.')
    if (!t.supported) return fail(400, `Template ainda não suportado (${t.reason}).`)
    const variables = request.variables.slice(0, t.variableCount).map((v) => v.trim())
    if (variables.length < t.variableCount || variables.some((v) => !v)) return fail(400, 'Preencha todas as variáveis do template.')
    return {
      row: {
        type: 'template',
        body: renderTemplate(t.body, variables),
        template_name: t.name,
        template_language: t.language,
        template_variables: variables,
      },
      send: (c, to) => sendSalesTemplate({ phoneNumberId: c.phoneNumberId, token: c.token, to, name: t.name, language: t.language, variables }),
    }
  }

  // Caminho estrito (<lead>/<id>.<ext>): impede '..' e outras pastas do bucket.
  if (!UUID_RE.test(leadId) || !new RegExp(`^${leadId}/[A-Za-z0-9-]+\\.[a-z0-9]+$`, 'i').test(request.mediaPath)) return fail(400, 'Arquivo inválido para esta conversa.')
  const supabase = createAdminClient()
  const { data: blob, error } = await supabase.storage.from(SALES_MEDIA_BUCKET).download(request.mediaPath)
  if (error || !blob) return fail(400, 'Arquivo não encontrado. Envie de novo.')
  const mime = baseMime(request.mime) ?? request.mime
  const check = validateOutboundMedia(mime, blob.size)
  if (!check.ok) return fail(400, check.error)
  const bytes = await blob.arrayBuffer()
  const filename = request.filename ?? request.mediaPath.split('/').pop() ?? 'arquivo'
  return {
    row: { type: check.kind, body: request.caption, media_path: request.mediaPath, media_mime: mime, media_filename: request.filename },
    send: async (c, to) => {
      const mediaId = await uploadSalesMedia({ phoneNumberId: c.phoneNumberId, token: c.token, bytes, mime, filename })
      return sendSalesMedia({ phoneNumberId: c.phoneNumberId, token: c.token, to, kind: check.kind, mediaId, caption: request.caption, filename: request.filename })
    },
  }
}

function report(what: string, message: string, messageId: string) {
  Sentry.captureMessage(`sales: enviada na Meta, mas falhou ao atualizar ${what}: ${message}`, {
    level: 'error',
    tags: { area: 'sales', flow: 'send' },
    extra: { messageId },
  })
}

async function deliver(p: { conn: SalesConnection; leadId: string; phone: string; messageId: string; prepared: Prepared; now: Date }): Promise<SendResult> {
  const supabase = createAdminClient()
  try {
    const sent = await p.prepared.send(p.conn, p.phone)
    // A Meta já aceitou: falha de gravação não vira falha de envio, só vai para o Sentry.
    const { error: msgErr } = await supabase.from('sales_messages').update({ whatsapp_id: sent.id, status: 'enviada', error: null }).eq('id', p.messageId)
    if (msgErr) report('mensagem', msgErr.message, p.messageId)
    const { error: leadErr } = await supabase
      .from('sales_leads')
      .update({ last_message_at: p.now.toISOString(), last_message_preview: messagePreview(p.prepared.row.type, p.prepared.row.body) })
      .eq('id', p.leadId)
    if (leadErr) report('lead', leadErr.message, p.messageId)
    // O lead passa a usar o telefone como o WhatsApp o reconhece (ex.: sem o 9
    // do celular), que é o `from` da resposta no webhook. Se outro lead já tem
    // esse telefone (unique), mantém como está: o sales_record_inbound também
    // casa pela chave brasileira (DDD + 8 dígitos finais).
    if (sent.waId && sent.waId !== p.phone) {
      const { error: phoneErr } = await supabase.from('sales_leads').update({ phone: sent.waId }).eq('id', p.leadId)
      if (phoneErr) report('telefone do lead', phoneErr.message, p.messageId)
    }
    return { ok: true, messageId: p.messageId }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Falha no envio.'
    await supabase.from('sales_messages').update({ status: 'falhou', error: message }).eq('id', p.messageId)
    return fail(502, message, { tokenExpired: err instanceof MetaApiError && err.isTokenExpired, messageId: p.messageId })
  }
}

async function loadLead(leadId: string) {
  const { data } = await createAdminClient().from('sales_leads').select('id, phone, last_inbound_at').eq('id', leadId).maybeSingle()
  return data
}

export async function sendFromPanel(p: { leadId: string; request: OutboundRequest; userId: string; now?: Date }): Promise<SendResult> {
  const now = p.now ?? new Date()
  const conn = await getSalesConnection()
  if (!conn) return fail(409, 'O número comercial não está conectado.')

  const lead = await loadLead(p.leadId)
  if (!lead) return fail(404, 'Conversa não encontrada.')
  if (p.request.type !== 'template' && !isWindowOpen(lead.last_inbound_at, now)) {
    return fail(422, 'A janela de 24h fechou. Envie um template.')
  }

  const prepared = await prepare(conn, lead.id, p.request)
  if ('ok' in prepared) return prepared

  const { data: inserted, error } = await createAdminClient()
    .from('sales_messages')
    .insert({ lead_id: lead.id, direction: 'out', status: 'enviando', sent_by: p.userId, created_at: now.toISOString(), ...prepared.row })
    .select('id')
    .single()
  if (error || !inserted) return fail(500, error?.message ?? 'Falha ao gravar a mensagem.')

  return deliver({ conn, leadId: lead.id, phone: lead.phone, messageId: inserted.id, prepared, now })
}

export async function retrySend(p: { messageId: string; userId: string; now?: Date }): Promise<SendResult> {
  const now = p.now ?? new Date()
  const supabase = createAdminClient()
  const { data: msg } = await supabase
    .from('sales_messages')
    .select('id, lead_id, direction, status, type, body, media_path, media_mime, media_filename, template_name, template_language, template_variables')
    .eq('id', p.messageId)
    .maybeSingle()
  if (!msg || msg.direction !== 'out') return fail(404, 'Mensagem não encontrada.')
  if (msg.status !== 'falhou') return fail(409, 'Só dá para reenviar mensagem que falhou.')

  const request: OutboundRequest | null =
    msg.type === 'text'
      ? { type: 'text', body: msg.body ?? '' }
      : msg.type === 'template'
        ? { type: 'template', templateName: msg.template_name ?? '', language: msg.template_language ?? 'pt_BR', variables: msg.template_variables ?? [] }
        : msg.media_path
          ? { type: 'media', mediaPath: msg.media_path, mime: msg.media_mime ?? '', filename: msg.media_filename, caption: msg.body }
          : null
  if (!request) return fail(400, 'Não dá para reenviar esta mensagem.')

  const conn = await getSalesConnection()
  if (!conn) return fail(409, 'O número comercial não está conectado.')
  const lead = await loadLead(msg.lead_id)
  if (!lead) return fail(404, 'Conversa não encontrada.')
  if (request.type !== 'template' && !isWindowOpen(lead.last_inbound_at, now)) {
    return fail(422, 'A janela de 24h fechou. Envie um template.')
  }
  const prepared = await prepare(conn, lead.id, request)
  if ('ok' in prepared) return prepared

  // Reivindica a linha de forma atômica: só um retry concorrente passa.
  const { data: claimed } = await supabase
    .from('sales_messages')
    .update({ status: 'enviando', error: null, sent_by: p.userId })
    .eq('id', msg.id)
    .eq('status', 'falhou')
    .select('id')
  if (!claimed || claimed.length === 0) return fail(409, 'Esta mensagem já está sendo reenviada.')
  return deliver({ conn, leadId: lead.id, phone: lead.phone, messageId: msg.id, prepared, now })
}
