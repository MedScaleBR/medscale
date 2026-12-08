/** Consulta espelhada do ProDoctor: horário, paciente e status só mudam lá. */
export const PRODOCTOR_READONLY_ERROR = 'Esta consulta está no ProDoctor. Altere ou cancele por lá.'

/**
 * Campos que identificam a consulta no ProDoctor (local + médico + data + hora)
 * ou a cancelam. Mexer neles aqui deixaria o espelho fora de sincronia e um
 * cancelamento posterior da Clara poderia atingir outro paciente.
 */
export const PRODOCTOR_LOCKED_FIELDS = ['patient_name', 'patient_phone', 'scheduled_at', 'duration_min', 'status'] as const
