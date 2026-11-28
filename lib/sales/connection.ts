import { createAdminClient } from '@/lib/supabase/server'
import { decryptToken } from '@/lib/crypto'

// Conexão do número comercial (uma linha só). O webhook consulta o
// phone_number_id a cada mensagem de qualquer clínica, então ele fica em cache
// de 60 s por instância. Conectar/desconectar invalida a instância atual; as
// outras se acertam no máximo em 60 s.

export interface SalesConnection {
  wabaId: string
  phoneNumberId: string
  displayPhoneNumber: string | null
  verifiedName: string | null
  token: string
  templatesSeededAt: string | null
}

const TTL_MS = 60_000
let cached: { at: number; value: string | null } | null = null

export function invalidateSalesConnectionCache(): void {
  cached = null
}

export async function getSalesConnection(): Promise<SalesConnection | null> {
  const { data, error } = await createAdminClient()
    .from('sales_whatsapp_connection')
    .select('waba_id, phone_number_id, display_phone_number, verified_name, meta_token, templates_seeded_at')
    .maybeSingle()
  if (error || !data) return null
  return {
    wabaId: data.waba_id,
    phoneNumberId: data.phone_number_id,
    displayPhoneNumber: data.display_phone_number,
    verifiedName: data.verified_name,
    token: decryptToken(data.meta_token),
    templatesSeededAt: data.templates_seeded_at,
  }
}

export async function getSalesPhoneNumberId(): Promise<string | null> {
  if (cached && Date.now() - cached.at < TTL_MS) return cached.value
  const { data, error } = await createAdminClient()
    .from('sales_whatsapp_connection')
    .select('phone_number_id')
    .maybeSingle()
  if (error) return null
  cached = { at: Date.now(), value: data?.phone_number_id ?? null }
  return cached.value
}
