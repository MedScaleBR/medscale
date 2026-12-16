import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/types/database'
import { decryptToken } from '@/lib/crypto'
import { prodoctorErrorText, type ProdoctorCredentials } from '@/lib/prodoctor/client'

type SupabaseAdmin = SupabaseClient<Database>

export interface ProdoctorConnection extends ProdoctorCredentials {
  workspaceId: string
  enabled: boolean
  localCodigo: number
  usuarioCodigo: number
  particularConvenioCodigo: number | null
}

export type ProdoctorUnitState =
  | { kind: 'off' } // sem conexão ou desligada: fluxo atual
  | { kind: 'unavailable' } // ligada, mas incompleta, ilegível ou erro de leitura
  | { kind: 'on'; conn: ProdoctorConnection }

/** Tabela ausente (migration pendente): Postgres 42P01 ou PostgREST PGRST205. */
function isMissingTable(error: { code?: string; message?: string }): boolean {
  if (error.code === '42P01' || error.code === 'PGRST205') return true
  return /does not exist|schema cache/i.test(error.message ?? '')
}

/**
 * Estado do ProDoctor numa unidade. Diferente de loadProdoctorConnection,
 * separa "desligada" (off: fluxo normal) de "ligada mas sem como usar"
 * (unavailable: nunca cair no fluxo sem ProDoctor). Nunca lança.
 * Só com o client admin: quem chama confere antes o acesso à unidade.
 */
export async function getProdoctorUnitState(
  supabase: SupabaseAdmin,
  workspaceId: string,
): Promise<ProdoctorUnitState> {
  try {
    const { data, error } = await supabase
      .from('prodoctor_connections')
      .select('enabled, api_key_enc, api_password_enc, local_codigo, usuario_codigo, particular_convenio_codigo')
      .eq('workspace_id', workspaceId)
      .maybeSingle()
    if (error) return isMissingTable(error as { code?: string; message?: string }) ? { kind: 'off' } : { kind: 'unavailable' }
    if (!data || !data.enabled) return { kind: 'off' }
    if (data.local_codigo == null || data.usuario_codigo == null) return { kind: 'unavailable' }
    let apiKey: string
    let apiPassword: string
    try {
      apiKey = decryptToken(data.api_key_enc)
      apiPassword = decryptToken(data.api_password_enc)
    } catch {
      // chave de criptografia rotacionada ou valor corrompido
      return { kind: 'unavailable' }
    }
    return {
      kind: 'on',
      conn: {
        workspaceId,
        enabled: true,
        apiKey,
        apiPassword,
        localCodigo: data.local_codigo,
        usuarioCodigo: data.usuario_codigo,
        particularConvenioCodigo: data.particular_convenio_codigo,
      },
    }
  } catch {
    return { kind: 'unavailable' }
  }
}

/** Conexão ligada e completa, decriptada; null se não existe, desligada, incompleta, tabela ausente ou segredo ilegível. */
export async function loadProdoctorConnection(
  supabase: SupabaseAdmin,
  workspaceId: string,
): Promise<ProdoctorConnection | null> {
  const state = await getProdoctorUnitState(supabase, workspaceId)
  return state.kind === 'on' ? state.conn : null
}

/** Registra o resultado da última chamada. Nunca lança. */
export async function recordProdoctorResult(
  supabase: SupabaseAdmin,
  workspaceId: string,
  err: unknown | null,
): Promise<void> {
  try {
    const now = new Date().toISOString()
    const patch = err === null
      // Sucesso limpa o erro anterior: senão o card fica vermelho para sempre.
      ? { last_ok_at: now, last_error: null, last_error_at: null }
      : { last_error: prodoctorErrorText(err), last_error_at: now }
    await supabase.from('prodoctor_connections').update(patch).eq('workspace_id', workspaceId)
  } catch {
    // diagnóstico não pode derrubar o fluxo principal
  }
}

/** insurer_id → convenio_codigo. */
export async function loadProdoctorInsurerMap(
  supabase: SupabaseAdmin,
  workspaceId: string,
): Promise<Map<string, number>> {
  const { data } = await supabase
    .from('prodoctor_insurer_map')
    .select('insurer_id, convenio_codigo')
    .eq('workspace_id', workspaceId)
  return new Map((data ?? []).map((r) => [r.insurer_id, r.convenio_codigo]))
}

// Constantes em arquivo próprio (sem imports de servidor) para a /agenda no cliente usá-las.
export { PRODOCTOR_READONLY_ERROR, PRODOCTOR_LOCKED_FIELDS } from '@/lib/prodoctor/readonly'
