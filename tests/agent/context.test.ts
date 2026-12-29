import { describe, it, expect, beforeEach, vi } from 'vitest'

vi.mock('@/lib/supabase/server', async () => {
  const h = await import('../helpers/agent-harness')
  return { createAdminClient: () => h.state.supabase.client, createClient: async () => h.state.supabase.client }
})
vi.mock('@/lib/bot/config', async () => {
  const h = await import('../helpers/agent-harness')
  return { getBotConfig: async () => h.state.botConfig, getAccountUnits: async () => h.state.units, invalidateBotConfigCache: () => {} }
})
vi.mock('@/lib/whatsapp/send', async () => {
  const h = await import('../helpers/agent-harness')
  return { sendWhatsAppMessage: h.sendWhatsAppMessage }
})
vi.mock('@/lib/crypto', () => ({ decryptToken: (t: string) => `decrypted:${t}`, encryptToken: (t: string) => t }))
vi.mock('@/lib/google/availability', async () => {
  const h = await import('../helpers/agent-harness')
  return { getFreeSlotsForBot: h.getFreeSlotsForBot, getBotAvailability: h.getBotAvailability, findFreeSlot: h.findFreeSlot }
})
vi.mock('@/lib/google/auth', async () => {
  const h = await import('../helpers/agent-harness')
  return { isGoogleConnected: async () => ({ connected: h.state.googleConnected, email: h.state.googleEmail }) }
})
vi.mock('@/lib/google/calendar', async () => {
  const h = await import('../helpers/agent-harness')
  return { createEvent: h.createEvent, cancelEvent: h.cancelEvent }
})
vi.mock('@anthropic-ai/sdk', async () => {
  const h = await import('../helpers/agent-harness')
  return { default: class { messages = { create: h.claudeCreate } } }
})
const broadcastToWorkspace = vi.hoisted(() => vi.fn())
vi.mock('@/lib/realtime/broadcast', () => ({ broadcastToWorkspace }))

import { processIncomingMessage, handleUnsupportedMessage, recordBusinessEcho } from '@/lib/llm/agent'
import { filterValue } from '../helpers/supabase-mock'
import { secretaryPauseUntil } from '@/lib/bot/pause'
import {
  resetAgentHarness,
  mergeSupabaseConfig,
  state,
  claudeCreate,
  sendWhatsAppMessage,
  PARAMS,
  PATIENT,
  UNIT,
  UNIT_ID,
  DEFAULT_BOT_CONFIG,
  lastSentMessage,
} from '../helpers/agent-harness'

/** System prompt enviado ao Claude na chamada mais recente. */
function systemPrompt(): string {
  return systemBlocks().map((b) => b.text).join('')
}

type SystemBlock = { type: string; text: string; cache_control?: { type: string; ttl?: string } }

/** Blocos do system prompt na chamada mais recente: fixo (com cache) e variável. */
function systemBlocks(): SystemBlock[] {
  const calls = claudeCreate.mock.calls as unknown as Array<[{ system: SystemBlock[] }]>
  return calls.at(-1)?.[0]?.system ?? []
}

/** Mensagens da conversa enviadas ao Claude na chamada mais recente. */
function claudeMessages(): Array<{ role: string; content: string }> {
  const calls = claudeCreate.mock.calls as unknown as Array<[{ messages: Array<{ role: string; content: string }> }]>
  return calls.at(-1)?.[0]?.messages ?? []
}

