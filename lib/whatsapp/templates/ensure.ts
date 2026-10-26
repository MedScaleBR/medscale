import type { SupabaseClient } from '@supabase/supabase-js'
import { createAdminClient } from '@/lib/supabase/server'
import { decryptToken } from '@/lib/crypto'
import type { Database } from '@/types/database'
import { getTemplate, requiredTemplates, type TemplateDefinition } from './registry'
import { loadTemplateContext } from './context'
import {
  bodyOf,
  classifyGraphError,
  createTemplate,
  listTemplates,
  mapMetaStatus,
  normalizeBody,
  type MetaTemplate,
  type TemplateStatus,
} from './graph'
import { alertTemplateProblem } from './alerts'

export { loadTemplateContext }

// Provisiona e acompanha os templates de cada WABA a partir do registro.
// Regras:
// - nunca edita nem apaga template na Meta: corpo diferente vira `divergent`;
// - nunca lança: quem chama (signup, toggle, módulo) não pode quebrar por isso;
// - log só com waba_id, nome do template e status (nunca token).
// Grava com o service role: whatsapp_templates não tem policy de escrita.

type Supabase = SupabaseClient<Database>

export interface TemplateSyncResult {
  name: string
  language: string
  status: TemplateStatus
  action: 'created' | 'synced' | 'divergent' | 'failed'
  error?: string
}

export interface TemplateState {
  name: string
  language: string
  status: TemplateStatus
  category?: string | null
  meta_template_id?: string | null
  rejected_reason?: string | null
  last_error?: string | null
}

const ALERT_STATUSES = new Set<TemplateStatus>(['rejected', 'paused', 'disabled'])

/** A Meta manda "NONE" quando não há motivo de rejeição. */
export function cleanReason(reason: string | null | undefined): string | null {
  return reason && reason.toUpperCase() !== 'NONE' ? reason : null
}

/**
 * Grava o estado de cada template e avisa os admins da MedScale quando um
 * deles acabou de ficar rejeitado/pausado/desativado ou virou MARKETING.
 * Uma linha por vez: cada chamada traz só as colunas que conhece.
 */
export async function recordTemplateStates(supabase: Supabase, wabaId: string, states: TemplateState[]): Promise<void> {
  if (states.length === 0) return
  const { data: previous } = await supabase
    .from('whatsapp_templates')
    .select('name, language, status, category')
    .eq('waba_id', wabaId)
  const prev = new Map((previous ?? []).map((r) => [`${r.name}:${r.language}`, r]))
  const now = new Date().toISOString()

  for (const s of states) {
    const { error } = await supabase
      .from('whatsapp_templates')
      .upsert({ waba_id: wabaId, ...s, last_synced_at: now }, { onConflict: 'waba_id,name,language' })
    if (error) {
      console.error(`[templates] gravação falhou waba=${wabaId} template=${s.name} status=${s.status}`)
      continue
    }
    console.log(`[templates] waba=${wabaId} template=${s.name} status=${s.status}`)

    const before = prev.get(`${s.name}:${s.language}`)
    if (ALERT_STATUSES.has(s.status) && before?.status !== s.status) {
      await alertTemplateProblem(supabase, {
        wabaId,
        name: s.name,
        language: s.language,
        problem: s.status as 'rejected' | 'paused' | 'disabled',
        reason: s.rejected_reason,
      })
    }
    if (s.category?.toUpperCase() === 'MARKETING' && before?.category?.toUpperCase() !== 'MARKETING') {
      await alertTemplateProblem(supabase, { wabaId, name: s.name, language: s.language, problem: 'marketing' })
    }
  }
}

/** Compara a WABA com o registro e cria o que falta. Nunca edita o que existe. */
async function reconcile(
  supabase: Supabase,
  wabaId: string,
  token: string | null,
  defs: TemplateDefinition[]
): Promise<TemplateSyncResult[]> {
  if (!token) {
    const states = defs.map((d) => ({ name: d.name, language: d.language, status: 'no_permission' as const, last_error: 'WhatsApp sem token' }))
    await recordTemplateStates(supabase, wabaId, states)
    return states.map((s) => ({ name: s.name, language: s.language, status: s.status, action: 'failed', error: s.last_error }))
  }

  let existing: MetaTemplate[]
  try {
    existing = await listTemplates(wabaId, token)
  } catch (err) {
    const { status, message } = classifyGraphError(err)
    await recordTemplateStates(
      supabase,
      wabaId,
      defs.map((d) => ({ name: d.name, language: d.language, status, last_error: message }))
    )
    return defs.map((d) => ({ name: d.name, language: d.language, status, action: 'failed', error: message }))
  }

  const results: TemplateSyncResult[] = []
  const states: TemplateState[] = []

  for (const def of defs) {
    const found = existing.find((t) => t.name === def.name && t.language === def.language)

    if (!found) {
      try {
        const created = await createTemplate(wabaId, token, def)
        const status = mapMetaStatus(created.status ?? 'PENDING')
        states.push({
          name: def.name,
          language: def.language,
          status,
          category: created.category ?? def.category,
          meta_template_id: created.id,
          rejected_reason: null,
          last_error: null,
        })
        results.push({ name: def.name, language: def.language, status, action: 'created' })
      } catch (err) {
        const { status, message } = classifyGraphError(err)
        states.push({ name: def.name, language: def.language, status, last_error: message })
        results.push({ name: def.name, language: def.language, status, action: 'failed', error: message })
      }
      continue
    }

    const base = { name: def.name, language: def.language, category: found.category ?? null, meta_template_id: found.id }
    if (bodyOf(found) !== normalizeBody(def.body)) {
      states.push({ ...base, status: 'divergent', rejected_reason: null, last_error: 'Corpo na Meta diferente do registro' })
      results.push({ name: def.name, language: def.language, status: 'divergent', action: 'divergent' })
      continue
    }

    const status = mapMetaStatus(found.status)
    states.push({
      ...base,
      status,
      rejected_reason: cleanReason(found.rejected_reason),
      last_error: status === 'error' ? `Status da Meta: ${found.status}` : null,
    })
    results.push({ name: def.name, language: def.language, status, action: 'synced' })
  }

  await recordTemplateStates(supabase, wabaId, states)
  return results
}

