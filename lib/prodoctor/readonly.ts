/** Consulta espelhada do ProDoctor: horário e paciente só mudam lá. */
export const PRODOCTOR_READONLY_ERROR =
  'O horário e o paciente desta consulta vêm do ProDoctor. Para remarcar, cancele e marque de novo.'

/**
 * Campos que identificam a consulta no ProDoctor (local + médico + data + hora).
 * Mexer neles aqui deixaria o espelho fora de sincronia e um cancelamento
 * posterior poderia atingir outro paciente. O status tem regra própria
 * (PRODOCTOR_PANEL_STATUSES): cancelar é pelo DELETE, que desmarca lá.
 */
export const PRODOCTOR_LOCKED_FIELDS = ['patient_name', 'patient_phone', 'scheduled_at', 'duration_min'] as const

/** Presença que a equipe registra na consulta espelho. Fica só na MedScale. */
export const PRODOCTOR_PANEL_STATUSES = ['confirmado', 'realizado', 'no_show'] as const

/** Consulta espelho já cancelada: o horário foi liberado no ProDoctor. */
export const PRODOCTOR_CANCELLED_ERROR = 'Esta consulta já foi cancelada e o horário foi liberado no ProDoctor.'
