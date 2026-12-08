import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createSupabaseMock, type SupabaseMock } from '../helpers/supabase-mock'

const g = vi.hoisted(() => ({ supabase: null as unknown as SupabaseMock }))
vi.mock('@/lib/supabase/server', () => ({ createAdminClient: () => g.supabase.client }))
const sendHandoffPush = vi.hoisted(() => vi.fn(async () => undefined))
vi.mock('@/lib/push/send', () => ({ sendHandoffPush }))

import { escalateProdoctorFailure } from '@/lib/prodoctor/notify'

const INPUT = { accountId: 'acc1', workspaceId: 'w1', conversationId: 'c1', detail: 'Feriado na data escolhida' }

beforeEach(() => {
  vi.clearAllMocks()
  g.supabase = createSupabaseMock({
    conversations: { update: { data: { patient_phone: '5511988887777' } } },
    handoff_logs: { insert: { data: null } },
  })
})

describe('escalateProdoctorFailure', () => {
  it('pausa a conversa, registra o motivo e avisa a unidade', async () => {
    await escalateProdoctorFailure(INPUT)

    const update = g.supabase.callsTo('conversations', 'update')[0]
    expect(update.payload).toEqual({ status: 'handoff', bot_paused: true, workspace_id: 'w1' })
    expect(update.filters).toContainEqual(['eq', 'id', 'c1'])
    expect(g.supabase.callsTo('handoff_logs', 'insert')[0].payload).toMatchObject({
      workspace_id: 'w1',
      conversation_id: 'c1',
      patient_phone: '5511988887777',
      trigger_reason: 'prodoctor_falha',
      flagged_content: 'Feriado na data escolhida',
    })
    expect(sendHandoffPush).toHaveBeenCalledWith('w1', expect.objectContaining({ body: 'ProDoctor: Feriado na data escolhida' }))
  })

  it('urgente leva o prefixo no push', async () => {
    await escalateProdoctorFailure({ ...INPUT, urgent: true })

    expect(sendHandoffPush).toHaveBeenCalledWith('w1', expect.objectContaining({ body: 'URGENTE — ProDoctor: Feriado na data escolhida' }))
  })

  it('nunca lança, mesmo com banco e push falhando', async () => {
    g.supabase = { client: { from: () => { throw new Error('db down') } } } as unknown as SupabaseMock
    sendHandoffPush.mockRejectedValueOnce(new Error('push down'))

    await expect(escalateProdoctorFailure(INPUT)).resolves.toBeUndefined()
  })
})
