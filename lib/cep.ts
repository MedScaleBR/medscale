// CEP: máscara e consulta ao ViaCEP (usado no cadastro e na página da unidade).
export function maskCep(raw: string): { digits: string; masked: string } {
  const digits = raw.replace(/\D/g, '').slice(0, 8)
  return { digits, masked: digits.length > 5 ? `${digits.slice(0, 5)}-${digits.slice(5)}` : digits }
}

export interface CepResult {
  address: string
  city: string
  state: string
}

export const CEP_ADDRESS_HINT = 'Inclua o número e o complemento (torre, sala).'

// O ViaCEP só traz rua e bairro: endereço já preenchido (com número, torre,
// sala) nunca é trocado. Campo que o CEP não traz fica como estava.
export function applyCep<T extends CepResult>(form: T, found: CepResult): T {
  return {
    ...form,
    address: form.address.trim() ? form.address : found.address,
    city: found.city || form.city,
    state: found.state || form.state,
  }
}

// null quando o CEP não existe ou a consulta falha.
export async function lookupCep(digits: string): Promise<CepResult | null> {
  try {
    const res = await fetch(`https://viacep.com.br/ws/${digits}/json/`)
    const data = await res.json()
    if (data.erro) return null
    return {
      address: [data.logradouro, data.bairro].filter(Boolean).join(', '),
      city: data.localidade ?? '',
      state: data.uf ?? '',
    }
  } catch {
    return null
  }
}
