// Destino pós-autenticação vindo da query string (?next=...). Só aceita
// caminho relativo ao próprio app: começa com "/" e não com "//" (URL
// protocol-relative, que o navegador trata como outro domínio). Barra
// invertida também é recusada porque navegadores normalizam "/\evil.com"
// para "//evil.com". Qualquer outra coisa cai no fallback — evita open
// redirect a partir de um link de e-mail adulterado.
export function safeNextPath(next: string | null | undefined, fallback = '/dashboard'): string {
  if (!next) return fallback
  if (!next.startsWith('/') || next.startsWith('//') || next.includes('\\')) return fallback
  return next
}
