import type { AppointmentModality, AppointmentSource, AppointmentStatus, AppointmentType } from '@/types/database'
import type { RevenueForecast } from '@/lib/revenue/forecast'

export interface TodayAgendaItem {
  id: string
  patient_name: string
  patient_phone: string
  scheduled_at: string
  type: AppointmentType | null
  source: AppointmentSource
  status: AppointmentStatus
  modality?: AppointmentModality | null
}

export interface TrafficChannelStats {
  spend: number
  leads: number
  clicks: number
}

export interface PendingConfirmationItem {
  id: string
  patient_name: string
  scheduled_at: string
  workspace_id: string
}

export interface WorkspaceBreakdown {
  workspaceId: string
  appointments: number
  revenue: number
}

export interface DashboardStats {
  revenueForecast: RevenueForecast | null
  appointments: { total: number; bot: number; manual: number }
  // Ciclo de receita: projected = tudo não-cancelado; realized = consultas que
  // aconteceram; received = pagamento confirmado. `confirmed` e `total` são
  // mantidos (= received / projected) por compatibilidade.
  revenue: { total: number; confirmed: number; projected: number; realized: number; received: number }
  noShow: { rate: number; total: number }
  pendingConfirmations: PendingConfirmationItem[] | null
  todayAgenda: TodayAgendaItem[]
  traffic: Record<string, TrafficChannelStats>
  byWorkspace: WorkspaceBreakdown[]
}
