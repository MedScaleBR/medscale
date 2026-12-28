import type { SupabaseClient } from '@supabase/supabase-js'
import type { AppointmentModality, Database } from '@/types/database'

// Modalidade da consulta (appointments.modality). Só é preenchida nas unidades
// ProDoctor com "Atende teleconsulta" ligado; nas outras fica null e nada aparece.

const LABELS: Record<AppointmentModality, string> = { presencial: 'Presencial', teleconsulta: 'Teleconsulta' }

export function modalityLabel(modality: AppointmentModality | null | undefined): string | null {
  return modality ? LABELS[modality] : null
}

/** "Consulta · Teleconsulta"; sem modalidade, o texto fica como está. */
export function withModality(text: string, modality: AppointmentModality | null | undefined): string {
  const label = modalityLabel(modality)
  return label ? `${text} · ${label}` : text
}

/** Valor do marcador MODALIDADE; qualquer outra coisa é null. */
export function parseModality(raw: string | null | undefined): AppointmentModality | null {
  const value = raw?.trim().toLowerCase().replace(/\.$/, '')
  return value === 'presencial' || value === 'teleconsulta' ? value : null
}

/**
 * Modalidade por id de consulta. À parte da consulta principal: sem a coluna
 * (migration pendente) ou com erro, devolve vazio e nada mais quebra.
 */
export async function loadModalities(
  supabase: SupabaseClient<Database>,
  ids: string[],
): Promise<Map<string, AppointmentModality>> {
  const map = new Map<string, AppointmentModality>()
  if (ids.length === 0) return map
  const { data, error } = await supabase.from('appointments').select('id, modality').in('id', ids)
  if (error || !Array.isArray(data)) return map
  for (const row of data) if (row.modality) map.set(row.id, row.modality)
  return map
}
