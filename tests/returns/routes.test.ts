import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { createSupabaseMock, type SupabaseMock, type SupabaseMockConfig } from '../helpers/supabase-mock'

const g = vi.hoisted(() => ({ db: null as unknown as SupabaseMock, modules: ['return_reminders'] as string[], state: vi.fn(), search: vi.fn(), day: vi.fn() }))
vi.mock('@/lib/supabase/server', () => ({ createAdminClient: () => g.db.client, createClient: async () => g.db.client }))
vi.mock('@/lib/session/api', async () => ({
  requireWorkspaceSession: async () => ({ session: { userId: 'u1', accountId: 'a1', workspaceId: 'w1', role: 'member', modules: g.modules } }),
  requireModule: (s: { modules: string[] }, m: string) => (s.modules.includes(m) ? null : Response.json({}, { status: 403 })),
}))
vi.mock('@/lib/prodoctor/connection', () => ({ getProdoctorUnitState: g.state }))
vi.mock('@/lib/prodoctor/agenda', () => ({ listProdoctorDay: g.day }))
vi.mock('@/lib/prodoctor/returns', () => ({ searchProdoctorPatientsByName: g.search, getProdoctorPatientContact: vi.fn() }))
import { POST } from '@/app/api/returns/route'
import { DELETE } from '@/app/api/returns/[id]/route'
import { GET } from '@/app/api/returns/patients/route'

const due = new Date(Date.now() + 90 * 86_400_000).toISOString().slice(0, 10)
const valid = { patient_name: ' Maria  Silva ', patient_phone: '(11) 98888-7777', prodoctor_codigo: 55, due_date: due, consent: true }
const setup = (c: SupabaseMockConfig = {}) => { g.db = createSupabaseMock({ return_reminders: { update: { data: [] }, insert: { data: { id: 'r1' } } }, ...c }) }
const post = (body: unknown) => POST(new NextRequest('https://app.test/api/returns', { method: 'POST', body: JSON.stringify(body) }))
const get = (qs = '') => GET(new NextRequest(`https://app.test/api/returns/patients${qs}`))

beforeEach(() => { g.modules = ['return_reminders']; setup(); g.state.mockReset().mockResolvedValue({ kind: 'off' }) })

describe('registrar retorno', () => {
  it('grava na unidade da sessão, com quem registrou e quando aceitou', async () => {
    expect((await post({ ...valid, workspace_id: 'outra', reason: 'exame' })).status).toBe(201)
    const row = g.db.callsTo('return_reminders', 'insert')[0].payload as Record<string, unknown>
    expect(row).toMatchObject({
      workspace_id: 'w1', account_id: 'a1', patient_name: 'Maria Silva', patient_phone: '5511988887777',
      phone_key: '551188887777', prodoctor_paciente_codigo: 55, consent: true, created_by: 'u1',
    })
    expect(row.consent_at).toBeTruthy()
    expect(JSON.stringify(row)).not.toContain('exame')
  })
  it('aceite só com true explícito', async () => {
    await post({ ...valid, consent: 'sim' })
    expect(g.db.callsTo('return_reminders', 'insert')[0].payload).toMatchObject({ consent: false, consent_at: null })
  })
  it.each([[{ patient_name: '' }], [{ patient_phone: '123' }], [{ due_date: '2020-01-01' }], [{ prodoctor_codigo: 'x' }]])('recusa %j', async (o) => {
    expect((await post({ ...valid, ...o })).status).toBe(400)
    expect(g.db.calls).toHaveLength(0)
  })
  it('quem pediu para não receber: só entra sem o aceite', async () => {
    setup({ return_reminder_opt_outs: { select: { data: { phone_key: 'x' } } } })
    expect((await post(valid)).status).toBe(409)
    expect((await post({ ...valid, consent: false })).status).toBe(201)
  })
  it('se o novo não grava, o anterior volta', async () => {
    setup({ return_reminders: { update: { data: [{ id: 'old' }] }, insert: { error: { message: 'x' } } } })
    expect((await post(valid)).status).toBe(500)
    expect(g.db.callsTo('return_reminders', 'update')[1]).toMatchObject({ payload: { status: 'pending' } })
  })
  it('sem o módulo: 403', async () => {
    g.modules = []
    expect((await post(valid)).status).toBe(403)
    expect((await get()).status).toBe(403)
  })
  it('encerrar é restrito à unidade da sessão', async () => {
    const res = await DELETE(new NextRequest('https://app.test/x', { method: 'DELETE' }), { params: Promise.resolve({ id: 'r9' }) })
    expect(res.status).toBe(404)
    expect(g.db.callsTo('return_reminders', 'update')[0].filters).toContainEqual(['eq', 'workspace_id', 'w1'])
  })
})

describe('pacientes para escolher', () => {
  it('ProDoctor: hoje e busca, sem gravar nada', async () => {
    g.state.mockResolvedValue({ kind: 'on', conn: {} })
    g.day.mockResolvedValue([{ startsAt: '2026-12-28T13:00:00Z', pacienteCodigo: 55, pacienteNome: 'Maria' }, { startsAt: '2026-12-28T14:00:00Z', pacienteCodigo: null, pacienteNome: 'Vago' }])
    expect((await (await get()).json()).patients).toEqual([{ name: 'Maria', phone: null, prodoctor_codigo: 55, detail: '10:00' }])
    g.search.mockResolvedValue([{ codigo: 9, nome: 'Ana', birthDate: '1980-02-01' }])
    expect((await (await get('?q=ana')).json()).patients[0].detail).toBe('nasc. 01/02/1980')
    expect(g.db.calls).toHaveLength(0)
  })
  it('ProDoctor inacessível é erro, nunca cai no cadastro do MedScale', async () => {
    g.state.mockResolvedValue({ kind: 'unavailable' })
    expect((await get('?q=ana')).status).toBe(502)
  })
  it('sem ProDoctor busca só na account', async () => {
    setup({ patients: { select: { data: [{ full_name: 'Ana', phone: '5511', birth_date: null }] } } })
    expect((await (await get('?q=an%25')).json()).patients).toHaveLength(1)
    const filters = g.db.callsTo('patients')[0].filters
    expect(filters).toContainEqual(['eq', 'account_id', 'a1'])
    expect(filters).toContainEqual(['ilike', 'full_name', '%an\\%%'])
  })
})
