import { createClient } from '@/lib/supabase/server'
import { resolveActiveSession } from '@/lib/session/server'
import { ReturnsClient } from '@/components/returns/ReturnsClient'
import { saoPauloDay, type ReturnView } from '@/lib/returns/config'

export default async function RetornosPage() {
  const session = await resolveActiveSession()
  if (!session || !session.userModules.includes('return_reminders')) return null

  const supabase = await createClient()
  const { data, error } = await supabase
    .from('return_reminders')
    .select('id, patient_name, patient_phone, due_date, send_from, consent, status, hold_reason, return_reminder_sends(attempt, status, sent_at)')
    .eq('workspace_id', session.workspaceId)
    .in('status', ['pending', 'opted_out'])
    .order('due_date')
    .limit(500)
  const reminders = ((data ?? []) as unknown as (Omit<ReturnView, 'sends'> & { return_reminder_sends: ReturnView['sends'] | null })[])
    .map(({ return_reminder_sends, ...r }): ReturnView => ({ ...r, sends: return_reminder_sends ?? [] }))

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-medium text-gray-900">Retornos</h1>
        <p className="text-sm text-gray-400">
          Registre quando o paciente deve voltar. Perto da data, a Clara avisa quem aceitou pelo WhatsApp.
        </p>
      </div>
      {error ? (
        <p role="alert" className="text-sm text-red-600">Não foi possível carregar os retornos. Atualize a página.</p>
      ) : (
        <ReturnsClient key={session.workspaceId} initialReminders={reminders} today={saoPauloDay(new Date())} />
      )}
    </div>
  )
}
