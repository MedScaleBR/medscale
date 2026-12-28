import { describe, it, expect, beforeEach, vi } from 'vitest'
import type { RecordedCall } from '../helpers/supabase-mock'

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
  return { createEvent: h.createEvent, cancelEvent: h.cancelEvent, deleteEvent: h.deleteEvent }
})
vi.mock('@anthropic-ai/sdk', async () => {
  const h = await import('../helpers/agent-harness')
  return { default: class { messages = { create: h.claudeCreate } } }
})
vi.mock('@/lib/realtime/broadcast', () => ({ broadcastToWorkspace: vi.fn(), workspaceChannel: (id: string) => `handoff-toast:${id}` }))
const queueLeadConversion = vi.hoisted(() => vi.fn(async () => undefined))
vi.mock('@/lib/meta/conversions', async (orig) => ({
  ...(await orig<typeof import('@/lib/meta/conversions')>()),
  queueLeadConversion,
}))

const pd = vi.hoisted(() => ({
  bookOnProdoctor: vi.fn(),
  cancelOnProdoctor: vi.fn(),
  loadProdoctorConnection: vi.fn(),
  loadProdoctorInsurerMap: vi.fn(),
  recordProdoctorResult: vi.fn(async () => undefined),
  escalateProdoctorFailure: vi.fn(async () => undefined),
  getProdoctorFreeSlotsByDay: vi.fn(),
}))
vi.mock('@/lib/prodoctor/booking', () => ({ bookOnProdoctor: pd.bookOnProdoctor, cancelOnProdoctor: pd.cancelOnProdoctor }))
vi.mock('@/lib/prodoctor/connection', () => ({
  loadProdoctorConnection: pd.loadProdoctorConnection,
  loadProdoctorInsurerMap: pd.loadProdoctorInsurerMap,
  recordProdoctorResult: pd.recordProdoctorResult,
}))
vi.mock('@/lib/prodoctor/notify', () => ({ escalateProdoctorFailure: pd.escalateProdoctorFailure }))
vi.mock('@/lib/prodoctor/slots', () => ({ getProdoctorFreeSlotsByDay: pd.getProdoctorFreeSlotsByDay }))

import { processIncomingMessage } from '@/lib/llm/agent'
import { BOOKING_FAILED_MESSAGE, PRODOCTOR_CANCEL_FAILED_MESSAGE, PRODOCTOR_FAILED_MESSAGE } from '@/lib/llm/agent-plan'
import { MODALITY_REQUIRED_MESSAGE, teleconsultaConfirmedMessage, teleconsultaUnconfirmedMessage } from '@/lib/bot/teleconsulta'
import { intakeMissingMessage } from '@/lib/bot/unit-settings'
import {
  resetAgentHarness,
  mergeSupabaseConfig,
  state,
  UNIT,
  createEvent,
  isSlotAvailable,
  PARAMS,
  lastSentMessage,
} from '../helpers/agent-harness'

const SLOT = '2026-12-16T09:00-03:00'
const OLD_SLOT = '2026-12-14T10:00:00.000Z'
const OLD_APPT = '3f7c1a90-2b4d-4c1e-9f80-1234567890ab'
const INSURER = '11111111-1111-4111-8111-111111111111'
const APPT = { id: 'appt-1', patient_name: 'Maria Souza', patient_phone: PARAMS.patientPhone, type: 'consulta' }
const COMPLETE_PATIENT = {
  id: 'p1', full_name: 'Maria Souza', birth_date: '1980-05-03', sex: 'feminino',
  cpf: '12345678909', email: 'maria@example.com', insurance_card_number: '0001234',
}
const CONN = {
  workspaceId: 'w1', enabled: true, apiKey: 'k', apiPassword: 'p',
  localCodigo: 3, usuarioCodigo: 7, particularConvenioCodigo: 99,
}
const OLD_ROW = {
  id: OLD_APPT, gcal_event_id: null, workspace_id: 'w1', scheduled_at: OLD_SLOT,
  prodoctor_local_codigo: 3, prodoctor_usuario_codigo: 7, prodoctor_paciente_codigo: 501,
}

const PARTICULAR_OK = `Consulta confirmada!\nAGENDAMENTO_CONFIRMADO: ${SLOT}\nCONVENIO_ID: PARTICULAR`
const CONVENIO_OK = `Consulta confirmada!\nAGENDAMENTO_CONFIRMADO: ${SLOT}\nCONVENIO_ID: ${INSURER}`

