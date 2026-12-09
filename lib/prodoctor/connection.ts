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

/** Conexão ligada e completa, decriptada; null se não existe, desligada, incompleta, tabela ausente ou segredo ilegível. */
export async function loadProdoctorConnection(
  supabase: SupabaseAdmin,
  workspaceId: string,
): Promise<ProdoctorConnection | null> {
  const { data, error } = await supabase
    .from('prodoctor_connections')
    .select('enabled, api_key_enc, api_password_enc, local_codigo, usuario_codigo, particular_convenio_codigo')
    .eq('workspace_id', workspaceId)
    .maybeSingle()
  if (error || !data) return null
  if (!data.enabled || data.local_codigo == null || data.usuario_codigo == null) return null
  let apiKey: string
  let apiPassword: string
  try {
    apiKey = decryptToken(data.api_key_enc)
    apiPassword = decryptToken(data.api_password_enc)
  } catch {
    // chave de criptografia rotacionada ou valor corrompido: trata como sem conexão
    return null
  }
  return {
    workspaceId,
    enabled: true,
    apiKey,
    apiPassword,
    localCodigo: data.local_codigo,
    usuarioCodigo: data.usuario_codigo,
    particularConvenioCodigo: data.particular_convenio_codigo,
  }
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
