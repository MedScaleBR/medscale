import { describe, it, expect, vi, afterEach } from 'vitest'
import { createSupabaseMock } from '../helpers/supabase-mock'
import {
  getProdoctorFreeSlotsByDay,
  isProdoctorSlotFree,
  PRODOCTOR_SLOTS_TTL_MS,
} from '@/lib/prodoctor/slots'
import { ProdoctorUnavailableError } from '@/lib/prodoctor/client'
import type { ProdoctorConnection } from '@/lib/prodoctor/connection'

const NOW = new Date('2026-12-08T12:00:00-03:00')
const conn: ProdoctorConnection = {
  workspaceId: 'w1', enabled: true, apiKey: 'k', apiPassword: 'p',
  localCodigo: 3, usuarioCodigo: 7, particularConvenioCodigo: null,
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const asAdmin = (m: ReturnType<typeof createSupabaseMock>) => m.client as any

function item(data: string, hora: string, over: Record<string, unknown> = {}) {
  return { data, hora, localProDoctor: { codigo: 3, nome: 'L' }, usuario: { codigo: 7 }, ...over }
}

function livres(agendamentos: unknown[]) {
  return vi.spyOn(global, 'fetch').mockImplementation(
    async () => new Response(JSON.stringify({ payload: { agendamentos } }), { status: 200 }),
  )
}

afterEach(() => vi.restoreAllMocks())

describe('getProdoctorFreeSlotsByDay', () => {
  it('agrupa por dia e respeita maxDays', async () => {
    const spy = livres([
      item('10/12/2026', '10:00'), item('09/12/2026', '14:00'), item('09/12/2026', '09:00'),
      item('09/12/2026', '09:00:00'), item('11/12/2026', '08:00'),
    ])
    const r = await getProdoctorFreeSlotsByDay(asAdmin(createSupabaseMock()), conn, NOW, { maxDays: 2, openUntil: null })
    expect(r).toEqual({ '2026-12-09': ['09:00', '14:00'], '2026-12-10': ['10:00'] })
    const body = JSON.parse(String((spy.mock.calls[0][1] as RequestInit).body))
    // Regras da API real (mais estritas que o swagger).
    expect(body.quantidade).toBe(1000)
    expect(body.turnos).toEqual({ manha: true, tarde: true, noite: true })
    expect(body.diasNaSemana).toEqual({
      domingo: true, segunda: true, terca: true, quarta: true, quinta: true, sexta: true, sabado: true,
    })
    expect(body.periodo.dataInicial).toBe('09/12/2026')
    expect(body.usuario).toEqual({ codigo: 7 })
    expect(body.localProDoctor).toEqual({ codigo: 3 })
  })

  it('começa amanhã', async () => {
    livres([item('08/12/2026', '15:00'), item('09/12/2026', '09:00')])
    const r = await getProdoctorFreeSlotsByDay(asAdmin(createSupabaseMock()), conn, NOW, { maxDays: 5, openUntil: null })
    expect(Object.keys(r)).toEqual(['2026-12-09'])
  })

  it('corta em openUntil', async () => {
    const spy = livres([item('09/12/2026', '09:00'), item('11/12/2026', '09:00')])
    const r = await getProdoctorFreeSlotsByDay(asAdmin(createSupabaseMock()), conn, NOW, { maxDays: 5, openUntil: '2026-12-10' })
    expect(Object.keys(r)).toEqual(['2026-12-09'])
    const body = JSON.parse(String((spy.mock.calls[0][1] as RequestInit).body))
    expect(body.periodo.dataFinal).toBe('10/12/2026')
  })

  it('com attendance, só fica o que está nos dois, e o corte de dias vem depois', async () => {
    livres([
      item('10/12/2026', '14:00'), // dia que a MedScale não atende
      item('14/12/2026', '14:20'), item('14/12/2026', '14:40'), item('14/12/2026', '17:00'),
      item('18/12/2026', '08:20'),
    ])
    const r = await getProdoctorFreeSlotsByDay(asAdmin(createSupabaseMock()), conn, NOW, {
      maxDays: 2,
      openUntil: null,
      attendance: { '2026-12-11': ['08:20'], '2026-12-14': ['14:00', '14:40', '15:20'], '2026-12-18': ['08:20', '09:00'] },
    })
    expect(r).toEqual({ '2026-12-14': ['14:40'], '2026-12-18': ['08:20'] })
  })

  it('attendance vazio (sem expediente cadastrado) não oferece nada', async () => {
    livres([item('09/12/2026', '09:00')])
    const r = await getProdoctorFreeSlotsByDay(asAdmin(createSupabaseMock()), conn, NOW, { maxDays: 5, openUntil: null, attendance: {} })
    expect(r).toEqual({})
  })

  it('ignora horários de outro local ou médico', async () => {
    livres([
      item('09/12/2026', '09:00', { localProDoctor: { codigo: 99 } }),
      item('09/12/2026', '10:00', { usuario: { codigo: 99 } }),
      item('09/12/2026', '11:00'),
    ])
    const r = await getProdoctorFreeSlotsByDay(asAdmin(createSupabaseMock()), conn, NOW, { maxDays: 5, openUntil: null })
    expect(r).toEqual({ '2026-12-09': ['11:00'] })
  })

  // Simula a linha prodoctor_connections: o update grava, o select devolve.
  function cacheMock(initial: Record<string, unknown> | null = null) {
    let row = initial
    return createSupabaseMock({
      prodoctor_connections: {
        select: () => ({ data: row }),
        update: (call) => { row = { ...row, ...(call.payload as object) }; return { error: null } },
      },
    })
  }

  it('usa o cache dentro de 2 minutos', async () => {
    const spy = livres([item('09/12/2026', '09:00')])
    const m = cacheMock()
    const opts = { maxDays: 5, openUntil: null }
    const a = await getProdoctorFreeSlotsByDay(asAdmin(m), conn, NOW, opts)
    const b = await getProdoctorFreeSlotsByDay(asAdmin(m), conn, new Date(NOW.getTime() + PRODOCTOR_SLOTS_TTL_MS - 1000), opts)
    expect(spy).toHaveBeenCalledTimes(1)
    expect(b).toEqual(a)
  })

  it('ignora cache vencido', async () => {
    const spy = livres([item('09/12/2026', '09:00')])
    const m = cacheMock()
    const opts = { maxDays: 5, openUntil: null }
    await getProdoctorFreeSlotsByDay(asAdmin(m), conn, NOW, opts)
    await getProdoctorFreeSlotsByDay(asAdmin(m), conn, new Date(NOW.getTime() + PRODOCTOR_SLOTS_TTL_MS + 1000), opts)
    expect(spy).toHaveBeenCalledTimes(2)
  })

  it('falha ao gravar o cache não lança', async () => {
    livres([item('09/12/2026', '09:00')])
    const m = createSupabaseMock({ prodoctor_connections: { update: { error: { message: 'boom' } } } })
    const r = await getProdoctorFreeSlotsByDay(asAdmin(m), conn, NOW, { maxDays: 5, openUntil: null })
    expect(r).toEqual({ '2026-12-09': ['09:00'] })
  })

  it('erro do cliente propaga', async () => {
    vi.spyOn(global, 'fetch').mockResolvedValue(new Response('x', { status: 503 }))
    await expect(
      getProdoctorFreeSlotsByDay(asAdmin(createSupabaseMock()), conn, NOW, { maxDays: 5, openUntil: null }),
    ).rejects.toBeInstanceOf(ProdoctorUnavailableError)
  })
})

describe('isProdoctorSlotFree', () => {
  it('consulta só o dia e não usa cache', async () => {
    const spy = livres([item('09/12/2026', '14:00')])
    const start = new Date('2026-12-09T14:00:00-03:00')
    expect(await isProdoctorSlotFree(conn, start)).toBe(true)
    expect(await isProdoctorSlotFree(conn, new Date('2026-12-09T15:00:00-03:00'))).toBe(false)
    const body = JSON.parse(String((spy.mock.calls[0][1] as RequestInit).body))
    expect(body.periodo).toEqual({ dataInicial: '09/12/2026', dataFinal: '09/12/2026' })
    expect(spy).toHaveBeenCalledTimes(2)
  })
})
