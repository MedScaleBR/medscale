// Regras de exibição das consultas importadas do ProDoctor na /agenda.
// Módulo puro, sem imports de servidor: roda no cliente e no servidor.

export interface ProdoctorAgendaEventView {
  id: string
  workspace_id: string
  starts_at: string
  paciente_codigo: number | null
  paciente_nome: string
}

export interface ProdoctorSyncInfo {
  workspaceId: string
  syncedAt: string | null
}

interface MirrorLike {
  workspace_id: string | null
  scheduled_at: string
  status: string
  prodoctor_paciente_codigo: number | null
}

/** Sem duração na API: o bloco usa 30 minutos só para ocupar espaço na grade. */
export const PRODOCTOR_EVENT_PLACEHOLDER_MIN = 30
export const PRODOCTOR_AGENDA_RANGE_DAYS = 30
export const PRODOCTOR_STALE_MS = 60 * 60 * 1000
export const PRODOCTOR_EVENT_LEGEND = 'Marcada no ProDoctor'
export const PRODOCTOR_EVENT_READONLY_TEXT = 'Marcada no ProDoctor. Para alterar, use o ProDoctor.'
export const PRODOCTOR_RANGE_NOTICE = `Consultas do ProDoctor aparecem até ${PRODOCTOR_AGENDA_RANGE_DAYS} dias à frente.`

/**
 * Esconde a importada que já é um espelho da MedScale (não cancelado): mesma
 * unidade, mesmo horário e mesmo código de paciente. Roda na leitura, com as
 * consultas atuais, porque a Clara pode ter acabado de marcar.
 */
export function hideMirroredEvents<T extends ProdoctorAgendaEventView>(events: T[], appointments: MirrorLike[]): T[] {
  const mirrors = new Set(
    appointments
      .filter((a) => a.status !== 'cancelado' && a.prodoctor_paciente_codigo != null && a.workspace_id)
      .map((a) => `${a.workspace_id}|${new Date(a.scheduled_at).getTime()}|${a.prodoctor_paciente_codigo}`),
  )
  return events.filter(
    (e) =>
      e.paciente_codigo == null ||
      !mirrors.has(`${e.workspace_id}|${new Date(e.starts_at).getTime()}|${e.paciente_codigo}`),
  )
}

/** 'HH:mm' de um instante em São Paulo. */
export function saoPauloTime(iso: string): string {
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(iso))
}

/** Linha de status de uma unidade sincronizada. stale = mais de 1 h sem atualizar. */
export function prodoctorSyncLine(
  syncedAt: string | null,
  now: Date,
): { stale: boolean; text: string } {
  if (!syncedAt) return { stale: true, text: 'A agenda do ProDoctor ainda não foi atualizada. Confira por lá.' }
  const time = saoPauloTime(syncedAt)
  if (now.getTime() - new Date(syncedAt).getTime() > PRODOCTOR_STALE_MS) {
    return { stale: true, text: `A agenda do ProDoctor está desatualizada desde ${time}. Confira por lá.` }
  }
  return { stale: false, text: `ProDoctor atualizado às ${time}` }
}

/** O período exibido passa do alcance da importação (hoje + 30 dias)? */
export function beyondProdoctorRange(rangeEnd: Date, now: Date): boolean {
  return rangeEnd.getTime() > now.getTime() + (PRODOCTOR_AGENDA_RANGE_DAYS + 1) * 24 * 3600 * 1000
}
