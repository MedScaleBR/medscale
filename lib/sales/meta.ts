import { graphUrl, MetaApiError } from '@/lib/meta/graph'
import { toPanelTemplate, type MetaTemplate, type PanelTemplate } from './templates'
import type { OutboundMediaKind } from './rules'

// Chamadas à Cloud API do número comercial. JSON no corpo (o graphFetch manda
// form-urlencoded, que não serve para os objetos aninhados de /messages).

async function metaRequest<T>(path: string, token: string, init: { method?: string; json?: unknown; form?: FormData; params?: Record<string, string> } = {}): Promise<T> {
  const url = new URL(graphUrl(path))
  for (const [k, v] of Object.entries(init.params ?? {})) url.searchParams.set(k, v)
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` }
  let body: BodyInit | undefined
  if (init.json !== undefined) {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(init.json)
  } else if (init.form) {
    body = init.form
  }
  const res = await fetch(url.toString(), { method: init.method ?? (body ? 'POST' : 'GET'), headers, body })
  const json = await res.json().catch(() => null)
  if (!res.ok) {
    const e = json?.error
    throw new MetaApiError(e?.message ?? `Erro ${res.status} da Meta`, e?.code ?? null, e?.error_subcode ?? null, res.status)
  }
  return json as T
}

// `waId` é o telefone como o WhatsApp o reconhece (contacts[0].wa_id). No
// Brasil a Meta costuma tirar o 9 do celular: é com esse número que a resposta
// do lead chega no webhook.
export interface SentMessage {
  id: string
  waId: string | null
}

async function sendMessage(phoneNumberId: string, token: string, to: string, payload: Record<string, unknown>): Promise<SentMessage> {
  const data = await metaRequest<{ messages?: { id: string }[]; contacts?: { wa_id?: string }[] }>(`/${phoneNumberId}/messages`, token, {
    json: { messaging_product: 'whatsapp', recipient_type: 'individual', to, ...payload },
  })
  const id = data.messages?.[0]?.id
  if (!id) throw new MetaApiError('A Meta não devolveu o id da mensagem.', null, null, 200)
  return { id, waId: data.contacts?.[0]?.wa_id ?? null }
}

export function sendSalesText(p: { phoneNumberId: string; token: string; to: string; body: string }): Promise<SentMessage> {
  return sendMessage(p.phoneNumberId, p.token, p.to, { type: 'text', text: { body: p.body, preview_url: true } })
}

export function sendSalesTemplate(p: {
  phoneNumberId: string
  token: string
  to: string
  name: string
  language: string
  variables: string[]
}): Promise<SentMessage> {
  const template: Record<string, unknown> = { name: p.name, language: { code: p.language } }
  if (p.variables.length) {
    template.components = [{ type: 'body', parameters: p.variables.map((text) => ({ type: 'text', text })) }]
  }
  return sendMessage(p.phoneNumberId, p.token, p.to, { type: 'template', template })
}

export async function uploadSalesMedia(p: {
  phoneNumberId: string
  token: string
  bytes: ArrayBuffer
  mime: string
  filename: string
}): Promise<string> {
  const form = new FormData()
  form.set('messaging_product', 'whatsapp')
  form.set('type', p.mime)
  form.set('file', new Blob([p.bytes], { type: p.mime }), p.filename)
  const data = await metaRequest<{ id?: string }>(`/${p.phoneNumberId}/media`, p.token, { form })
  if (!data.id) throw new MetaApiError('A Meta não devolveu o id da mídia.', null, null, 200)
  return data.id
}

export function sendSalesMedia(p: {
  phoneNumberId: string
  token: string
  to: string
  kind: OutboundMediaKind
  mediaId: string
  caption: string | null
  filename: string | null
}): Promise<SentMessage> {
  const media: Record<string, string> = { id: p.mediaId }
  // Áudio não aceita legenda na Cloud API.
  if (p.caption && p.kind !== 'audio') media.caption = p.caption
  if (p.kind === 'document' && p.filename) media.filename = p.filename
  return sendMessage(p.phoneNumberId, p.token, p.to, { type: p.kind, [p.kind]: media })
}

const TEMPLATE_TTL_MS = 5 * 60 * 1000
const templateCache = new Map<string, { at: number; value: PanelTemplate[] }>()

export function clearTemplateCache(): void {
  templateCache.clear()
}

export async function listApprovedTemplates(wabaId: string, token: string): Promise<PanelTemplate[]> {
  const hit = templateCache.get(wabaId)
  if (hit && Date.now() - hit.at < TEMPLATE_TTL_MS) return hit.value
  const data = await metaRequest<{ data?: MetaTemplate[] }>(`/${wabaId}/message_templates`, token, {
    params: { fields: 'name,language,status,category,components', status: 'APPROVED', limit: '200' },
  })
  const value = (data.data ?? []).filter((t) => t.status === 'APPROVED').map(toPanelTemplate)
  templateCache.set(wabaId, { at: Date.now(), value })
  return value
}
