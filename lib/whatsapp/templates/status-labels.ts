import type { WhatsAppTemplateStatus } from '@/types/database'

// Como o status de um template aparece para a clínica (Configurações, /locais).
// Problema no texto é nosso, não do cliente: a mensagem só diz que a equipe
// foi avisada. Puro, sem dependência de servidor — usado em client components.

export type TemplateTone = 'ok' | 'wait' | 'problem' | 'reconnect'

export function clientTemplateStatus(status: WhatsAppTemplateStatus | null | undefined): { text: string; tone: TemplateTone } {
  switch (status) {
    case 'approved':
      return { text: 'Ativo', tone: 'ok' }
    case 'pending':
      return { text: 'Em aprovação pela Meta', tone: 'wait' }
    case 'no_permission':
      return { text: 'Reconecte o WhatsApp para liberar esta função', tone: 'reconnect' }
    case 'rejected':
    case 'paused':
    case 'disabled':
    case 'divergent':
    case 'error':
      return { text: 'Com problema — a equipe MedScale foi avisada', tone: 'problem' }
    default:
      // missing ou sem linha ainda: o provisionamento ainda não rodou.
      return { text: 'Sendo preparado', tone: 'wait' }
  }
}

/** Status que pedem ação de alguém da MedScale (filtro do /admin). */
export const PROBLEM_STATUSES: WhatsAppTemplateStatus[] = [
  'rejected',
  'paused',
  'disabled',
  'divergent',
  'no_permission',
  'error',
  'missing',
]

export const ADMIN_STATUS_LABEL: Record<WhatsAppTemplateStatus, string> = {
  missing: 'Não existe na WABA',
  pending: 'Em aprovação',
  approved: 'Aprovado',
  rejected: 'Rejeitado',
  paused: 'Pausado',
  disabled: 'Desativado',
  divergent: 'Texto diferente do registro',
  no_permission: 'Token sem permissão',
  error: 'Erro',
}

export const TONE_CLASS: Record<TemplateTone, string> = {
  ok: 'bg-green-50 text-green-700',
  wait: 'bg-amber-50 text-amber-800',
  problem: 'bg-red-50 text-red-600',
  reconnect: 'bg-red-50 text-red-600',
}
