import * as Sentry from '@sentry/nextjs'
import { createAdminClient } from '@/lib/supabase/server'
import { downloadWhatsAppMedia } from '@/lib/bot/insurance-card'
import { parseProfileName } from '@/lib/whatsapp/profile-name'
import type { SalesMessageStatus, SalesMessageType } from '@/types/database'
import { getSalesConnection } from './connection'
import { sendSalesPush } from './push'
import { extensionForMime, INBOUND_MAX_BYTES, leadDisplayName, messagePreview, normalizeInboundMime, SALES_MEDIA_BUCKET } from './rules'

// Eventos da Meta para o número comercial. Chamado pelo webhook único depois de
// validar a assinatura. Não toca em nada da Clara. Nunca lança.

type Msg = Record<string, unknown> & { type?: string }
type MediaPart = { id?: string; mime_type?: string; caption?: string; filename?: string }

const MEDIA_TYPES: Record<string, SalesMessageType> = {
  image: 'image',
  sticker: 'image',
  audio: 'audio',
  voice: 'audio',
  video: 'video',
  document: 'document',
}

const OTHER_LABEL: Record<string, string> = {
  location: '[localização]',
  contacts: '[contato]',
  reaction: '[reação]',
  order: '[pedido pelo catálogo do WhatsApp]',
  system: '[aviso do WhatsApp: a pessoa trocou de número ou de conta]',
  // A pessoa abriu a conversa pela 1ª vez (link, anúncio) e ainda não escreveu.
  request_welcome: '[a pessoa abriu a conversa e ainda não escreveu nada]',
}

// O número comercial só existe no sistema (não há celular com o app): o que a
// Meta não repassa precisa de um rótulo que diga o que foi e o que fazer.
const UNSUPPORTED_LABEL: Record<string, string> = {
  poll: '[enquete — o WhatsApp não repassa enquetes ao sistema]',
  edit: '[a pessoa editou uma mensagem — o WhatsApp não repassa a edição]',
  view_once: '[foto ou vídeo de visualização única — o WhatsApp não repassa ao sistema]',
  event: '[convite de evento — o WhatsApp não repassa ao sistema]',
}

const UNSUPPORTED_FALLBACK =
  '[a pessoa mandou algo que o WhatsApp não repassa ao sistema (ex.: enquete, visualização única) — peça para reenviar como texto ou foto]'

function unsupportedLabel(message: Msg): string {
  const kind = (message.unsupported as { type?: unknown } | undefined)?.type
  return (typeof kind === 'string' && UNSUPPORTED_LABEL[kind]) || UNSUPPORTED_FALLBACK
}

export function parseSalesInbound(message: Msg): {
  type: SalesMessageType
  body: string | null
  mediaId: string | null
  mime: string | null
  filename: string | null
} {
  const t = message.type ?? ''
  if (t === 'text') {
    return { type: 'text', body: (message.text as { body?: string })?.body ?? '', mediaId: null, mime: null, filename: null }
  }
  if (t === 'button') {
    return { type: 'text', body: (message.button as { text?: string })?.text ?? '', mediaId: null, mime: null, filename: null }
  }
  if (t === 'interactive') {
    const i = message.interactive as { button_reply?: { title?: string }; list_reply?: { title?: string } } | undefined
    return { type: 'text', body: i?.button_reply?.title ?? i?.list_reply?.title ?? '[mensagem]', mediaId: null, mime: null, filename: null }
  }
  const mediaType = MEDIA_TYPES[t]
  if (mediaType) {
    const part = (message[t] ?? {}) as MediaPart
    return {
      type: mediaType,
      body: part.caption ?? null,
      mediaId: part.id ?? null,
      mime: normalizeInboundMime(part.mime_type),
      filename: part.filename ?? null,
    }
  }
  const body =
    t === 'unsupported'
      ? unsupportedLabel(message)
      : (OTHER_LABEL[t] ?? `[tipo de mensagem que o sistema ainda não mostra: ${t || 'desconhecido'}]`)
  return { type: 'outro', body, mediaId: null, mime: null, filename: null }
}

const STATUS_MAP: Record<string, SalesMessageStatus> = {
  sent: 'enviada',
  delivered: 'entregue',
  read: 'lida',
  failed: 'falhou',
}

export function mapMetaStatus(status: string): SalesMessageStatus | null {
  return STATUS_MAP[status] ?? null
}

function metaTimestamp(ts: unknown): string {
  const n = Number(ts)
  return Number.isFinite(n) && n > 0 ? new Date(n * 1000).toISOString() : new Date().toISOString()
}

