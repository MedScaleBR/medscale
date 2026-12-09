// Estado do painel do ProDoctor (components/configuracoes/ProdoctorCard.tsx). Módulo puro.
import { friendlyErrorMessage } from '@/lib/friendly-errors'

export interface CatalogItem {
  codigo: number
  nome: string
}

export interface InsurerMapItem {
  insurerId: string
  insurerName: string
  convenioCodigo: number | null
  convenioNome: string | null
}

/** O que a troca de chave/senha zera (e o que volta se os dois campos forem apagados). */
export interface CardSelections {
  localCodigo: number | null
  usuarioCodigo: number | null
  particular: number | null
  enabled: boolean
  catalogLoaded: boolean
  locais: CatalogItem[]
  usuarios: CatalogItem[]
  convenios: CatalogItem[]
  insurers: InsurerMapItem[]
}

/** Chave/senha novas podem ser de outro contrato: os códigos escolhidos antes deixam de valer. */
export function clearedSelections(current: CardSelections): CardSelections {
  return {
    localCodigo: null,
    usuarioCodigo: null,
    particular: null,
    enabled: false,
    catalogLoaded: false,
    locais: [],
    usuarios: [],
    convenios: [],
    insurers: current.insurers.map((i) => ({ ...i, convenioCodigo: null, convenioNome: null })),
  }
}

/**
 * Transição ao editar os campos de credencial. Começar a digitar zera as
 * escolhas e guarda uma cópia; apagar os dois campos devolve a cópia — senão
 * Salvar mandaria códigos vazios e desligaria a integração sem ninguém pedir.
 */
export function credentialsEditTransition(input: {
  wasDirty: boolean
  isDirty: boolean
  current: CardSelections
  snapshot: CardSelections | null
}): { selections: CardSelections; snapshot: CardSelections | null } {
  const { wasDirty, isDirty, current, snapshot } = input
  if (!wasDirty && isDirty) return { selections: clearedSelections(current), snapshot: current }
  if (wasDirty && !isDirty) return { selections: snapshot ?? current, snapshot: null }
  return { selections: current, snapshot }
}

// Textos de lib/prodoctor/client.ts (prodoctorErrorText): já são para a clínica ler.
const KNOWN_PRODOCTOR_TEXT =
  /^(?:Chave ou senha do ProDoctor recusadas|Limite de requisições do ProDoctor atingido|ProDoctor fora do ar ou sem resposta|Erro inesperado ao falar com o ProDoctor)/
const LAST_ERROR_FALLBACK = 'O ProDoctor recusou a última chamada. Use "Testar conexão" para conferir.'

/** Último erro da conexão em texto que pode ir para a tela (nunca detalhe técnico). */
export function lastErrorText(lastError: string): string {
  const text = lastError.trim()
  if (KNOWN_PRODOCTOR_TEXT.test(text)) return text
  return friendlyErrorMessage(text, LAST_ERROR_FALLBACK)
}
