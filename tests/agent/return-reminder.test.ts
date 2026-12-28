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
  return { getFreeSlotsForBot: h.getFreeSlotsForBot, getFreeSlotsByDayForBot: h.getFreeSlotsByDayForBot, isSlotAvailable: h.isSlotAvailable }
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
vi.mock('@/lib/realtime/broadcast', () => ({ broadcastToWorkspace: vi.fn(), workspaceChannel: (id: string) => `handoff-toast:${id}` }))

import { processIncomingMessage } from '@/lib/llm/agent'
import { buildSystemPromptParts } from '@/lib/bot/prompt-builder'
import { describeEffect } from '@/lib/bot/simulator-format'
import { claudeCreate, DEFAULT_BOT_CONFIG, lastSentMessage, mergeSupabaseConfig, PARAMS, resetAgentHarness, state, UNIT } from '../helpers/agent-harness'

const ON = { accounts: { select: { data: { name: 'Clínica Teste', modules: ['return_reminders'] } } } }
const systemText = () => JSON.stringify((claudeCreate.mock.calls as unknown as [{ system: unknown }][])[0][0].system)

describe('Clara e o lembrete de retorno', () => {
  beforeEach(() => {
    resetAgentHarness()
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  it('grava o pedido para não receber e tira o marcador da mensagem', async () => {
    const db = mergeSupabaseConfig(ON)
    state.claudeResponses = ['Tudo bem, você não vai mais receber lembretes.\nNAO_RECEBER_LEMBRETES']
    await processIncomingMessage(PARAMS)
    expect(db.callsTo('return_reminder_opt_outs', 'upsert')[0].payload).toEqual({ account_id: 'acc1', phone_key: '551188887777', source: 'clara' })
    expect(db.callsTo('return_reminders', 'update')[0].payload).toEqual({ status: 'opted_out' })
    expect(lastSentMessage()).toBe('Tudo bem, você não vai mais receber lembretes.')
  })

  it('se não gravar, não confirma ao paciente', async () => {
    mergeSupabaseConfig({ ...ON, return_reminder_opt_outs: { upsert: { error: { message: 'x' } } } })
    state.claudeResponses = ['Tudo bem, você não vai mais receber lembretes.\nNAO_RECEBER_LEMBRETES']
    await processIncomingMessage(PARAMS)
    expect(lastSentMessage()).toContain('Não consegui registrar')
    expect(lastSentMessage()).not.toContain('Tudo bem')
  })

  it('com o módulo desligado o marcador é ignorado e o prompt não fala de lembretes', async () => {
    const db = mergeSupabaseConfig({})
    state.claudeResponses = ['Ok.\nNAO_RECEBER_LEMBRETES']
    await processIncomingMessage(PARAMS)
    expect(db.calls.filter((c) => c.table.startsWith('return_'))).toHaveLength(0)
    expect(lastSentMessage()).toBe('Ok.')
    expect(systemText()).not.toContain('NAO_RECEBER_LEMBRETES')
  })

  it('a Clara sabe do lembrete enviado há poucos dias', async () => {
    mergeSupabaseConfig({ ...ON, return_reminders: { select: { data: [{ patient_name: 'MARIA SILVA', due_date: '2027-04-01' }] } } })
    state.claudeResponses = ['Claro!']
    await processIncomingMessage({ ...PARAMS, message: 'Quero agendar' })
    expect(systemText()).toContain('o retorno de Maria está previsto para abril de 2027')
  })

  it('conversa criada pelo lembrete ganha o paciente na primeira resposta', async () => {
    const db = mergeSupabaseConfig({
      conversations: { select: { data: { id: 'c1', status: 'open', bot_paused: false, archived_at: null, workspace_id: 'w1', patient_id: null } }, update: { data: null } },
    })
    state.claudeResponses = ['Oi!']
    await processIncomingMessage(PARAMS)
    expect(db.callsTo('conversations', 'update').some((c) => (c.payload as { patient_id?: string }).patient_id === 'p1')).toBe(true)
  })

  it('o aviso fica na parte variável do prompt, sem mexer no cache', () => {
    const build = (returnNotice: { patientName: string; dueDate: string } | null) => buildSystemPromptParts({
      accountName: 'C', config: DEFAULT_BOT_CONFIG, units: [UNIT], freeSlotsByUnit: {}, procedureCatalogByUnit: {}, insurancePlans: [],
      isFirstMessage: false, upcomingAppointments: [], now: new Date('2027-03-15T14:00:00Z'), returnRemindersEnabled: true, returnNotice,
    } as Parameters<typeof buildSystemPromptParts>[0])
    const withNotice = build({ patientName: 'Maria', dueDate: '2027-04-01' })
    expect(withNotice.stable).toBe(build(null).stable)
    expect(withNotice.dynamic).toContain('abril de 2027')
  })

  it('o simulador descreve o efeito', () => {
    expect(describeEffect({ kind: 'reminder_opt_out' })).toContain('não quer receber lembretes')
  })
})
