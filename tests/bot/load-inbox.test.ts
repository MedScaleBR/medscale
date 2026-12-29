import { describe, expect, it } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/types/database'
import { loadInboxConversations } from '@/lib/bot/load-inbox'

type Result = { data: unknown[] | null; error: { message: string } | null }
type Call = { table: string; select: string; filters: unknown[][] }

// Cliente falso: registra cada consulta e responde pelo que foi pedido.
function fakeClient(respond: (call: Call) => Result) {
  const calls: Call[] = []
  const from = (table: string) => {
    const call: Call = { table, select: '', filters: [] }
    calls.push(call)
    const builder: Record<string, unknown> = {
      select: (cols: string) => {
        call.select = cols
        return builder
      },
      then: (resolve: (r: Result) => unknown, reject: (e: unknown) => unknown) =>
        Promise.resolve(respond(call)).then(resolve, reject),
    }
    for (const m of ['eq', 'neq', 'in', 'is', 'not', 'order', 'limit']) {
      builder[m] = (...args: unknown[]) => {
        call.filters.push([m, ...args])
        return builder
      }
    }
    return builder
  }
  return { client: { from } as unknown as SupabaseClient<Database>, calls }
}

const row = {
  id: 'c1', workspace_id: null, patient_phone: '5571', patient_id: null, status: 'open', bot_paused: false,
  archived_at: null, started_at: '2026-12-29T10:00:00Z', workspaces: null, patients: null,
  messages: [{ id: 'm1', role: 'user', content: 'oi', sent_at: '2026-12-29T10:00:00Z' }],
}

describe('loadInboxConversations', () => {
  it('limita as conversas antes de buscar as mensagens', async () => {
    const { client, calls } = fakeClient((c) => ({ data: c.table === 'conversations' ? [row] : [], error: null }))
    const result = await loadInboxConversations(client, 'acc')

    expect(result).toMatchObject([{ id: 'c1', last_message: 'oi', unread: true }])
    expect(calls[0].select).toBe('id')
    expect(calls[0].filters).toContainEqual(['limit', 100])
    const withMessages = calls.find((c) => c.select.includes('messages('))
    expect(withMessages?.filters).toContainEqual(['in', 'id', ['c1']])
  })

  it('conta sem conversas devolve lista vazia', async () => {
    const { client } = fakeClient(() => ({ data: [], error: null }))
    expect(await loadInboxConversations(client, 'acc')).toEqual([])
  })

  it.each(['id', 'messages('])('erro do banco não vira lista vazia (%s)', async (part) => {
    const { client } = fakeClient((c) =>
      c.select === part || (part !== 'id' && c.select.includes(part))
        ? { data: null, error: { message: 'statement timeout' } }
        : { data: [row], error: null }
    )
    await expect(loadInboxConversations(client, 'acc')).rejects.toThrow('statement timeout')
  })
})
