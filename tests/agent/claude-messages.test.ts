import { describe, it, expect, vi } from 'vitest'

vi.mock('@anthropic-ai/sdk', () => ({ default: class { messages = { create: vi.fn() } } }))

import { buildClaudeMessages } from '@/lib/llm/agent-reply'
import { orderHistoryForReply } from '@/lib/llm/agent'
import type { AgentContext } from '@/lib/llm/agent-context'

const ctxWith = (history: AgentContext['history']) => ({ history }) as AgentContext

describe('buildClaudeMessages — conversa nunca termina no assistente', () => {
  it('remove o assistente do fim (o modelo recusaria como prefill)', () => {
    const turns = buildClaudeMessages(ctxWith([
      { role: 'user', content: 'Olá! Vim pelo seu site', sent_at: '2026-12-01T17:13:32Z' },
      { role: 'assistant', content: 'Olá, tudo bem? Você está falando com a equipe…', sent_at: '2026-12-01T17:13:33Z' },
    ]))
    expect(turns.map((t) => t.role)).toEqual(['user'])
  })

  it('remove vários assistentes seguidos do fim e mantém os do meio', () => {
    const turns = buildClaudeMessages(ctxWith([
      { role: 'user', content: 'Oi', sent_at: null },
      { role: 'assistant', content: 'Olá!', sent_at: null },
      { role: 'user', content: 'Bradesco', sent_at: null },
      { role: 'assistant', content: 'a', sent_at: null },
      { role: 'assistant', content: 'b', sent_at: null },
    ]))
    expect(turns.map((t) => t.role)).toEqual(['user', 'assistant', 'user'])
    expect(turns.at(-1)?.content).toContain('Bradesco')
  })
})

describe('orderHistoryForReply — mensagem atual do paciente por último', () => {
  it('echo da saudação gravado depois da 1ª mensagem do lead', () => {
    // Do banco: mais recente primeiro.
    const history = orderHistoryForReply([
      { role: 'assistant', content: 'Olá, tudo bem? (saudação do app)', sent_at: '2026-12-01T17:13:32.307Z', whatsapp_id: 'wamid.echo' },
      { role: 'user', content: 'Olá! Vim pelo seu site', sent_at: '2026-12-01T17:13:32.268Z', whatsapp_id: 'wamid.lead' },
    ], 'wamid.lead')
    // A saudação fica antes e, sendo a primeira, sai do início.
    expect(history).toEqual([{ role: 'user', content: 'Olá! Vim pelo seu site', sent_at: '2026-12-01T17:13:32.268Z' }])
  })

  it('mensagens seguidas: a resposta à anterior gravada depois da atual', () => {
    const history = orderHistoryForReply([
      { role: 'assistant', content: 'Por nada! (resposta ao "Ok")', sent_at: '2026-12-01T10:00:05Z', whatsapp_id: null },
      { role: 'user', content: 'Obgda', sent_at: '2026-12-01T10:00:03Z', whatsapp_id: 'wamid.2' },
      { role: 'user', content: 'Ok', sent_at: '2026-12-01T10:00:01Z', whatsapp_id: 'wamid.1' },
      { role: 'assistant', content: 'Consulta marcada!', sent_at: '2026-12-01T09:59:00Z', whatsapp_id: null },
      { role: 'user', content: 'Pode marcar', sent_at: '2026-12-01T09:58:00Z', whatsapp_id: 'wamid.0' },
    ], 'wamid.2')
    expect(history.map((m) => m.content)).toEqual(['Pode marcar', 'Consulta marcada!', 'Ok', 'Por nada! (resposta ao "Ok")', 'Obgda'])
  })

  it('sem a mensagem atual no histórico, só ordena e corta o assistente do início', () => {
    const history = orderHistoryForReply([
      { role: 'user', content: 'b', sent_at: null, whatsapp_id: 'x' },
      { role: 'assistant', content: 'a', sent_at: null, whatsapp_id: null },
    ], 'outra')
    expect(history.map((m) => m.content)).toEqual(['b'])
  })
})