describe('processIncomingMessage — montagem de contexto', () => {
  beforeEach(() => {
    resetAgentHarness()
  })

  it('echo da saudação gravado depois da mensagem do paciente não fica por último (400 de prefill)', async () => {
    mergeSupabaseConfig({ messages: { select: { data: [
      { role: 'assistant', content: 'Olá, tudo bem? Você está falando com a equipe…', sent_at: '2026-12-01T17:13:32.307Z', whatsapp_id: 'wamid.echo' },
      { role: 'user', content: PARAMS.message, sent_at: '2026-12-01T17:13:32.268Z', whatsapp_id: PARAMS.whatsappMessageId },
    ] } } })
    await processIncomingMessage(PARAMS)
    const sent = claudeMessages()
    expect(sent.at(-1)?.role).toBe('user')
    expect(sent.at(-1)?.content).toContain(PARAMS.message)
  })

  it('separa o amanhã de uma mensagem de setembro da data atual de outubro', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-02T18:43:00Z'))
    try {
      const supabase = mergeSupabaseConfig({ messages: { select: { data: [
        { role: 'user', content: 'minha consulta eh q dia?', sent_at: '2026-10-02T18:43:00Z' },
        { role: 'assistant', content: 'Sua consulta é amanhã às 11:00.', sent_at: '2026-09-28T18:42:00Z' },
        { role: 'user', content: 'Pode agendar', sent_at: '2026-09-28T18:41:00Z' },
      ] } } })
      state.claudeResponses = ['Não encontrei consulta futura agendada.']
      await processIncomingMessage({ ...PARAMS, message: 'minha consulta eh q dia?' })
      expect(claudeMessages()[1].content).toContain('28/09/2026, 15:42')
      expect(claudeMessages()[2].content).toContain('02/10/2026, 15:43')
      expect(systemPrompt()).toContain('Data atual: 2026-10-02')
      expect(systemPrompt()).toContain('A agenda atual prevalece sobre o histórico')
      expect(systemPrompt()).toContain('Nenhuma consulta futura agendada')
      expect(supabase.callsTo('messages', 'select').some((call) => call.filters.some((filter) => filter[0] === 'select' && filter[1] === 'role, content, sent_at, whatsapp_id'))).toBe(true)
      expect(supabase.callsTo('appointments', 'select')[0].filters).toContainEqual(['gte', 'scheduled_at', '2026-10-02T18:43:00.000Z'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('não informa agenda vazia quando a consulta ao banco falha', async () => {
    mergeSupabaseConfig({ appointments: { select: { data: null, error: { message: 'Unavailable' } } } })
    state.claudeResponses = ['Não consegui verificar a agenda agora.']
    await processIncomingMessage(PARAMS)
    expect(systemPrompt()).not.toContain('Nenhuma consulta futura agendada')
    expect(systemPrompt()).toContain('Não foi possível consultar a agenda atual')
  })

  it('informa ano e status reais da consulta futura sem tratar agendada como confirmada', async () => {
    mergeSupabaseConfig({ appointments: { select: { data: [
      { id: 'a1', scheduled_at: '2099-10-03T14:00:00Z', workspace_id: UNIT_ID, status: 'agendado' },
    ] } } })
    await processIncomingMessage(PARAMS)
    expect(systemPrompt()).toContain('3 de outubro de 2099 às 11:00 — status: agendada')
  })

  it('grava o nascimento validado quando NASCIMENTO_PACIENTE aparece na resposta', async () => {
    const supabase = mergeSupabaseConfig({})
    state.claudeResponses = ['Anotado!\nNASCIMENTO_PACIENTE: 03/05/1980']

    await processIncomingMessage(PARAMS)

    const update = supabase.callsTo('patients', 'update')[0]
    expect(update?.payload).toEqual({ birth_date: '1980-05-03' })
    expect(update?.filters).toContainEqual(['eq', 'id', PATIENT.id])
    expect(lastSentMessage()).toBe('Anotado!')
  })

  it('descarta nascimento inválido sem gravar e sem vazar a data no log', async () => {
    const supabase = mergeSupabaseConfig({})
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    state.claudeResponses = ['Anotado!\nNASCIMENTO_PACIENTE: 31/02/1980']

    await processIncomingMessage(PARAMS)

    expect(supabase.callsTo('patients', 'update')).toHaveLength(0)
    expect(warn).toHaveBeenCalled()
    expect(JSON.stringify(warn.mock.calls)).not.toContain('1980')
    warn.mockRestore()
  })

  it('consulta também as solicitações pendentes da clínica parceira', async () => {
    const supabase = mergeSupabaseConfig({})
    await processIncomingMessage(PARAMS)
    expect(filterValue(supabase.callsTo('appointments', 'select')[0], 'in', 'status')).toEqual([
      'agendado',
      'confirmado',
      'pendente_confirmacao_externa',
    ])
  })

  it('rotula a solicitação pendente com a unidade, mesmo numa conta de uma unidade só', async () => {
    mergeSupabaseConfig({ appointments: { select: { data: [
      { id: 'a-pend', scheduled_at: '2099-10-03T14:00:00Z', workspace_id: UNIT_ID, status: 'pendente_confirmacao_externa' },
    ] } } })
    await processIncomingMessage(PARAMS)
    expect(systemPrompt()).toContain(`às 11:00 — ${UNIT.name} — AGUARDANDO CONFIRMAÇÃO DA CLÍNICA (id: a-pend)`)
  })

  it('deve informar à Clara os convênios ativos cadastrados em Convênios', async () => {
    const supabase = mergeSupabaseConfig({ health_insurers: { select: { data: [{ name: 'Unimed' }] } } })

    await processIncomingMessage(PARAMS)

    expect(systemPrompt()).toContain('Convênios aceitos: Unimed')
    const [call] = supabase.callsTo('health_insurers', 'select')
    expect(call.filters).toEqual(
      expect.arrayContaining([
        ['eq', 'account_id', PARAMS.accountId],
        ['eq', 'is_active', true],
      ]),
    )
  })

  it('guarda o nome do perfil do WhatsApp em whatsapp_name, sem mexer no nome do paciente', async () => {
    const supabase = mergeSupabaseConfig({})

    await processIncomingMessage({ ...PARAMS, profileName: 'Mari 🌸' })

    const updates = supabase.callsTo('patients', 'update')
    expect(updates[0]?.payload).toEqual({ whatsapp_name: 'Mari 🌸' })
    expect(updates[0]?.filters).toContainEqual(['eq', 'id', PATIENT.id])
    expect(updates.some((u) => 'full_name' in (u.payload as object))).toBe(false)
  })

  it('sem o nome do WhatsApp, não grava nada no paciente', async () => {
    const supabase = mergeSupabaseConfig({})
    await processIncomingMessage(PARAMS)
    expect(supabase.callsTo('patients', 'update')).toHaveLength(0)
  })

  it('falha ao gravar o nome do WhatsApp (migration pendente) não impede a Clara de responder', async () => {
    mergeSupabaseConfig({ patients: { update: { data: null, error: { message: 'column "whatsapp_name" does not exist' } } } })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    await processIncomingMessage({ ...PARAMS, profileName: 'Mari' })

    expect(claudeCreate).toHaveBeenCalled()
    warn.mockRestore()
  })

  it('não deve chamar o Claude quando a conversa está com bot_paused', async () => {
    const supabase = mergeSupabaseConfig({
      conversations: { select: { data: { id: 'c1', status: 'open', bot_paused: true, archived_at: null } } },
    })

    await processIncomingMessage(PARAMS)

    expect(claudeCreate).not.toHaveBeenCalled()
    expect(sendWhatsAppMessage).not.toHaveBeenCalled()
    // A mensagem do paciente ainda é registrada — a equipe precisa vê-la.
    const inserted = supabase.callsTo('messages', 'insert')
    expect(inserted).toHaveLength(1)
    expect(inserted[0].payload).toMatchObject({ role: 'user', content: PARAMS.message })
  })

  it('não chama o Claude enquanto vale a pausa da secretária', async () => {
    mergeSupabaseConfig({
      conversations: { select: { data: { id: 'c1', status: 'open', bot_paused: false, bot_paused_until: '2999-01-01T00:00:00Z', archived_at: null } } },
    })

    await processIncomingMessage(PARAMS)

    expect(claudeCreate).not.toHaveBeenCalled()
    expect(sendWhatsAppMessage).not.toHaveBeenCalled()
  })

  // Echo anterior do celular (a secretária já estava atendendo) — consulta
  // identificada pelo filtro whatsapp_id não nulo.
  const messagesWithPreviousEcho = (previousEcho: boolean) => ({
    insert: { data: null },
    select: (call: Parameters<typeof filterValue>[0]) =>
      call.filters.some((f) => f[0] === 'not' && f[1] === 'whatsapp_id')
        ? { data: previousEcho ? { id: 'echo-anterior' } : null }
        : { data: [{ role: 'user', content: PARAMS.message }] },
  })

  it('desfaz a pausa criada pela saudação automática que chegou antes da mensagem (áudio transcrevendo)', async () => {
    const sentAt = new Date(Date.now() - 8000)
    // Saudação gravada 1s depois de o paciente enviar → pausa até +4h dali.
    const pausedUntil = secretaryPauseUntil(new Date(sentAt.getTime() + 1000))
    const supabase = mergeSupabaseConfig({
      conversations: { select: { data: { id: 'c1', status: 'open', bot_paused: false, bot_paused_until: pausedUntil, archived_at: null } } },
      messages: messagesWithPreviousEcho(false),
    })

    await processIncomingMessage({ ...PARAMS, sentAt })

    expect(supabase.callsTo('conversations', 'update').some((c) => (c.payload as { bot_paused_until?: unknown }).bot_paused_until === null)).toBe(true)
    expect(claudeCreate).toHaveBeenCalled()
  })

  it('desfaz a pausa até reativar quando ela veio da saudação automática de um paciente novo (áudio transcrevendo)', async () => {
    // Sem mensagem do paciente gravada ainda, a saudação parecia a secretária
    // iniciando a conversa e pausou até reativar no painel.
    const sentAt = new Date(Date.now() - 8000)
    const pausedUntil = secretaryPauseUntil(new Date(sentAt.getTime() + 1000))
    const supabase = mergeSupabaseConfig({
      conversations: { select: { data: { id: 'c1', status: 'open', bot_paused: true, bot_paused_until: pausedUntil, archived_at: null } } },
      messages: messagesWithPreviousEcho(false),
    })

    await processIncomingMessage({ ...PARAMS, sentAt })

    expect(supabase.callsTo('conversations', 'update').some((c) => {
      const p = c.payload as { bot_paused?: unknown; bot_paused_until?: unknown }
      return p.bot_paused === false && p.bot_paused_until === null
    })).toBe(true)
    expect(claudeCreate).toHaveBeenCalled()
  })

  it('não desfaz o handoff mesmo com a pausa no formato da saudação', async () => {
    const sentAt = new Date(Date.now() - 8000)
    const pausedUntil = secretaryPauseUntil(new Date(sentAt.getTime() + 1000))
    mergeSupabaseConfig({
      conversations: { select: { data: { id: 'c1', status: 'handoff', bot_paused: true, bot_paused_until: pausedUntil, archived_at: null } } },
      messages: messagesWithPreviousEcho(false),
    })

    await processIncomingMessage({ ...PARAMS, sentAt })

    expect(claudeCreate).not.toHaveBeenCalled()
  })

  it('mantém a pausa quando a secretária já atendia e respondeu segundos depois de uma foto (caso real 23/11)', async () => {
    // Paciente manda a carteirinha às 08:33:07; a confirmação da secretária
    // chega às 08:33:11, antes de a foto terminar de ser salva. Ela já tinha
    // respondido às 08:30 — não é saudação automática.
    const sentAt = new Date(Date.now() - 6000)
    const pausedUntil = secretaryPauseUntil(new Date(sentAt.getTime() + 4000))
    const supabase = mergeSupabaseConfig({
      conversations: { select: { data: { id: 'c1', status: 'open', bot_paused: false, bot_paused_until: pausedUntil, archived_at: null } } },
      messages: messagesWithPreviousEcho(true),
    })

    await processIncomingMessage({ ...PARAMS, sentAt })

    expect(supabase.callsTo('conversations', 'update').some((c) => (c.payload as { bot_paused_until?: unknown }).bot_paused_until === null)).toBe(false)
    expect(claudeCreate).not.toHaveBeenCalled()
    expect(sendWhatsAppMessage).not.toHaveBeenCalled()
  })

  it('mantém a pausa quando a secretária respondeu antes do paciente escrever', async () => {
    const sentAt = new Date()
    const pausedUntil = secretaryPauseUntil(new Date(sentAt.getTime() - 60_000))
    mergeSupabaseConfig({
      conversations: { select: { data: { id: 'c1', status: 'open', bot_paused: false, bot_paused_until: pausedUntil, archived_at: null } } },
    })

    await processIncomingMessage({ ...PARAMS, sentAt })

    expect(claudeCreate).not.toHaveBeenCalled()
  })

  it('desfaz na segunda mensagem a pausa da saudação que chegou enquanto a primeira era gravada (caso real 01/12)', async () => {
    // "Olá! Vim pelo seu site…" e a saudação automática no mesmo instante: o
    // echo não viu a mensagem do paciente e pausou até reativar. A Clara
    // respondeu a primeira; o "Bradesco", 80s depois, ficava sem resposta.
    const echoAt = new Date(Date.now() - 80_000)
    const pausedUntil = secretaryPauseUntil(echoAt)
    const supabase = mergeSupabaseConfig({
      conversations: { select: { data: { id: 'c1', status: 'open', bot_paused: true, bot_paused_until: pausedUntil, archived_at: null } } },
      messages: {
        insert: { data: null },
        select: (call: Parameters<typeof filterValue>[0]) => {
          if (call.filters.some((f) => f[0] === 'not' && f[1] === 'whatsapp_id')) return { data: null }
          if (call.filters.some((f) => f[0] === 'gte' && f[1] === 'sent_at')) return { data: { id: 'primeira-mensagem' } }
          return { data: [{ role: 'user', content: 'Bradesco' }] }
        },
      },
    })

    await processIncomingMessage({ ...PARAMS, message: 'Bradesco', sentAt: new Date() })

    expect(supabase.callsTo('conversations', 'update').some((c) => {
      const p = c.payload as { bot_paused?: unknown; bot_paused_until?: unknown }
      return p.bot_paused === false && p.bot_paused_until === null
    })).toBe(true)
    expect(claudeCreate).toHaveBeenCalled()
  })

  it('usa a conversa que ganhou a corrida quando o echo da saudação a criou ao mesmo tempo', async () => {
    let conversationSelects = 0
    const supabase = mergeSupabaseConfig({
      conversations: {
        // 1ª leitura: ainda não existe. Depois do 23505: a criada pelo echo.
        select: () => (conversationSelects++ === 0
          ? { data: null }
          : { data: { id: 'c-echo', status: 'open', bot_paused: false, bot_paused_until: null, archived_at: null, workspace_id: null } }),
        insert: { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "conversations_account_phone_key"' } },
        update: { data: null },
      },
    })

    await processIncomingMessage(PARAMS)

    expect(supabase.callsTo('messages', 'insert')[0].payload).toMatchObject({ conversation_id: 'c-echo', role: 'user' })
    expect(claudeCreate).toHaveBeenCalled()
  })

  it('volta a responder quando a pausa da secretária venceu', async () => {
    mergeSupabaseConfig({
      conversations: { select: { data: { id: 'c1', status: 'open', bot_paused: false, bot_paused_until: '2000-01-01T00:00:00Z', archived_at: null } } },
    })

    await processIncomingMessage(PARAMS)

    expect(claudeCreate).toHaveBeenCalled()
  })

  it('deve emitir broadcast in-app quando o paciente escreve numa conversa pausada', async () => {
    mergeSupabaseConfig({
      conversations: {
        select: { data: { id: 'c1', status: 'handoff', bot_paused: true, archived_at: null, workspace_id: 'w-42' } },
      },
    })

    await processIncomingMessage(PARAMS)

    expect(broadcastToWorkspace).toHaveBeenCalledWith('w-42', 'handoff_message', {
      conversationId: 'c1',
      patientName: 'Paciente',
    })
  })

  it('não deve emitir broadcast quando a conversa pausada ainda não tem workspace resolvida', async () => {
    // Conta multi-unidade: a conversa nasce sem workspace até a Clara confirmar.
    state.units = [{ ...UNIT }, { ...UNIT, id: 'unit-2', name: 'Unidade 2' }]
    mergeSupabaseConfig({
      conversations: {
        select: { data: { id: 'c1', status: 'open', bot_paused: true, archived_at: null, workspace_id: null } },
      },
    })

    await processIncomingMessage(PARAMS)

    expect(broadcastToWorkspace).not.toHaveBeenCalled()
  })

  it('não deve chamar o Claude quando o bot_config está inativo', async () => {
    mergeSupabaseConfig({})
    state.botConfig = { ...DEFAULT_BOT_CONFIG, isActive: false }

    await processIncomingMessage(PARAMS)

    expect(claudeCreate).not.toHaveBeenCalled()
    expect(sendWhatsAppMessage).not.toHaveBeenCalled()
  })

  it('não deve chamar o Claude quando não existe bot_config para a workspace', async () => {
    mergeSupabaseConfig({})
    state.botConfig = null

    await processIncomingMessage(PARAMS)

    expect(claudeCreate).not.toHaveBeenCalled()
  })

  it('deve criar o paciente com full_name "Paciente" quando é o primeiro contato', async () => {
    const supabase = mergeSupabaseConfig({
      patients: {
        select: { data: null }, // não existe ainda
        insert: { data: { id: 'p-novo', full_name: 'Paciente' } },
      },
    })
    state.claudeResponses = ['Olá! Sou a Clara.']

    await processIncomingMessage(PARAMS)

    const insert = supabase.callsTo('patients', 'insert')[0]
    expect(insert?.payload).toEqual({
      account_id: PARAMS.accountId,
      phone: PARAMS.patientPhone,
      full_name: 'Paciente',
    })
  })

  it('deve reaproveitar o paciente vencedor quando dois inserts concorrem no mesmo telefone', async () => {
    // 23505 = unique_violation: outra mensagem criou o paciente no meio do caminho.
    const supabase = mergeSupabaseConfig({
      patients: {
        select: [{ data: null }, { data: { id: 'p-existente', full_name: 'Paciente' } }],
        insert: { data: null, error: { code: '23505', message: 'duplicate key' } },
      },
    })
    state.claudeResponses = ['Olá!']

    await processIncomingMessage(PARAMS)

    expect(supabase.callsTo('patients', 'select')).toHaveLength(2)
    expect(claudeCreate).toHaveBeenCalled()
  })

  it('deve reabrir a conversa para "open" quando ela estava resolved e chega mensagem nova', async () => {
    const supabase = mergeSupabaseConfig({
      conversations: { select: { data: { id: 'c1', status: 'resolved', bot_paused: false, archived_at: null } } },
    })
    state.claudeResponses = ['Oi de novo!']

    await processIncomingMessage(PARAMS)

    const update = supabase.callsTo('conversations', 'update')[0]
    expect(update?.payload).toMatchObject({ status: 'open', resolved_at: null })
  })

  it('deve manter a conversa pausada e não reabrir quando está resolved com bot_paused', async () => {
    const supabase = mergeSupabaseConfig({
      conversations: { select: { data: { id: 'c1', status: 'resolved', bot_paused: true, archived_at: null } } },
    })

    await processIncomingMessage(PARAMS)

    const reopened = supabase
      .callsTo('conversations', 'update')
      .filter((c) => (c.payload as { status?: string }).status === 'open')
    expect(reopened).toHaveLength(0)
    expect(claudeCreate).not.toHaveBeenCalled()
  })

  it('deve desarquivar a conversa quando chega mensagem nova de um número arquivado', async () => {
    const supabase = mergeSupabaseConfig({
      conversations: {
        select: { data: { id: 'c1', status: 'open', bot_paused: false, archived_at: '2025-01-01T00:00:00Z' } },
      },
    })
    state.claudeResponses = ['Oi!']

    await processIncomingMessage(PARAMS)

    const update = supabase.callsTo('conversations', 'update')[0]
    expect(update?.payload).toMatchObject({ archived_at: null })
  })

  it('cria a conversa já ligada à unidade quando a account tem uma unidade só', async () => {
    const supabase = mergeSupabaseConfig({
      conversations: {
        select: { data: null },
        insert: { data: { id: 'c-nova', status: 'open', bot_paused: false, archived_at: null } },
      },
    })
    state.claudeResponses = ['Olá!']

    await processIncomingMessage(PARAMS)

    const insert = supabase.callsTo('conversations', 'insert')[0]
    // Unidade única = não há o que "perguntar": a conversa já nasce nela e
    // aparece no /conversa daquela clínica desde a primeira mensagem.
    expect(insert?.payload).toMatchObject({
      account_id: PARAMS.accountId,
      patient_phone: PARAMS.patientPhone,
      workspace_id: UNIT_ID,
    })
  })

  it('backfilla a unidade numa conversa antiga sem workspace quando a account tem uma unidade só', async () => {
    const supabase = mergeSupabaseConfig({
      conversations: {
        select: { data: { id: 'c1', status: 'open', bot_paused: false, archived_at: null, workspace_id: null } },
      },
    })
    state.claudeResponses = ['Oi!']

    await processIncomingMessage(PARAMS)

    const update = supabase
      .callsTo('conversations', 'update')
      .find((c) => (c.payload as { workspace_id?: string }).workspace_id !== undefined)
    expect(update?.payload).toMatchObject({ workspace_id: UNIT_ID })
  })

  it('deve incluir a instrução de boas-vindas no prompt quando é a primeira mensagem', async () => {
    mergeSupabaseConfig({
      messages: { insert: { data: null }, select: { data: [{ role: 'user', content: PARAMS.message }] } },
    })
    state.claudeResponses = ['Olá! Sou a Clara.']

    await processIncomingMessage(PARAMS)

    expect(systemPrompt()).toContain('Primeira mensagem desta conversa')
    expect(systemPrompt()).toContain(DEFAULT_BOT_CONFIG.welcomeMessage)
  })

  it('não deve incluir a instrução de boas-vindas quando a conversa já tem histórico', async () => {
    mergeSupabaseConfig({
      messages: {
        insert: { data: null },
        // Ordem descendente, como vem do banco.
        select: {
          data: [
            { role: 'user', content: 'Quero segunda de manhã' },
            { role: 'assistant', content: 'Tenho 08:00 e 09:00' },
            { role: 'user', content: 'Oi, quero marcar' },
          ],
        },
      },
    })
    state.claudeResponses = ['Perfeito!']

    await processIncomingMessage(PARAMS)

    expect(systemPrompt()).not.toContain('Primeira mensagem desta conversa')
  })

  // A parte fixa vai em cache de 1 h; a variável vem depois, sem cache. Se a
  // ordem inverter ou o marcador sumir, a Clara volta a pagar o prompt cheio.
  it('manda a parte fixa do prompt em cache de 1 h e a variável depois, sem cache', async () => {
    state.claudeResponses = ['Olá! Sou a Clara.']

    await processIncomingMessage(PARAMS)

    const [stable, dynamic] = systemBlocks()
    expect(systemBlocks()).toHaveLength(2)
    expect(stable.cache_control).toEqual({ type: 'ephemeral', ttl: '1h' })
    expect(stable.text).toContain('## Fluxo de agendamento')
    expect(dynamic.cache_control).toBeUndefined()
    expect(dynamic.text).toContain('Data atual:')
    expect(dynamic.text).toContain('Primeira mensagem desta conversa')
  })

  it('deve enviar o histórico ao Claude em ordem cronológica começando por uma mensagem do paciente', async () => {
    mergeSupabaseConfig({
      messages: {
        insert: { data: null },
        select: {
          data: [
            { role: 'user', content: 'Quero segunda de manhã' },
            { role: 'assistant', content: 'Tenho 08:00 e 09:00' },
            { role: 'user', content: 'Oi, quero marcar' },
          ],
        },
      },
    })
    state.claudeResponses = ['Perfeito!']

    await processIncomingMessage(PARAMS)

    // O que este teste guarda é a ORDEM cronológica e o começo em "user". A
    // fala do paciente agora vai delimitada em <mensagem_paciente> (hardening
    // contra injection, decisão 1 da spec); a do bot não, porque não é
    // conteúdo não confiável — por isso o assistant segue em igualdade estrita.
    expect(claudeMessages().map((m) => m.role)).toEqual(['user', 'assistant', 'user'])
    expect(claudeMessages()[0].content).toContain('Oi, quero marcar')
    expect(claudeMessages()[1].content).toContain('Tenho 08:00 e 09:00')
    expect(claudeMessages()[2].content).toContain('Quero segunda de manhã')
  })

  it('deve descartar um "assistant" órfão no começo da janela de histórico', async () => {
    // A API da Anthropic exige que a lista comece com role "user".
    mergeSupabaseConfig({
      messages: {
        insert: { data: null },
        select: {
          data: [
            { role: 'user', content: 'Pode ser 09:00' },
            { role: 'assistant', content: 'Tenho 08:00 e 09:00' },
          ],
        },
      },
    })
    state.claudeResponses = ['Fechado!']

    await processIncomingMessage(PARAMS)

    expect(claudeMessages()[0]).toMatchObject({ role: 'user' })
  })

  it('deve incluir no prompt os horários livres calculados para os próximos dias', async () => {
    mergeSupabaseConfig({})
    state.freeSlots = { '*': ['08:00', '08:30'] }
    state.claudeResponses = ['Tenho 08:00 e 08:30.']

    await processIncomingMessage(PARAMS)

    expect(systemPrompt()).toContain('08:00')
    expect(systemPrompt()).toContain('Horários disponíveis para agendamento')
  })

  it('a oferta adjacente da disponibilidade chega ao prompt, com o limite carregado', async () => {
    mergeSupabaseConfig({})
    const { addDays } = await import('date-fns')
    const { TZDate } = await import('@date-fns/tz')
    const { format } = await import('date-fns')
    const firstDay = format(new TZDate(addDays(new Date(), 1), 'America/Sao_Paulo'), 'yyyy-MM-dd')
    state.freeSlots = { '*': ['08:00', '08:30', '09:00', '09:30', '10:00'] }
    state.adjacentSlots = { [firstDay]: ['09:30'] }
    state.claudeResponses = ['Tenho 08:00.']

    await processIncomingMessage(PARAMS)

    expect(systemPrompt()).toContain('1ª oferta: 08:00 | 2ª oferta: 09:30')
    expect(systemPrompt()).toContain('Horários carregados até')
  })

  it('deve seguir sem horários quando o cálculo de disponibilidade falha', async () => {
    mergeSupabaseConfig({})
    state.freeSlots = {}
    // getFreeSlotsForBot rejeitando não pode derrubar a conversa inteira.
    const { getFreeSlotsForBot } = await import('../helpers/agent-harness')
    const original = getFreeSlotsForBot.getMockImplementation()
    getFreeSlotsForBot.mockRejectedValue(new Error('Google fora do ar'))
    state.claudeResponses = ['Vou verificar e te aviso.']

    try {
      await processIncomingMessage(PARAMS)

      expect(systemPrompt()).toContain('Sem horários disponíveis')
      expect(lastSentMessage()).toBe('Vou verificar e te aviso.')
    } finally {
      getFreeSlotsForBot.mockImplementation(original!)
    }
  })

  it('deve tentar o Claude duas vezes e cair no fallback quando ele não devolve bloco de texto', async () => {
    mergeSupabaseConfig({})
    state.claudeResponses = [
      { content: [], stop_reason: 'end_turn' },
      { content: [], stop_reason: 'end_turn' },
    ]

    await processIncomingMessage(PARAMS)

    expect(claudeCreate).toHaveBeenCalledTimes(2)
    expect(lastSentMessage()).toBe('Não consegui processar sua mensagem. Pode repetir?')
  })

  it('deve usar a segunda resposta quando a primeira volta vazia', async () => {
    mergeSupabaseConfig({})
    state.claudeResponses = [{ content: [], stop_reason: 'end_turn' }, 'Oi! Como posso ajudar?']

    await processIncomingMessage(PARAMS)

    expect(claudeCreate).toHaveBeenCalledTimes(2)
    expect(lastSentMessage()).toBe('Oi! Como posso ajudar?')
  })

  it('deve escalar para humano e pausar o bot quando a resposta repete a última mensagem do bot', async () => {
    const supabase = mergeSupabaseConfig({
      messages: {
        insert: { data: null },
        select: {
          data: [
            { role: 'user', content: 'E agora?' },
            { role: 'assistant', content: 'Pode escolher outro horário?' },
            { role: 'user', content: 'Oi' },
          ],
        },
      },
    })
    state.claudeResponses = ['Pode escolher outro horário?']

    await processIncomingMessage(PARAMS)

    const update = supabase.callsTo('conversations', 'update').at(-1)
    expect(update?.payload).toMatchObject({ status: 'handoff', bot_paused: true })
    const log = supabase.callsTo('handoff_logs', 'insert')[0]
    expect(log?.payload).toMatchObject({ trigger_reason: 'bot_uncertain' })
    expect(lastSentMessage()).toContain('não estou conseguindo resolver isso sozinha')
  })

  it('não deve enviar nada pelo WhatsApp quando a account não tem número configurado', async () => {
    mergeSupabaseConfig({})
    state.botConfig = { ...DEFAULT_BOT_CONFIG, phoneNumberId: null, metaToken: null }
    state.claudeResponses = ['Olá!']

    await processIncomingMessage(PARAMS)

    expect(sendWhatsAppMessage).not.toHaveBeenCalled()
  })
})

describe('processIncomingMessage — trava de unidade (multi-unidade)', () => {
  // ids em formato UUID — o marcador UNIDADE_ID exige isso.
  const UNIT_A = { ...UNIT, id: 'aaaaaaaa-0000-0000-0000-00000000000a', name: 'Unidade A' }
  const UNIT_B = { ...UNIT, id: 'bbbbbbbb-0000-0000-0000-00000000000b', name: 'Unidade B' }

  beforeEach(() => {
    resetAgentHarness()
    state.units = [UNIT_A, UNIT_B]
    state.freeSlots = { '*': ['08:00', '08:30'] }
  })

  it('grava a unidade na conversa assim que a Clara emite UNIDADE_ID', async () => {
    const supabase = mergeSupabaseConfig({})
    state.claudeResponses = [`Perfeito, vou te atender na Unidade B.\nUNIDADE_ID: ${UNIT_B.id}`]

    await processIncomingMessage(PARAMS)

    const update = supabase
      .callsTo('conversations', 'update')
      .find((c) => (c.payload as { workspace_id?: string }).workspace_id !== undefined)
    expect(update?.payload).toMatchObject({ workspace_id: UNIT_B.id })
  })

  it('com unidade corrente na conversa: prioriza no prompt mas segue vendo todas as unidades', async () => {
    const { getFreeSlotsForBot } = await import('../helpers/agent-harness')
    mergeSupabaseConfig({
      conversations: { select: { data: { id: 'c1', status: 'open', bot_paused: false, archived_at: null, workspace_id: UNIT_A.id } } },
    })
    state.claudeResponses = ['Tenho 08:00 e 08:30.']

    await processIncomingMessage(PARAMS)

    // Continua carregando os horários de TODAS as unidades.
    const unitsConsultadas = new Set((getFreeSlotsForBot.mock.calls as unknown as Array<[string]>).map((c) => c[0]))
    expect(unitsConsultadas).toEqual(new Set([UNIT_A.id, UNIT_B.id]))
    // O prompt marca a unidade corrente mas não nega as outras.
    expect(systemPrompt()).toContain('já mencionou a Unidade A')
    expect(systemPrompt()).toContain('NUNCA diga que não existem outras unidades')
    expect(systemPrompt()).toContain('Unidade B')
  })
})

describe('handleUnsupportedMessage — mídia que a Clara não entende', () => {
  const unsupportedParams = {
    accountId: PARAMS.accountId,
    patientPhone: PARAMS.patientPhone,
    messageType: 'audio',
    whatsappMessageId: 'wamid.audio',
  }

  beforeEach(() => {
    resetAgentHarness()
  })

  it('deve registrar a mídia recebida sem responder o paciente', async () => {
    const supabase = mergeSupabaseConfig({})

    await handleUnsupportedMessage(unsupportedParams)

    const inseridas = supabase.callsTo('messages', 'insert')
    expect(inseridas).toHaveLength(1)
    expect(inseridas[0].payload).toMatchObject({ role: 'user', content: '[áudio recebido]' })
    expect(sendWhatsAppMessage).not.toHaveBeenCalled()
    expect(claudeCreate).not.toHaveBeenCalled()
  })

  it('deve enviar a resposta própria quando ela vier (ex.: áudio longo demais)', async () => {
    const supabase = mergeSupabaseConfig({})

    await handleUnsupportedMessage({ ...unsupportedParams, reply: 'Áudio passou de 2 minutos' })

    expect(supabase.callsTo('messages', 'insert')[1].payload).toMatchObject({
      role: 'assistant',
      content: 'Áudio passou de 2 minutos',
    })
    expect(lastSentMessage()).toBe('Áudio passou de 2 minutos')
  })

  it('deve usar o rótulo genérico para um tipo de mídia desconhecido', async () => {
    const supabase = mergeSupabaseConfig({})

    await handleUnsupportedMessage({ ...unsupportedParams, messageType: 'reaction' })

    expect(supabase.callsTo('messages', 'insert')[0].payload).toMatchObject({
      content: '[esse tipo de mensagem recebido]',
    })
  })

  it('deve apenas registrar, sem responder, quando o bot está pausado', async () => {
    const supabase = mergeSupabaseConfig({
      conversations: { select: { data: { id: 'c1', status: 'open', bot_paused: true, archived_at: null } } },
    })

    await handleUnsupportedMessage(unsupportedParams)

    expect(supabase.callsTo('messages', 'insert')).toHaveLength(1)
    expect(sendWhatsAppMessage).not.toHaveBeenCalled()
  })

  it('não deve fazer nada quando o bot está inativo', async () => {
    const supabase = mergeSupabaseConfig({})
    state.botConfig = { ...DEFAULT_BOT_CONFIG, isActive: false }

    await handleUnsupportedMessage(unsupportedParams)

    expect(supabase.callsTo('messages', 'insert')).toHaveLength(0)
    expect(sendWhatsAppMessage).not.toHaveBeenCalled()
  })

  it('não deve enviar resposta quando a account não tem WhatsApp configurado', async () => {
    mergeSupabaseConfig({})
    state.botConfig = { ...DEFAULT_BOT_CONFIG, phoneNumberId: null, metaToken: null }

    await handleUnsupportedMessage({ ...unsupportedParams, reply: 'Áudio passou de 2 minutos' })

    expect(sendWhatsAppMessage).not.toHaveBeenCalled()
  })
})

describe('recordBusinessEcho — secretária respondeu pelo celular', () => {
  const echo = { patientPhone: PARAMS.patientPhone, whatsappMessageId: 'wamid.echo', content: 'Oi, aqui é a Carla' }

  beforeEach(() => {
    resetAgentHarness()
  })

  it('secretária respondendo o paciente: salva a mensagem e pausa a Clara por algumas horas', async () => {
    const supabase = mergeSupabaseConfig({
      messages: {
        insert: { data: null },
        select: (call) =>
          filterValue(call, 'eq', 'role') === 'user'
            ? { data: { sent_at: new Date(Date.now() - 20 * 60 * 1000).toISOString() } }
            : { data: null },
      },
    })

    await recordBusinessEcho(PARAMS.accountId, echo)

    expect(supabase.callsTo('messages', 'insert')[0].payload).toEqual({
      conversation_id: 'c1',
      role: 'assistant',
      content: 'Oi, aqui é a Carla',
      whatsapp_id: 'wamid.echo',
    })
    const update = supabase.callsTo('conversations', 'update').at(-1)
    expect(update?.payload).not.toHaveProperty('bot_paused')
    const until = new Date((update?.payload as { bot_paused_until: string }).bot_paused_until).getTime()
    expect(until).toBeGreaterThan(Date.now() + 3 * 60 * 60 * 1000)
    expect(update?.filters).toContainEqual(['eq', 'id', 'c1'])
    expect(sendWhatsAppMessage).not.toHaveBeenCalled()
    expect(claudeCreate).not.toHaveBeenCalled()
  })

  it('secretária iniciando a conversa (paciente nunca escreveu): pausa até reativar no painel', async () => {
    const supabase = mergeSupabaseConfig({ messages: { select: { data: null }, insert: { data: null } } })

    await recordBusinessEcho(PARAMS.accountId, echo)

    const update = supabase.callsTo('conversations', 'update').at(-1)
    expect(update?.payload).toMatchObject({ bot_paused: true })
    expect(update?.filters).toContainEqual(['eq', 'id', 'c1'])
  })

  it('secretária retomando contato dias depois da última mensagem do paciente: pausa até reativar no painel', async () => {
    const supabase = mergeSupabaseConfig({
      messages: {
        insert: { data: null },
        select: (call) =>
          filterValue(call, 'eq', 'role') === 'user'
            ? { data: { sent_at: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString() } }
            : { data: null },
      },
    })

    await recordBusinessEcho(PARAMS.accountId, echo)

    expect(supabase.callsTo('conversations', 'update').at(-1)?.payload).toMatchObject({ bot_paused: true })
  })

  it('conversa da secretária que estava na pausa de horas: nova mensagem dela sem o paciente recente pausa até reativar', async () => {
    const supabase = mergeSupabaseConfig({
      conversations: { select: { data: { id: 'c1', status: 'open', bot_paused: false, bot_paused_until: secretaryPauseUntil(new Date(Date.now() - 60 * 60 * 1000)), archived_at: null } } },
      messages: { select: { data: null }, insert: { data: null } },
    })

    await recordBusinessEcho(PARAMS.accountId, echo)

    expect(supabase.callsTo('conversations', 'update').at(-1)?.payload).toMatchObject({ bot_paused: true })
  })

  it('webhook repetido não duplica a mensagem nem estende a pausa', async () => {
    const supabase = mergeSupabaseConfig({ messages: { select: { data: { id: 'm-ja-salva' } } } })

    await recordBusinessEcho(PARAMS.accountId, echo)

    expect(supabase.callsTo('messages', 'insert')).toHaveLength(0)
    const pauses = supabase.callsTo('conversations', 'update').filter((c) => 'bot_paused_until' in (c.payload as object))
    expect(pauses).toHaveLength(0)
  })

  it('saudação automática do app (segundos depois do paciente) é salva, mas não pausa', async () => {
    const supabase = mergeSupabaseConfig({
      messages: {
        insert: { data: null },
        select: (call) =>
          filterValue(call, 'eq', 'role') === 'user'
            ? { data: { sent_at: new Date(Date.now() - 1000).toISOString() } }
            : { data: null },
      },
    })

    await recordBusinessEcho(PARAMS.accountId, { ...echo, content: 'Olá, tudo bem? Como podemos ajudar?' })

    expect(supabase.callsTo('messages', 'insert')).toHaveLength(1)
    const pauses = supabase.callsTo('conversations', 'update').filter((c) => 'bot_paused_until' in (c.payload as object))
    expect(pauses).toHaveLength(0)
  })

  it('com a secretária já atendendo, resposta segundos depois do paciente renova a pausa', async () => {
    const supabase = mergeSupabaseConfig({
      conversations: { select: { data: { id: 'c1', status: 'open', bot_paused: false, bot_paused_until: secretaryPauseUntil(new Date(Date.now() - 3 * 60 * 1000)), archived_at: null } } },
      messages: {
        insert: { data: null },
        select: (call) =>
          filterValue(call, 'eq', 'role') === 'user'
            ? { data: { sent_at: new Date(Date.now() - 2000).toISOString() } }
            : { data: null },
      },
    })

    await recordBusinessEcho(PARAMS.accountId, echo)

    const update = supabase.callsTo('conversations', 'update').at(-1)
    const until = new Date((update?.payload as { bot_paused_until: string }).bot_paused_until).getTime()
    expect(until).toBeGreaterThan(Date.now() + 3.9 * 60 * 60 * 1000)
  })

  it('resposta da secretária minutos depois do paciente pausa', async () => {
    const supabase = mergeSupabaseConfig({
      messages: {
        insert: { data: null },
        select: (call) =>
          filterValue(call, 'eq', 'role') === 'user'
            ? { data: { sent_at: new Date(Date.now() - 3 * 60 * 1000).toISOString() } }
            : { data: null },
      },
    })

    await recordBusinessEcho(PARAMS.accountId, echo)

    expect(supabase.callsTo('conversations', 'update').at(-1)?.payload).toHaveProperty('bot_paused_until')
  })

  it('apagar mensagem no celular pausa sem gravar nada', async () => {
    const supabase = mergeSupabaseConfig({
      messages: {
        select: (call) =>
          filterValue(call, 'eq', 'role') === 'user'
            ? { data: { sent_at: new Date(Date.now() - 5 * 60 * 1000).toISOString() } }
            : { data: null },
      },
    })

    await recordBusinessEcho(PARAMS.accountId, { ...echo, content: null })

    expect(supabase.callsTo('messages', 'insert')).toHaveLength(0)
    expect(supabase.callsTo('conversations', 'update').at(-1)?.payload).toHaveProperty('bot_paused_until')
  })
})
