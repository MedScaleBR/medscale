import { NextRequest, NextResponse } from 'next/server'
import { listProdoctorDay } from '@/lib/prodoctor/agenda'
import { prodoctorErrorText } from '@/lib/prodoctor/client'
import { getProdoctorUnitState } from '@/lib/prodoctor/connection'
import { getProdoctorPatientContact, searchProdoctorPatientsByName } from '@/lib/prodoctor/returns'
import { saoPauloDay } from '@/lib/returns/config'
import { requireModule, requireWorkspaceSession } from '@/lib/session/api'
import { createAdminClient, createClient } from '@/lib/supabase/server'
import { addDaysToDate } from '@/lib/scheduling/recurrence'

export interface ReturnPatientOption {
  name: string
  /** null no ProDoctor: o telefone vem ao escolher o paciente (?codigo=). */
  phone: string | null
  prodoctor_codigo: number | null
  /** Horário de hoje ou data de nascimento, para distinguir homônimos. */
  detail: string | null
}

const time = (iso: string) =>
  new Date(iso).toLocaleTimeString('pt-BR', { timeZone: 'America/Sao_Paulo', hour: '2-digit', minute: '2-digit' })
const birth = (date: string | null) => (date ? `nasc. ${date.split('-').reverse().join('/')}` : null)

// Sem parâmetro: pacientes de hoje. ?q=: busca por nome. ?codigo=: telefone de
// um paciente do ProDoctor. Nada daqui é gravado.
export async function GET(req: NextRequest) {
  const result = await requireWorkspaceSession(req)
  if ('error' in result) return result.error
  const { session } = result
  const moduleCheck = requireModule(session, 'return_reminders')
  if (moduleCheck) return moduleCheck

  const q = (req.nextUrl.searchParams.get('q') ?? '').trim()
  const codigo = req.nextUrl.searchParams.get('codigo')
  if (q && q.length < 3) return NextResponse.json({ error: 'Digite pelo menos 3 letras.' }, { status: 400 })

  const state = await getProdoctorUnitState(createAdminClient(), session.workspaceId)
  if (state.kind === 'unavailable') {
    return NextResponse.json({ error: 'Não foi possível acessar o ProDoctor desta unidade.' }, { status: 502 })
  }

  if (state.kind === 'on') {
    try {
      if (codigo !== null) {
        if (!/^[1-9]\d{0,9}$/.test(codigo)) return NextResponse.json({ error: 'Código inválido.' }, { status: 400 })
        const contact = await getProdoctorPatientContact(state.conn, Number(codigo))
        return NextResponse.json({ name: contact.nome, phone: contact.phone, blocked: contact.blocked })
      }
      if (q) {
        const found = await searchProdoctorPatientsByName(state.conn, q)
        return NextResponse.json({
          source: 'prodoctor',
          patients: found.map((p): ReturnPatientOption => ({ name: p.nome, phone: null, prodoctor_codigo: p.codigo, detail: birth(p.birthDate) })),
        })
      }
      const day = await listProdoctorDay(state.conn, saoPauloDay(new Date()))
      return NextResponse.json({
        source: 'prodoctor',
        patients: day
          .filter((i) => i.pacienteCodigo !== null)
          .map((i): ReturnPatientOption => ({ name: i.pacienteNome, phone: null, prodoctor_codigo: i.pacienteCodigo, detail: time(i.startsAt) })),
      })
    } catch (err) {
      return NextResponse.json({ error: prodoctorErrorText(err) }, { status: 502 })
    }
  }

  // Clínica sem ProDoctor: cadastro e agenda do MedScale, sob a RLS do usuário.
  const supabase = await createClient()
  if (q) {
    const { data, error } = await supabase
      .from('patients')
      .select('full_name, phone, birth_date')
      .eq('account_id', session.accountId)
      .ilike('full_name', `%${q.replace(/[\\%_]/g, '\\$&')}%`)
      .order('full_name')
      .limit(20)
    if (error) return NextResponse.json({ error: 'Não foi possível buscar os pacientes.' }, { status: 500 })
    return NextResponse.json({
      source: 'medscale',
      patients: (data ?? []).map((p): ReturnPatientOption => ({ name: p.full_name, phone: p.phone, prodoctor_codigo: null, detail: birth(p.birth_date) })),
    })
  }
  const today = saoPauloDay(new Date())
  const { data, error } = await supabase
    .from('appointments')
    .select('patient_name, patient_phone, scheduled_at')
    .eq('workspace_id', session.workspaceId)
    .gte('scheduled_at', `${today}T00:00:00-03:00`)
    .lt('scheduled_at', `${addDaysToDate(today, 1)}T00:00:00-03:00`)
    .in('status', ['agendado', 'confirmado', 'realizado'])
    .order('scheduled_at')
  if (error) return NextResponse.json({ error: 'Não foi possível carregar os pacientes de hoje.' }, { status: 500 })
  return NextResponse.json({
    source: 'medscale',
    patients: (data ?? []).map((a): ReturnPatientOption => ({ name: a.patient_name, phone: a.patient_phone, prodoctor_codigo: null, detail: time(a.scheduled_at) })),
  })
}