function prodoctorUnit() {
  state.units = [{ ...UNIT, prodoctorEnabled: true, botSettings: { ...UNIT.botSettings!, intakeFields: ['full_name', 'birth_date', 'sex', 'insurance'] } }]
}

// Busca da consulta antiga (por id) devolve a linha espelho; o resto, lista vazia.
function appointmentsSelect(call: RecordedCall) {
  const byId = call.filters.some((f) => f[0] === 'eq' && f[1] === 'id' && f[2] === OLD_APPT)
  return byId ? { data: OLD_ROW } : { data: [] }
}

function setup(extra: Parameters<typeof mergeSupabaseConfig>[0] = {}) {
  return mergeSupabaseConfig({
    patients: { select: { data: { ...COMPLETE_PATIENT } }, update: { data: null } },
    appointments: { select: appointmentsSelect, insert: { data: APPT }, update: { data: null } },
    ...extra,
  })
}

function cancelledUpdates(supabase: ReturnType<typeof setup>) {
  return supabase.callsTo('appointments', 'update').filter((c) => (c.payload as { status?: string }).status === 'cancelado')
}

describe('processIncomingMessage — unidade ProDoctor', () => {
  beforeEach(() => {
    resetAgentHarness()
    vi.clearAllMocks()
    prodoctorUnit()
    pd.loadProdoctorConnection.mockResolvedValue({ ...CONN })
    pd.loadProdoctorInsurerMap.mockResolvedValue(new Map([[INSURER, 55]]))
    pd.getProdoctorFreeSlotsByDay.mockResolvedValue({ '2026-12-16': ['09:00'] })
    pd.bookOnProdoctor.mockResolvedValue({ ok: true, pacienteCodigo: 501 })
    pd.cancelOnProdoctor.mockResolvedValue({ ok: true })
    state.googleConnected = true
    state.googleEmail = 'doc@example.com'
  })

  it('marca no ProDoctor e grava espelho com os códigos', async () => {
    const supabase = setup()
    state.claudeResponses = [PARTICULAR_OK]

    await processIncomingMessage(PARAMS)

    expect(pd.bookOnProdoctor).toHaveBeenCalledTimes(1)
    const [, conn, input] = pd.bookOnProdoctor.mock.calls[0]
    expect(conn).toMatchObject({ workspaceId: 'w1', localCodigo: 3 })
    expect(input).toMatchObject({
      start: new Date(SLOT),
      convenioCodigo: 99,
      tipo: 'consulta',
      patient: {
        patientId: 'p1', fullName: 'Maria Souza', birthDate: '1980-05-03', sex: 'feminino',
        phone: PARAMS.patientPhone, cpf: '12345678909', email: 'maria@example.com',
      },
    })
    const insert = supabase.callsTo('appointments', 'insert')
    expect(insert).toHaveLength(1)
    expect(insert[0].payload).toMatchObject({
      status: 'agendado',
      source: 'bot',
      prodoctor_local_codigo: 3,
      prodoctor_usuario_codigo: 7,
      prodoctor_paciente_codigo: 501,
    })
    expect(createEvent).not.toHaveBeenCalled()
    expect(isSlotAvailable).not.toHaveBeenCalled()
    expect(pd.escalateProdoctorFailure).not.toHaveBeenCalled()
    expect(lastSentMessage()).toBe('Consulta confirmada!')
  })

  it('horário do ProDoctor num dia fora do expediente da MedScale é marcado', async () => {
    // Expediente na MedScale só às segundas, com a data do SLOT (quarta) bloqueada:
    // o ProDoctor é a agenda oficial e o Livres dele já reflete isso.
    state.units = [{ ...state.units[0], workingDays: [1], blockedDates: ['2026-12-16'] }]
    const supabase = setup()
    state.claudeResponses = [PARTICULAR_OK]

    await processIncomingMessage(PARAMS)

    expect(pd.bookOnProdoctor).toHaveBeenCalledTimes(1)
    expect(supabase.callsTo('appointments', 'insert')).toHaveLength(1)
    expect(lastSentMessage()).toBe('Consulta confirmada!')
  })

  it('agenda aberta até continua valendo na unidade ProDoctor', async () => {
    state.units = [{ ...state.units[0], bookingOpenUntil: '2026-12-15' }]
    const supabase = setup()
    state.claudeResponses = [PARTICULAR_OK]

    await processIncomingMessage(PARAMS)

    expect(pd.bookOnProdoctor).not.toHaveBeenCalled()
    expect(supabase.callsTo('appointments', 'insert')).toHaveLength(0)
  })

  it('Clara sem emitir o SEXO: não pergunta ao paciente, segue para o ProDoctor', async () => {
    const supabase = setup({ patients: { select: { data: { ...COMPLETE_PATIENT, sex: null } }, update: { data: null } } })
    state.claudeResponses = [PARTICULAR_OK]

    await processIncomingMessage(PARAMS)

    const { patient } = pd.bookOnProdoctor.mock.calls[0][2]
    expect(patient.sex).toBeNull()
    expect(lastSentMessage()).toBe('Consulta confirmada!')
    // Cadastro novo: o sistema deduz pelo nome e guarda.
    state.claudeResponses = ['feminino']
    expect(await patient.inferSex()).toBe('feminino')
    expect(supabase.callsTo('patients', 'update').map((c) => c.payload)).toContainEqual({ sex: 'feminino' })
  })

  it('SEXO informado é gravado, vai para o ProDoctor e não aparece para o paciente', async () => {
    const supabase = setup({ patients: { select: { data: { ...COMPLETE_PATIENT, sex: null } }, update: { data: null } } })
    state.claudeResponses = [`${PARTICULAR_OK}\nSEXO: feminino`]

    await processIncomingMessage(PARAMS)

    expect(supabase.callsTo('patients', 'update').map((c) => c.payload)).toContainEqual({ sex: 'feminino' })
    expect(pd.bookOnProdoctor.mock.calls[0][2].patient.sex).toBe('feminino')
    expect(lastSentMessage()).toBe('Consulta confirmada!')
  })

  it('outra pessoa no mesmo telefone não herda o sexo guardado', async () => {
    const supabase = setup()
    state.claudeResponses = [`${PARTICULAR_OK}\nNOME_PACIENTE: Pedro Souza`]

    await processIncomingMessage(PARAMS)

    expect(supabase.callsTo('patients', 'update').map((c) => c.payload)).toContainEqual({ sex: null })
    expect(pd.bookOnProdoctor.mock.calls[0][2].patient.sex).toBeNull()
  })

  it('horário sumiu na revalidação', async () => {
    const supabase = setup()
    pd.bookOnProdoctor.mockResolvedValue({ ok: false, reason: 'slot_taken' })
    state.claudeResponses = [PARTICULAR_OK]

    await processIncomingMessage(PARAMS)

    expect(supabase.callsTo('appointments', 'insert')).toHaveLength(0)
    expect(pd.escalateProdoctorFailure).not.toHaveBeenCalled()
    expect(lastSentMessage()).toBe(BOOKING_FAILED_MESSAGE)
  })

  it('falha do ProDoctor não confirma e chama a equipe', async () => {
    const supabase = setup()
    pd.bookOnProdoctor.mockResolvedValue({ ok: false, reason: 'needs_team', detail: 'Feriado na data escolhida' })
    state.claudeResponses = [PARTICULAR_OK]

    await processIncomingMessage(PARAMS)

    expect(supabase.callsTo('appointments', 'insert')).toHaveLength(0)
    expect(pd.escalateProdoctorFailure).toHaveBeenCalledWith(
      expect.objectContaining({ accountId: PARAMS.accountId, workspaceId: 'w1', conversationId: 'c1', detail: 'Feriado na data escolhida' })
    )
    expect(lastSentMessage()).toBe(PRODOCTOR_FAILED_MESSAGE)
  })

  it('conexão ilegível na hora de marcar não confirma e chama a equipe', async () => {
    const supabase = setup()
    // 1ª leitura (contexto) vê a conexão; a 2ª (marcação) não.
    pd.loadProdoctorConnection.mockResolvedValueOnce({ ...CONN }).mockResolvedValueOnce(null)
    state.claudeResponses = [PARTICULAR_OK]

    await processIncomingMessage(PARAMS)

    expect(pd.bookOnProdoctor).not.toHaveBeenCalled()
    expect(supabase.callsTo('appointments', 'insert')).toHaveLength(0)
    expect(pd.escalateProdoctorFailure).toHaveBeenCalledTimes(1)
    expect(lastSentMessage()).toBe(PRODOCTOR_FAILED_MESSAGE)
  })

  it('convênio sem correspondente vai para a equipe', async () => {
    const supabase = setup({ health_insurers: { select: { data: [{ id: INSURER, name: 'Unimed' }] } } })
    pd.loadProdoctorInsurerMap.mockResolvedValue(new Map())
    state.claudeResponses = [CONVENIO_OK]

    await processIncomingMessage(PARAMS)

    expect(pd.bookOnProdoctor).not.toHaveBeenCalled()
    expect(supabase.callsTo('appointments', 'insert')).toHaveLength(0)
    expect(pd.escalateProdoctorFailure).toHaveBeenCalledWith(
      expect.objectContaining({ detail: 'Convênio Unimed sem correspondente no ProDoctor' })
    )
    expect(lastSentMessage()).toBe(PRODOCTOR_FAILED_MESSAGE)
  })

  it('convênio mapeado marca com o código do ProDoctor e grava o convênio no espelho', async () => {
    const supabase = setup({ health_insurers: { select: { data: [{ id: INSURER, name: 'Unimed' }] } } })
    state.claudeResponses = [CONVENIO_OK]

    await processIncomingMessage(PARAMS)

    expect(pd.bookOnProdoctor).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.objectContaining({ convenioCodigo: 55 }))
    expect(supabase.callsTo('appointments', 'insert')[0]?.payload).toMatchObject({ insurer_id: INSURER, billing_type: 'convenio' })
  })

  it('particular usa o convênio particular da conexão', async () => {
    setup()
    state.claudeResponses = [PARTICULAR_OK]

    await processIncomingMessage(PARAMS)

    expect(pd.bookOnProdoctor).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.objectContaining({ convenioCodigo: 99 }))
  })

  it('particular sem convênio particular configurado vai para a equipe', async () => {
    const supabase = setup()
    pd.loadProdoctorConnection.mockResolvedValue({ ...CONN, particularConvenioCodigo: null })
    state.claudeResponses = [PARTICULAR_OK]

    await processIncomingMessage(PARAMS)

    expect(pd.bookOnProdoctor).not.toHaveBeenCalled()
    expect(supabase.callsTo('appointments', 'insert')).toHaveLength(0)
    expect(pd.escalateProdoctorFailure).toHaveBeenCalledTimes(1)
    expect(lastSentMessage()).toBe(PRODOCTOR_FAILED_MESSAGE)
  })

  it('cancelamento desmarca no ProDoctor antes de cancelar', async () => {
    const supabase = setup()
    let cancelledBeforeProdoctor = -1
    pd.cancelOnProdoctor.mockImplementation(async () => {
      cancelledBeforeProdoctor = cancelledUpdates(supabase).length
      return { ok: true }
    })
    state.claudeResponses = [`Cancelado.\nCANCELAMENTO_CONFIRMADO: ${OLD_APPT}`]

    await processIncomingMessage(PARAMS)

    // Desmarcou no ProDoctor antes de gravar o cancelamento.
    expect(cancelledBeforeProdoctor).toBe(0)
    expect(pd.cancelOnProdoctor).toHaveBeenCalledWith(
      expect.objectContaining({ apiKey: 'k', apiPassword: 'p' }),
      { localCodigo: 3, usuarioCodigo: 7, pacienteCodigo: 501, start: new Date(OLD_SLOT) }
    )
    expect(pd.recordProdoctorResult).toHaveBeenCalledWith(expect.anything(), 'w1', null)
    expect(cancelledUpdates(supabase)).toHaveLength(1)
    expect(lastSentMessage()).toBe('Cancelado.')
  })

  it('cancelamento recusado pelo ProDoctor não marca cancelado', async () => {
    const supabase = setup()
    pd.cancelOnProdoctor.mockResolvedValue({ ok: false, mismatch: true, detail: 'No ProDoctor, esse horário está com outro paciente (ou vazio).' })
    state.claudeResponses = [`Cancelado.\nCANCELAMENTO_CONFIRMADO: ${OLD_APPT}`]

    await processIncomingMessage(PARAMS)

    expect(cancelledUpdates(supabase)).toHaveLength(0)
    expect(pd.escalateProdoctorFailure).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: 'w1', detail: 'No ProDoctor, esse horário está com outro paciente (ou vazio).' })
    )
    // A API respondeu: paciente diferente no horário não é falha da conexão.
    expect(pd.recordProdoctorResult).toHaveBeenCalledWith(expect.anything(), 'w1', null)
    expect(pd.recordProdoctorResult).not.toHaveBeenCalledWith(expect.anything(), 'w1', expect.any(Error))
    expect(lastSentMessage()).toBe(PRODOCTOR_CANCEL_FAILED_MESSAGE)
  })

  it('cancelamento com ProDoctor fora do ar registra falha da conexão', async () => {
    setup()
    pd.cancelOnProdoctor.mockResolvedValue({ ok: false, detail: 'ProDoctor fora do ar ou sem resposta.' })
    state.claudeResponses = [`Cancelado.\nCANCELAMENTO_CONFIRMADO: ${OLD_APPT}`]

    await processIncomingMessage(PARAMS)

    expect(pd.recordProdoctorResult).toHaveBeenCalledWith(expect.anything(), 'w1', expect.any(Error))
  })

  it('cancelamento sem conexão ProDoctor não marca cancelado', async () => {
    const supabase = setup()
    pd.loadProdoctorConnection.mockResolvedValueOnce({ ...CONN }).mockResolvedValueOnce(null)
    state.claudeResponses = [`Cancelado.\nCANCELAMENTO_CONFIRMADO: ${OLD_APPT}`]

    await processIncomingMessage(PARAMS)

    expect(pd.cancelOnProdoctor).not.toHaveBeenCalled()
    expect(cancelledUpdates(supabase)).toHaveLength(0)
    expect(pd.escalateProdoctorFailure).toHaveBeenCalledTimes(1)
    expect(lastSentMessage()).toBe(PRODOCTOR_CANCEL_FAILED_MESSAGE)
  })

  it.each([
    { name: 'slot_taken', result: { ok: false, reason: 'slot_taken' }, message: BOOKING_FAILED_MESSAGE },
    { name: 'needs_team', result: { ok: false, reason: 'needs_team', detail: 'Feriado' }, message: PRODOCTOR_FAILED_MESSAGE },
  ])('remarcação com falha na nova mantém a antiga ($name)', async ({ result, message }) => {
    const supabase = setup()
    pd.bookOnProdoctor.mockResolvedValue(result)
    state.claudeResponses = [`${PARTICULAR_OK}\nCANCELAMENTO_CONFIRMADO: ${OLD_APPT}`]

    await processIncomingMessage(PARAMS)

    expect(pd.cancelOnProdoctor).not.toHaveBeenCalled()
    expect(cancelledUpdates(supabase)).toHaveLength(0)
    expect(lastSentMessage()).toBe(message)
  })

  it('remarcação com antiga não desmarcada avisa a equipe', async () => {
    const supabase = setup()
    pd.cancelOnProdoctor.mockResolvedValue({ ok: false, detail: 'ProDoctor fora do ar ou sem resposta.' })
    state.claudeResponses = [`${PARTICULAR_OK}\nCANCELAMENTO_CONFIRMADO: ${OLD_APPT}`]

    await processIncomingMessage(PARAMS)

    expect(supabase.callsTo('appointments', 'insert')).toHaveLength(1)
    expect(cancelledUpdates(supabase)).toHaveLength(0)
    expect(pd.escalateProdoctorFailure).toHaveBeenCalledTimes(1)
    expect(pd.escalateProdoctorFailure).toHaveBeenCalledWith({
      accountId: PARAMS.accountId,
      workspaceId: 'w1',
      conversationId: 'c1',
      detail: 'Remarcação: a consulta nova foi marcada, mas a antiga não foi desmarcada no ProDoctor.',
    })
    expect(lastSentMessage()).toBe('Consulta confirmada!')
  })

  it('remarcação bem-sucedida não aciona a equipe', async () => {
    const supabase = setup()
    state.claudeResponses = [`${PARTICULAR_OK}\nCANCELAMENTO_CONFIRMADO: ${OLD_APPT}`]

    await processIncomingMessage(PARAMS)

    expect(supabase.callsTo('appointments', 'insert')).toHaveLength(1)
    expect(cancelledUpdates(supabase)).toHaveLength(1)
    expect(pd.escalateProdoctorFailure).not.toHaveBeenCalled()
  })

  it('unidade sem ProDoctor continua no fluxo do Google', async () => {
    state.units = [{ ...UNIT }]
    const supabase = setup()
    state.claudeResponses = [PARTICULAR_OK]

    await processIncomingMessage(PARAMS)

    expect(pd.bookOnProdoctor).not.toHaveBeenCalled()
    expect(isSlotAvailable).toHaveBeenCalledWith('w1', new Date(SLOT), 30)
    const insert = supabase.callsTo('appointments', 'insert')
    expect(insert).toHaveLength(1)
    expect(insert[0].payload).not.toHaveProperty('prodoctor_paciente_codigo')
    expect(createEvent).toHaveBeenCalledTimes(1)
    expect(lastSentMessage()).toBe('Consulta confirmada!')
  })

  it('unidade ligada há pouco (cache velho) marca no ProDoctor', async () => {
    // getBotConfig/getAccountUnits ainda dizem "sem ProDoctor" (cache de 5 min),
    // mas a conexão já está ligada no banco.
    state.units = [{ ...UNIT, botSettings: { ...UNIT.botSettings!, intakeFields: ['full_name', 'birth_date', 'insurance'] } }]
    const supabase = setup({ prodoctor_connections: { select: { data: { workspace_id: 'w1' }, error: null } } })
    state.claudeResponses = [PARTICULAR_OK]

    await processIncomingMessage(PARAMS)

    const check = supabase.callsTo('prodoctor_connections', 'select')
    expect(check.length).toBeGreaterThan(0)
    expect(check[0].filters).toContainEqual(['eq', 'workspace_id', 'w1'])
    expect(check[0].filters).toContainEqual(['eq', 'enabled', true])
    expect(pd.bookOnProdoctor).toHaveBeenCalledTimes(1)
    expect(isSlotAvailable).not.toHaveBeenCalled()
    expect(createEvent).not.toHaveBeenCalled()
    expect(supabase.callsTo('appointments', 'insert')[0]?.payload).toMatchObject({ prodoctor_paciente_codigo: 501 })
    expect(lastSentMessage()).toBe('Consulta confirmada!')
  })

  it('erro ao reler a conexão mantém o fluxo do Google', async () => {
    state.units = [{ ...UNIT }]
    const supabase = setup({ prodoctor_connections: { select: { data: null, error: { message: 'relation does not exist' } } } })
    state.claudeResponses = [PARTICULAR_OK]

    await processIncomingMessage(PARAMS)

    expect(pd.bookOnProdoctor).not.toHaveBeenCalled()
    expect(isSlotAvailable).toHaveBeenCalled()
    expect(supabase.callsTo('appointments', 'insert')).toHaveLength(1)
  })

  it('cancelamento de consulta sem dados ProDoctor não chama o ProDoctor', async () => {
    state.units = [{ ...UNIT }]
    const supabase = setup({
      appointments: {
        select: (call: RecordedCall) =>
          call.filters.some((f) => f[1] === 'id')
            ? { data: { ...OLD_ROW, prodoctor_local_codigo: null, prodoctor_usuario_codigo: null, prodoctor_paciente_codigo: null } }
            : { data: [] },
        update: { data: null },
      },
    })
    state.claudeResponses = [`Cancelado.\nCANCELAMENTO_CONFIRMADO: ${OLD_APPT}`]

    await processIncomingMessage(PARAMS)

    expect(pd.cancelOnProdoctor).not.toHaveBeenCalled()
    expect(cancelledUpdates(supabase)).toHaveLength(1)
  })
})