/**
 * Cria na WABA da account os templates que ela precisa e registra o status de
 * cada um. Idempotente. `only` restringe aos nomes dados (entre os necessários).
 */
export async function ensureTemplates(accountId: string, opts: { only?: string[] } = {}): Promise<TemplateSyncResult[]> {
  try {
    const supabase = createAdminClient()
    const { data: conn } = await supabase
      .from('bot_config')
      .select('waba_id, meta_token')
      .eq('account_id', accountId)
      .maybeSingle()
    if (!conn?.waba_id) return []

    const ctx = await loadTemplateContext(supabase, accountId)
    const defs = requiredTemplates(ctx, opts.only)
    if (defs.length === 0) return []

    return await reconcile(supabase, conn.waba_id, conn.meta_token ? decryptToken(conn.meta_token) : null, defs)
  } catch {
    console.error(`[templates] ensureTemplates falhou account=${accountId}`)
    return []
  }
}

/** Atualiza (e recria, se sumiu da WABA) os templates já registrados para a WABA. */
export async function syncTemplateStatus(wabaId: string): Promise<void> {
  try {
    const supabase = createAdminClient()
    const [{ data: rows }, { data: conn }] = await Promise.all([
      supabase.from('whatsapp_templates').select('name, language').eq('waba_id', wabaId),
      supabase
        .from('bot_config')
        .select('meta_token')
        .eq('waba_id', wabaId)
        .not('meta_token', 'is', null)
        .limit(1)
        .maybeSingle(),
    ])
    // Só o que ainda está no registro: template aposentado do código fica como está.
    const defs = (rows ?? [])
      .map((r) => {
        const def = getTemplate(r.name)
        return def?.language === r.language ? def : undefined
      })
      .filter((d): d is TemplateDefinition => !!d)
    if (defs.length === 0) return

    await reconcile(supabase, wabaId, conn?.meta_token ? decryptToken(conn.meta_token) : null, defs)
  } catch {
    console.error(`[templates] syncTemplateStatus falhou waba=${wabaId}`)
  }
}

/**
 * O template pode ser enviado por essa account? Todo envio de template passa
 * por aqui antes. Sem linha (ou com qualquer status que não `approved`) = não.
 * Erro de leitura do banco (ex.: migration ainda não aplicada) = sim, para não
 * calar os envios que já funcionam — o envio em si continua podendo falhar.
 */
export async function isTemplateApproved(accountId: string, name: string, supabase: Supabase = createAdminClient()): Promise<boolean> {
  const language = getTemplate(name)?.language ?? 'pt_BR'
  const { data: conn, error: connError } = await supabase
    .from('bot_config')
    .select('waba_id')
    .eq('account_id', accountId)
    .maybeSingle()
  if (connError) {
    console.error(`[templates] leitura do bot_config falhou account=${accountId}`)
    return true
  }
  if (!conn?.waba_id) return false

  const { data, error } = await supabase
    .from('whatsapp_templates')
    .select('status')
    .eq('waba_id', conn.waba_id)
    .eq('name', name)
    .eq('language', language)
    .maybeSingle()
  if (error) {
    console.error(`[templates] leitura do status falhou waba=${conn.waba_id} template=${name}`)
    return true
  }
  return data?.status === 'approved'
}

/** isTemplateApproved com cache por (account, template) — para os crons que iteram muitas linhas. */
export function templateApprovalCache(supabase: Supabase = createAdminClient()) {
  const cache = new Map<string, Promise<boolean>>()
  return (accountId: string, name: string): Promise<boolean> => {
    const key = `${accountId}:${name}`
    let hit = cache.get(key)
    if (!hit) {
      hit = isTemplateApproved(accountId, name, supabase)
      cache.set(key, hit)
    }
    return hit
  }
}
