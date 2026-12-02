import { formatBrazilianPhone, normalizeBrazilianPhone } from '@/lib/phone'
import type { SalesMessageType, SalesStage } from '@/types/database'

// Regras puras das conversas comerciais. Sem I/O: usadas pelo servidor (que
// decide) e pela tela (que só mostra).

export const WINDOW_MS = 24 * 60 * 60 * 1000

/** A Meta só aceita texto livre até 24h depois da última mensagem do lead. */
export function isWindowOpen(lastInboundAt: string | null, now: Date = new Date()): boolean {
  return windowRemainingMs(lastInboundAt, now) > 0
}

export function windowRemainingMs(lastInboundAt: string | null, now: Date = new Date()): number {
  if (!lastInboundAt) return 0
  const end = new Date(lastInboundAt).getTime() + WINDOW_MS
  return Math.max(0, end - now.getTime())
}

export type OutboundMediaKind = 'image' | 'audio' | 'video' | 'document'

const MB = 1024 * 1024

export const MEDIA_MAX_BYTES: Record<OutboundMediaKind, number> = {
  image: 5 * MB,
  audio: 16 * MB,
  video: 16 * MB,
  document: 100 * MB,
}

// Formatos aceitos pela Cloud API no envio.
const OUTBOUND_MIME: Record<string, OutboundMediaKind> = {
  'image/jpeg': 'image',
  'image/png': 'image',
  'audio/aac': 'audio',
  'audio/mp4': 'audio',
  'audio/mpeg': 'audio',
  'audio/amr': 'audio',
  'audio/ogg': 'audio',
  'video/mp4': 'video',
  'video/3gpp': 'video',
  'application/pdf': 'document',
  'text/plain': 'document',
  'application/msword': 'document',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'document',
  'application/vnd.ms-excel': 'document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'document',
  'application/vnd.ms-powerpoint': 'document',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'document',
}

const EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'audio/aac': 'aac',
  'audio/mp4': 'm4a',
  'audio/mpeg': 'mp3',
  'audio/amr': 'amr',
  'audio/ogg': 'ogg',
  'video/mp4': 'mp4',
  'video/3gpp': '3gp',
  'application/pdf': 'pdf',
  'text/plain': 'txt',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.ms-powerpoint': 'ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
}

/** "audio/ogg; codecs=opus" → "audio/ogg". */
export function baseMime(mime: string | null | undefined): string | null {
  const base = mime?.split(';')[0].trim().toLowerCase()
  return base || null
}

export function outboundMediaKind(mime: string): OutboundMediaKind | null {
  const base = baseMime(mime)
  return base ? (OUTBOUND_MIME[base] ?? null) : null
}

export function validateOutboundMedia(
  mime: string,
  size: number
): { ok: true; kind: OutboundMediaKind } | { ok: false; error: string } {
  const kind = outboundMediaKind(mime)
  if (!kind) return { ok: false, error: 'Formato de arquivo não aceito pelo WhatsApp.' }
  const max = MEDIA_MAX_BYTES[kind]
  if (size > max) return { ok: false, error: `Arquivo grande demais (máximo ${max / MB} MB para este tipo).` }
  return { ok: true, kind }
}

/** O que guardamos do que o lead manda: tudo que enviamos + figurinha (webp). */
export function normalizeInboundMime(mime: string | null | undefined): string | null {
  const base = baseMime(mime)
  if (!base) return null
  return base in OUTBOUND_MIME || base === 'image/webp' ? base : null
}

export const INBOUND_MAX_BYTES = 100 * MB

export function extensionForMime(mime: string): string {
  return EXTENSIONS[baseMime(mime) ?? ''] ?? 'bin'
}

const TYPE_LABEL: Partial<Record<SalesMessageType, string>> = {
  image: '[imagem]',
  audio: '[áudio]',
  video: '[vídeo]',
  document: '[documento]',
  outro: '[mensagem]',
}

const PREVIEW_MAX = 120

export function messagePreview(type: SalesMessageType, body: string | null): string {
  const label = TYPE_LABEL[type]
  const text = (body ?? '').replace(/\s+/g, ' ').trim()
  const full = label ? (text ? `${label} ${text}` : label) : text
  return full.slice(0, PREVIEW_MAX)
}

/**
 * Telefone digitado na "Nova conversa" → formato do wa_id (só dígitos, com DDI).
 * Com "+" respeita o DDI informado; sem "+" assume Brasil.
 */
export function normalizeLeadPhone(input: string): string | null {
  const trimmed = input.trim()
  if (trimmed.startsWith('+')) {
    const digits = trimmed.replace(/\D/g, '')
    if (digits.startsWith('55')) return normalizeBrazilianPhone(digits)
    return /^\d{8,15}$/.test(digits) ? digits : null
  }
  return normalizeBrazilianPhone(trimmed)
}

/**
 * Formas do mesmo celular brasileiro com e sem o 9 (a Meta varia entre elas).
 * Fora desse formato devolve só o próprio telefone.
 */
export function leadPhoneVariants(phone: string): string[] {
  const m = /^55(\d{2})9?(\d{8})$/.exec(phone)
  if (!m) return [phone]
  return [`55${m[1]}9${m[2]}`, `55${m[1]}${m[2]}`]
}

/**
 * Junta mensagens recarregadas com as que já estão na tela: a versão nova
 * vence por id e a ordem segue created_at.
 */
export function mergeById<T extends { id: string; created_at: string }>(current: T[], incoming: T[]): T[] {
  const byId = new Map(current.map((m) => [m.id, m]))
  for (const m of incoming) byId.set(m.id, m)
  return [...byId.values()].sort((a, b) => a.created_at.localeCompare(b.created_at))
}

type LeadName = { display_name: string | null; profile_name: string | null; phone: string }

/**
 * Linha de lead que dá para pôr na lista. O realtime pode entregar o evento
 * sem a linha (token vencido depois de o iOS suspender o app, erro de RLS):
 * vem `new: {}` e, sem esta checagem, o lead sem telefone derrubava a tela.
 */
export function isCompleteLeadRow<T extends { id: string; phone: string }>(row: Partial<T> | null | undefined): row is T {
  return typeof row?.id === 'string' && row.id !== '' && typeof row.phone === 'string'
}

export function leadDisplayName(lead: LeadName): string {
  return lead.display_name?.trim() || lead.profile_name?.trim() || formatBrazilianPhone(lead.phone ?? '')
}

/** Busca por nome ou pelos 8 dígitos finais (o 9 do celular varia na Meta). */
export function matchesLeadSearch(lead: LeadName, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  const digits = q.replace(/\D/g, '')
  if (digits.length >= 4) {
    const key = digits.length > 8 ? digits.slice(-8) : digits
    if (lead.phone?.includes(key)) return true
  }
  const names = [lead.display_name, lead.profile_name].filter(Boolean).join(' ').toLowerCase()
  return names.includes(q)
}

export const SALES_MEDIA_BUCKET = 'sales-media'

export const STAGE_LABELS: Record<SalesStage, string> = {
  novo: 'Novo',
  em_conversa: 'Em conversa',
  demo_marcada: 'Demo marcada',
  fechou: 'Fechou',
  perdido: 'Perdido',
}
