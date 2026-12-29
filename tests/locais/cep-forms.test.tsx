import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// O projeto não tem DOM nos testes. Os dois formulários só usam useState, então
// um useState em memória basta para chamar o onChange real de cada campo e ler
// o que a tela mostraria.
const hooks = vi.hoisted(() => ({ values: [] as unknown[], index: 0 }))
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useState: (initial: unknown) => {
    const i = hooks.index++
    if (!(i in hooks.values)) hooks.values[i] = typeof initial === 'function' ? initial() : initial
    const set = (next: unknown) => {
      hooks.values[i] = typeof next === 'function' ? next(hooks.values[i]) : next
    }
    return [hooks.values[i], set]
  },
}))

import { UnitDetailForm, type UnitDetail } from '@/components/locais/UnitDetailForm'
import { WorkspacesClient } from '@/components/locais/WorkspacesClient'

const FULL_ADDRESS = 'Av. Tancredo Neves, 1632, Salvador Trade Center, Torre Norte, Sala 708'
const HINT = /inclua o número e o complemento/i

const EMPTY_UNIT: UnitDetail = {
  id: 'u1',
  name: 'Unidade',
  address: null,
  city: null,
  state: null,
  zip_code: null,
  directions_parking: null,
  contact_info: null,
  handoff_number: null,
  is_outsourced: false,
  external_clinic_phone: null,
}

type AnyElement = ReactElement<Record<string, unknown>>

function elements(node: ReactNode): AnyElement[] {
  if (Array.isArray(node)) return node.flatMap(elements)
  if (!isValidElement(node)) return []
  const el = node as AnyElement
  return [el, ...elements(el.props.children as ReactNode)]
}

function text(node: ReactNode): string {
  if (Array.isArray(node)) return node.map(text).join(' ')
  if (isValidElement(node)) return text((node as AnyElement).props.children as ReactNode)
  return typeof node === 'string' ? node : ''
}

const forms = [
  { name: 'página da unidade', view: () => UnitDetailForm({ workspace: EMPTY_UNIT, canManage: true }) },
  { name: 'nova unidade', view: () => WorkspacesClient({ initialWorkspaces: [], canManage: true }) },
]

const viaCep = (data: Record<string, unknown>) =>
  vi.stubGlobal('fetch', vi.fn(async () => ({ json: async () => data })))

const STREET = { logradouro: 'Avenida Tancredo Neves', bairro: 'Caminho das Árvores', localidade: 'Salvador', uf: 'BA' }
const SINGLE_CEP_CITY = { logradouro: '', bairro: '', localidade: 'Lençóis', uf: 'BA' }

describe.each(forms)('CEP em $name', ({ view }) => {
  const render = () => {
    hooks.index = 0
    return view()
  }
  const field = (id: string) => elements(render()).find((el) => el.props.id === id)!
  const value = (id: string) => field(id).props.value
  const type = (id: string, v: string) =>
    (field(id).props.onChange as (e: { target: { value: string } }) => unknown)({ target: { value: v } })

  beforeEach(() => {
    hooks.values = []
  })
  afterEach(() => vi.unstubAllGlobals())

  it('endereço preenchido: não muda, só completa cidade e UF', async () => {
    viaCep(STREET)
    type('address', FULL_ADDRESS)
    await type('zip_code', '41820020')

    expect(value('address')).toBe(FULL_ADDRESS)
    expect(value('city')).toBe('Salvador')
    expect(value('state')).toBe('BA')
    expect(value('zip_code')).toBe('41820-020')
    expect(text(render())).not.toMatch(HINT)
  })

  it('endereço vazio: preenche a rua e avisa para incluir número e complemento', async () => {
    viaCep(STREET)
    type('address', '  ')
    await type('zip_code', '41820020')

    expect(value('address')).toBe('Avenida Tancredo Neves, Caminho das Árvores')
    expect(value('city')).toBe('Salvador')
    expect(text(render())).toMatch(HINT)

    type('address', FULL_ADDRESS)
    expect(text(render())).not.toMatch(HINT)
  })

  it('CEP sem rua: não apaga o endereço e completa a cidade', async () => {
    viaCep(SINGLE_CEP_CITY)
    type('address', 'Praça Horácio de Matos, 10')
    await type('zip_code', '46960000')

    expect(value('address')).toBe('Praça Horácio de Matos, 10')
    expect(value('city')).toBe('Lençóis')
    expect(value('state')).toBe('BA')
  })

  it('CEP sem rua e endereço vazio: continua vazio e sem aviso', async () => {
    viaCep(SINGLE_CEP_CITY)
    await type('zip_code', '46960000')

    expect(value('address')).toBe('')
    expect(value('city')).toBe('Lençóis')
    expect(text(render())).not.toMatch(HINT)
  })

  it('CEP não encontrado: não mexe em nada', async () => {
    viaCep({ erro: true })
    type('address', FULL_ADDRESS)
    type('city', 'Salvador')
    await type('zip_code', '00000000')

    expect(value('address')).toBe(FULL_ADDRESS)
    expect(value('city')).toBe('Salvador')
  })

  it('endereço digitado enquanto a busca roda não é trocado', async () => {
    viaCep(STREET)
    const pending = type('zip_code', '41820020')
    type('address', FULL_ADDRESS)
    await pending

    expect(value('address')).toBe(FULL_ADDRESS)
  })
})