async function markMediaUnavailable(messageId: string): Promise<void> {
  const { error } = await createAdminClient().from('sales_messages').update({ error: 'mídia indisponível' }).eq('id', messageId)
  if (error) throw new Error(`sales_messages update: ${error.message}`)
}

async function storeInboundMedia(leadId: string, messageId: string, mediaId: string): Promise<void> {
  const supabase = createAdminClient()
  const conn = await getSalesConnection()
  const result = conn
    ? await downloadWhatsAppMedia(mediaId, conn.token, fetch, { normalizeMime: normalizeInboundMime, maxBytes: INBOUND_MAX_BYTES })
    : ({ ok: false } as const)
  if (!result.ok) {
    await markMediaUnavailable(messageId)
    return
  }
  const path = `${leadId}/${messageId}.${extensionForMime(result.mime)}`
  const { error } = await supabase.storage
    .from(SALES_MEDIA_BUCKET)
    .upload(path, result.bytes, { contentType: result.mime, upsert: true })
  if (error) {
    await markMediaUnavailable(messageId)
    return
  }
  const { error: updError } = await supabase.from('sales_messages').update({ media_path: path, media_mime: result.mime }).eq('id', messageId)
  if (updError) throw new Error(`sales_messages update: ${updError.message}`)
}

// Mídia isolada: falha aqui nunca derruba o aviso nem some em silêncio.
async function storeInboundMediaSafe(leadId: string, messageId: string, mediaId: string): Promise<void> {
  try {
    await storeInboundMedia(leadId, messageId, mediaId)
  } catch (err) {
    Sentry.captureException(err, { tags: { area: 'sales', flow: 'media' } })
    await markMediaUnavailable(messageId).catch((e) => Sentry.captureException(e, { tags: { area: 'sales', flow: 'media' } }))
  }
}

async function handleMessage(message: Msg, contacts: unknown): Promise<void> {
  if (message.group_id) return
  const from = String(message.from ?? '')
  const whatsappId = String(message.id ?? '')
  if (!from || !whatsappId) return

  const parsed = parseSalesInbound(message)
  const preview = messagePreview(parsed.type, parsed.body)
  const supabase = createAdminClient()

  const { data, error } = await supabase.rpc('sales_record_inbound', {
    p_phone: from,
    p_profile_name: parseProfileName(contacts, from),
    p_whatsapp_id: whatsappId,
    p_type: parsed.type,
    p_body: parsed.body,
    p_media_mime: parsed.mime,
    p_media_filename: parsed.filename,
    p_preview: preview,
    p_at: metaTimestamp(message.timestamp),
  })
  if (error) throw new Error(`sales_record_inbound: ${error.message}`)
  const row = (data as { message_id: string; lead_id: string }[] | null)?.[0]
  if (!row) return // reenvio da Meta: já gravado

  const { data: lead } = await supabase
    .from('sales_leads')
    .select('display_name, profile_name, phone')
    .eq('id', row.lead_id)
    .maybeSingle()
  await sendSalesPush({
    title: lead ? leadDisplayName(lead) : from,
    body: preview,
    url: `/admin/conversas?lead=${row.lead_id}`,
  })

  // Aviso primeiro: o download pode demorar ou falhar sem atrasar/perder o push.
  if (parsed.mediaId) await storeInboundMediaSafe(row.lead_id, row.message_id, parsed.mediaId)
}

async function handleStatus(s: Record<string, unknown>): Promise<void> {
  const status = mapMetaStatus(String(s.status ?? ''))
  if (!status || !s.id) return
  const errors = s.errors as { title?: string; message?: string; error_data?: { details?: string } }[] | undefined
  const e = errors?.[0]
  const { error } = await createAdminClient().rpc('sales_apply_status', {
    p_whatsapp_id: String(s.id),
    p_status: status,
    p_error: status === 'falhou' ? (e?.error_data?.details ?? e?.message ?? e?.title ?? 'Falha no envio') : null,
  })
  if (error) throw new Error(`sales_apply_status: ${error.message}`)
}

export async function handleSalesWebhook(value: Record<string, unknown>): Promise<void> {
  const messages = Array.isArray(value.messages) ? (value.messages as Msg[]) : []
  const statuses = Array.isArray(value.statuses) ? (value.statuses as Record<string, unknown>[]) : []
  for (const m of messages) {
    await handleMessage(m, value.contacts).catch((err) => Sentry.captureException(err, { tags: { area: 'sales', flow: 'inbound' } }))
  }
  for (const s of statuses) {
    await handleStatus(s).catch((err) => Sentry.captureException(err, { tags: { area: 'sales', flow: 'status' } }))
  }
}