describe('resolveFinalMessage — desmarcação no ProDoctor falhou', () => {
  it('avisa que a equipe vai confirmar, não que a consulta não foi encontrada', async () => {
    const { resolveFinalMessage, CANCELLATION_FAILED_MESSAGE } = await import('@/lib/llm/agent-plan')
    const message = {
      fixed: null, outsourcedMissing: null, discountFlagged: false, messageForPatient: 'Cancelado.',
      externalRequest: null, outOfHoursAppend: null, realHandoff: false, lastAssistantContent: undefined,
    }
    const outcome = {
      bookingFailed: false, prodoctorFailed: false, prodoctorCancelFailed: true,
      outsourcedMessage: null, cancellationFailed: false,
    }
    expect(resolveFinalMessage(message, outcome)).toBe(PRODOCTOR_CANCEL_FAILED_MESSAGE)
    expect(PRODOCTOR_CANCEL_FAILED_MESSAGE).toBe(
      'Não consegui desmarcar no sistema da clínica agora. Já avisei a equipe, que vai confirmar com você por aqui.'
    )
    expect(resolveFinalMessage(message, { ...outcome, prodoctorCancelFailed: false, cancellationFailed: true }))
      .toBe(CANCELLATION_FAILED_MESSAGE)
  })
})

describe('processIncomingMessage — presencial ou teleconsulta', () => {
  const ADDRESS = 'Rua das Flores, 120, Moema'
  const confirm = (...lines: string[]) =>
    [`Consulta confirmada! Te espero na ${ADDRESS}.`, `AGENDAMENTO_CONFIRMADO: ${SLOT}`, 'CONVENIO_ID: PARTICULAR', ...lines].join('\n')

  function teleUnit(teleconsultaEnabled: boolean | undefined) {
    prodoctorUnit()
    state.units = [{ ...state.units[0], address: ADDRESS, teleconsultaEnabled }]
  }

  beforeEach(() => {
    resetAgentHarness()
    vi.clearAllMocks()
    teleUnit(true)
    pd.loadProdoctorConnection.mockResolvedValue({ ...CONN })
    pd.loadProdoctorInsurerMap.mockResolvedValue(new Map())
    pd.getProdoctorFreeSlotsByDay.mockResolvedValue({ '2026-12-16': ['09:00'] })
    pd.bookOnProdoctor.mockResolvedValue({ ok: true, pacienteCodigo: 501 })
    pd.cancelOnProdoctor.mockResolvedValue({ ok: true })
  })

  const insertPayload = (s: ReturnType<typeof setup>) => s.callsTo('appointments', 'insert')[0]?.payload as Record<string, unknown>

  it('presencial: marca presencial, grava a modalidade e diz na confirmação', async () => {
    const supabase = setup()
    state.claudeResponses = [confirm('MODALIDADE: PRESENCIAL')]
    await processIncomingMessage(PARAMS)

    expect(pd.bookOnProdoctor.mock.calls[0][2].modalidade).toBe('presencial')
    expect(insertPayload(supabase).modality).toBe('presencial')
    expect(lastSentMessage()).toBe(`Consulta confirmada! Te espero na ${ADDRESS}.\n\nA consulta é presencial.`)
  })

  it('presencial já dito pela Clara: não repete', async () => {
    setup()
    state.claudeResponses = [`Consulta presencial confirmada!\nAGENDAMENTO_CONFIRMADO: ${SLOT}\nCONVENIO_ID: PARTICULAR\nMODALIDADE: PRESENCIAL`]
    await processIncomingMessage(PARAMS)
    expect(lastSentMessage()).toBe('Consulta presencial confirmada!')
  })

  it('presencial não exige e-mail', async () => {
    setup({ patients: { select: { data: { ...COMPLETE_PATIENT, email: null } }, update: { data: null } } })
    state.claudeResponses = [confirm('MODALIDADE: PRESENCIAL')]
    await processIncomingMessage(PARAMS)
    expect(pd.bookOnProdoctor).toHaveBeenCalledTimes(1)
  })

  it('teleconsulta com e-mail: marca, grava e confirma sem o endereço', async () => {
    pd.bookOnProdoctor.mockResolvedValue({ ok: true, pacienteCodigo: 501, teleconsultaConfirmada: true })
    const supabase = setup()
    state.claudeResponses = [confirm('MODALIDADE: TELECONSULTA', 'EMAIL: nova@example.com')]
    await processIncomingMessage(PARAMS)

    const input = pd.bookOnProdoctor.mock.calls[0][2]
    expect(input.modalidade).toBe('teleconsulta')
    expect(input.patient.email).toBe('nova@example.com')
    expect(insertPayload(supabase).modality).toBe('teleconsulta')
    expect(supabase.callsTo('patients', 'update').map((c) => c.payload)).toContainEqual({ email: 'nova@example.com' })
    expect(lastSentMessage()).toBe(teleconsultaConfirmedMessage(new Date(SLOT).toISOString()))
    expect(lastSentMessage()).toContain('teleconsulta')
    expect(lastSentMessage()).toContain('16 de dezembro')
    expect(lastSentMessage()).toContain('09:00')
    expect(lastSentMessage()).not.toContain('Flores')
    expect(pd.escalateProdoctorFailure).not.toHaveBeenCalled()
  })

  it('teleconsulta sem e-mail: não marca e pede o e-mail', async () => {
    const supabase = setup({ patients: { select: { data: { ...COMPLETE_PATIENT, email: null } }, update: { data: null } } })
    state.claudeResponses = [confirm('MODALIDADE: TELECONSULTA')]
    await processIncomingMessage(PARAMS)
    expect(pd.bookOnProdoctor).not.toHaveBeenCalled()
    expect(supabase.callsTo('appointments', 'insert')).toHaveLength(0)
    expect(lastSentMessage()).toBe(intakeMissingMessage(['email']))
  })

  it('teleconsulta com e-mail inválido: pede o e-mail', async () => {
    setup({ patients: { select: { data: { ...COMPLETE_PATIENT, email: null } }, update: { data: null } } })
    state.claudeResponses = [confirm('MODALIDADE: TELECONSULTA', 'EMAIL: nao-tenho')]
    await processIncomingMessage(PARAMS)
    expect(pd.bookOnProdoctor).not.toHaveBeenCalled()
    expect(lastSentMessage()).toBe(intakeMissingMessage(['email']))
  })

  it('e-mail guardado que o paciente não disse nesta conversa não serve (o link iria para outra pessoa)', async () => {
    setup()
    state.claudeResponses = [confirm('MODALIDADE: TELECONSULTA')]
    await processIncomingMessage(PARAMS)
    expect(pd.bookOnProdoctor).not.toHaveBeenCalled()
    expect(lastSentMessage()).toBe(intakeMissingMessage(['email']))
  })

  it('e-mail guardado que o paciente disse nesta conversa serve', async () => {
    pd.bookOnProdoctor.mockResolvedValue({ ok: true, pacienteCodigo: 501, teleconsultaConfirmada: true })
    setup({ messages: { insert: { data: null }, select: { data: [{ role: 'user', content: 'meu e-mail é Maria@Example.com' }] } } })
    state.claudeResponses = [confirm('MODALIDADE: TELECONSULTA')]
    await processIncomingMessage(PARAMS)
    expect(pd.bookOnProdoctor.mock.calls[0][2].patient.email).toBe('maria@example.com')
  })

  it('sem a modalidade: pergunta, não marca e não cancela a antiga', async () => {
    const supabase = setup()
    state.claudeResponses = [confirm(`CANCELAMENTO_CONFIRMADO: ${OLD_APPT}`)]
    await processIncomingMessage(PARAMS)
    expect(pd.bookOnProdoctor).not.toHaveBeenCalled()
    expect(pd.cancelOnProdoctor).not.toHaveBeenCalled()
    expect(cancelledUpdates(supabase)).toHaveLength(0)
    expect(lastSentMessage()).toBe(MODALITY_REQUIRED_MESSAGE)
  })

  it('ProDoctor não confirmou a teleconsulta: grava, avisa a equipe e não promete o link', async () => {
    pd.bookOnProdoctor.mockResolvedValue({ ok: true, pacienteCodigo: 501, teleconsultaConfirmada: false })
    const supabase = setup()
    state.claudeResponses = [confirm('MODALIDADE: TELECONSULTA', 'EMAIL: nova@example.com')]
    await processIncomingMessage(PARAMS)
    expect(supabase.callsTo('appointments', 'insert')).toHaveLength(1)
    expect(pd.escalateProdoctorFailure).toHaveBeenCalledTimes(1)
    expect(lastSentMessage()).toBe(teleconsultaUnconfirmedMessage(new Date(SLOT).toISOString()))
    expect(lastSentMessage()).not.toMatch(/link/i)
  })

  it('falha do ProDoctor na teleconsulta: mensagem de falha, não a confirmação', async () => {
    pd.bookOnProdoctor.mockResolvedValue({ ok: false, reason: 'needs_team', detail: 'x' })
    setup()
    state.claudeResponses = [confirm('MODALIDADE: TELECONSULTA', 'EMAIL: nova@example.com')]
    await processIncomingMessage(PARAMS)
    expect(lastSentMessage()).toBe(PRODOCTOR_FAILED_MESSAGE)
  })

  it.each([false, undefined])('opção desligada (%s): tudo como antes, mesmo com o marcador', async (enabled) => {
    teleUnit(enabled)
    const supabase = setup()
    state.claudeResponses = [confirm('MODALIDADE: TELECONSULTA', 'EMAIL: nova@example.com')]
    await processIncomingMessage(PARAMS)

    expect(pd.bookOnProdoctor.mock.calls[0][2]).not.toHaveProperty('modalidade')
    expect(insertPayload(supabase)).not.toHaveProperty('modality')
    // E-mail não é coletado nesta unidade: o marcador é ignorado.
    expect(supabase.callsTo('patients', 'update')).toHaveLength(0)
    expect(lastSentMessage()).toBe(`Consulta confirmada! Te espero na ${ADDRESS}.`)
  })
})
