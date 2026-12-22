import { prodoctorRequest, type ProdoctorCredentials } from '@/lib/prodoctor/client'

export interface CatalogItem {
  codigo: number
  nome: string
}

interface RawItem {
  codigo: number
  nome?: string | null
}

function normalizar(lista: RawItem[] | null | undefined): CatalogItem[] {
  return (lista ?? [])
    .map((i) => ({ codigo: i.codigo, nome: (i.nome ?? '').trim() }))
    .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'))
}

/** Locais de atendimento ativos do ProDoctor, ordenados por nome. */
export async function listLocais(creds: ProdoctorCredentials): Promise<CatalogItem[]> {
  const payload = await prodoctorRequest<{ locaisProDoctor?: RawItem[] } | null>(
    creds, 'POST', '/api/v1/LocaisProDoctor', { quantidade: 5000, somenteAtivos: true },
  )
  return normalizar(payload?.locaisProDoctor)
}

/** Usuários (médicos) ativos do ProDoctor, ordenados por nome. */
export async function listUsuarios(creds: ProdoctorCredentials): Promise<CatalogItem[]> {
  const payload = await prodoctorRequest<{ usuarios?: RawItem[] } | null>(
    creds, 'POST', '/api/v1/Usuarios', { quantidade: 5000, somenteAtivos: true },
  )
  return normalizar(payload?.usuarios)
}

/** Sexos do cadastro do ProDoctor (lista da clínica). */
export async function listSexos(creds: ProdoctorCredentials): Promise<CatalogItem[]> {
  const payload = await prodoctorRequest<{ sexos?: RawItem[] } | null>(creds, 'GET', '/api/v1/Dominios/Sexos')
  return normalizar(payload?.sexos)
}

/** Convênios ativos, opcionalmente filtrados por local e médico. */
export async function listConvenios(
  creds: ProdoctorCredentials,
  filtro: { localCodigo?: number; usuarioCodigo?: number },
): Promise<CatalogItem[]> {
  const body: Record<string, unknown> = { quantidade: 5000, somenteAtivos: true }
  if (filtro.localCodigo != null) body.localProDoctor = { codigo: filtro.localCodigo }
  if (filtro.usuarioCodigo != null) body.usuario = { codigo: filtro.usuarioCodigo }
  const payload = await prodoctorRequest<{ convenios?: RawItem[] } | null>(
    creds, 'POST', '/api/v1/Convenios', body,
  )
  return normalizar(payload?.convenios)
}
