import { describe, it, expect } from 'vitest'
import {
  clearedSelections,
  credentialsEditTransition,
  lastErrorText,
  type CardSelections,
} from '@/lib/prodoctor/card-state'

const ESCOLHIDAS: CardSelections = {
  localCodigo: 3,
  usuarioCodigo: 7,
  particular: 9,
  enabled: true,
  catalogLoaded: true,
  locais: [{ codigo: 3, nome: 'Matriz' }],
  usuarios: [{ codigo: 7, nome: 'Dra. Ana' }],
  convenios: [{ codigo: 9, nome: 'Particular' }, { codigo: 55, nome: 'Unimed' }],
  insurers: [{ insurerId: 'i1', insurerName: 'Unimed', convenioCodigo: 55, convenioNome: 'Unimed' }],
}

describe('credentialsEditTransition', () => {
  it('primeira letra da chave zera as escolhas e guarda uma cópia', () => {
    const r = credentialsEditTransition({ wasDirty: false, isDirty: true, current: ESCOLHIDAS, snapshot: null })
    expect(r.selections).toEqual(clearedSelections(ESCOLHIDAS))
    expect(r.selections.enabled).toBe(false)
    expect(r.selections.insurers[0].convenioCodigo).toBeNull()
    expect(r.snapshot).toEqual(ESCOLHIDAS)
  })

  it('digitar e apagar a chave devolve as escolhas (Salvar não desliga a integração)', () => {
    const typed = credentialsEditTransition({ wasDirty: false, isDirty: true, current: ESCOLHIDAS, snapshot: null })
    const erased = credentialsEditTransition({ wasDirty: true, isDirty: false, current: typed.selections, snapshot: typed.snapshot })
    expect(erased.selections).toEqual(ESCOLHIDAS)
    expect(erased.snapshot).toBeNull()
  })

  it('continuar digitando não mexe em nada', () => {
    const typed = credentialsEditTransition({ wasDirty: false, isDirty: true, current: ESCOLHIDAS, snapshot: null })
    const more = credentialsEditTransition({ wasDirty: true, isDirty: true, current: typed.selections, snapshot: typed.snapshot })
    expect(more.selections).toBe(typed.selections)
    expect(more.snapshot).toBe(typed.snapshot)
  })

  it('sem cópia guardada, apagar mantém o que está na tela', () => {
    const cleared = clearedSelections(ESCOLHIDAS)
    const r = credentialsEditTransition({ wasDirty: true, isDirty: false, current: cleared, snapshot: null })
    expect(r.selections).toBe(cleared)
  })
})

describe('lastErrorText', () => {
  it('texto técnico do ProDoctor vira mensagem amigável', () => {
    const t = lastErrorText('PostgREST relation prodoctor_connections column xyz')
    expect(t).not.toContain('PostgREST')
    expect(t).toContain('Testar conexão')
  })

  it('textos do próprio ProDoctor (client.ts) passam como estão', () => {
    expect(lastErrorText('Chave ou senha do ProDoctor recusadas (ou contrato inativo).'))
      .toBe('Chave ou senha do ProDoctor recusadas (ou contrato inativo).')
    expect(lastErrorText('ProDoctor fora do ar ou sem resposta.')).toBe('ProDoctor fora do ar ou sem resposta.')
  })

  it('orientação em português passa como está', () => {
    expect(lastErrorText('Não há horário livre nessa data.')).toBe('Não há horário livre nessa data.')
  })
})
