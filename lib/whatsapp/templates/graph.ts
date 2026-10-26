import { graphFetch, MetaApiError } from '@/lib/meta/graph'
import type { TemplateDefinition } from './registry'

// Chamadas à Graph API sobre templates de uma WABA. Token nunca sai daqui em
// log nem em mensagem de erro.

export type TemplateStatus =
  | 'missing'
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'paused'
  | 'disabled'
  | 'divergent'
  | 'no_permission'
  | 'error'

export interface MetaTemplate {
  id: string
  name: string
  language: string
  status: string
  category?: string
  rejected_reason?: string
  components?: { type: string; text?: string }[]
}

const LIST_FIELDS = 'id,name,language,status,category,components,rejected_reason'
// Uma WABA tem no máximo algumas centenas de templates; o teto só evita laço infinito.
const MAX_PAGES = 20

/** Todos os templates da WABA, seguindo a paginação por cursor. */
export async function listTemplates(wabaId: string, token: string): Promise<MetaTemplate[]> {
  const all: MetaTemplate[] = []
  let after: string | undefined
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = await graphFetch<{ data?: MetaTemplate[]; paging?: { next?: string; cursors?: { after?: string } } }>(
      `/${wabaId}/message_templates`,
      { token, params: { fields: LIST_FIELDS, limit: '200', ...(after ? { after } : {}) } }
    )
    all.push(...(res.data ?? []))
    after = res.paging?.next ? res.paging.cursors?.after : undefined
    if (!after) break
  }
  return all
}

export function buildCreatePayload(t: TemplateDefinition): Record<string, unknown> {
  const body: Record<string, unknown> = { type: 'BODY', text: t.body }
  if (t.bodyExample.length > 0) body.example = { body_text: [t.bodyExample] }
  return {
    name: t.name,
    language: t.language,
    category: t.category,
    components: [
      body,
      ...(t.footer ? [{ type: 'FOOTER', text: t.footer }] : []),
      ...(t.quickReply ? [{ type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: t.quickReply }] }] : []),
    ],
  }
}

export async function createTemplate(
  wabaId: string,
  token: string,
  t: TemplateDefinition
): Promise<{ id: string | null; status: string | null; category: string | null }> {
  const res = await graphFetch<{ id?: string; status?: string; category?: string }>(`/${wabaId}/message_templates`, {
    token,
    method: 'POST',
    body: buildCreatePayload(t),
  })
  return { id: res.id ?? null, status: res.status ?? null, category: res.category ?? null }
}

/** Texto do BODY normalizado para comparar com o registro. */
export function normalizeBody(text: string | null | undefined): string {
  return (text ?? '').replace(/\r\n/g, '\n').trim()
}

export function bodyOf(t: MetaTemplate): string {
  return normalizeBody(t.components?.find((c) => c.type?.toUpperCase() === 'BODY')?.text)
}

/** Status da Meta (lista ou webhook) → status da tabela. */
export function mapMetaStatus(status: string | null | undefined): TemplateStatus {
  switch ((status ?? '').toUpperCase()) {
    case 'APPROVED':
    case 'REINSTATED':
      return 'approved'
    case 'PENDING':
    case 'IN_APPEAL':
      return 'pending'
    case 'REJECTED':
      return 'rejected'
    case 'PAUSED':
      return 'paused'
    case 'DISABLED':
      return 'disabled'
    case 'DELETED':
    case 'PENDING_DELETION':
      return 'missing'
    default:
      return 'error'
  }
}

// 10 = sem permissão para a operação; 200 = permissão do escopo ausente.
// 190 (token revogado/expirado) cai junto: o remédio é o mesmo, reconectar.
const PERMISSION_CODES = new Set([10, 190, 200])
// A Meta segura o nome por algumas semanas depois de um template ser apagado.
const NAME_BEING_DELETED_SUBCODE = 2388023

export function classifyGraphError(err: unknown): { status: 'no_permission' | 'error'; message: string } {
  if (err instanceof MetaApiError) {
    if ((err.code !== null && PERMISSION_CODES.has(err.code)) || /permission|scope/i.test(err.message)) {
      return { status: 'no_permission', message: err.message }
    }
    if (err.subcode === NAME_BEING_DELETED_SUBCODE) {
      return { status: 'error', message: `Nome bloqueado pela Meta após exclusão recente: ${err.message}` }
    }
    return { status: 'error', message: err.message }
  }
  return { status: 'error', message: err instanceof Error ? err.message : String(err) }
}
