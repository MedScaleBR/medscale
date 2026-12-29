// Tipos manuais espelhando supabase/schema.sql.
// Substitua por `npx supabase gen types typescript --project-id <ID> > types/database.ts`
// assim que o projeto Supabase estiver criado, para manter isto sincronizado.

export type AccountPlan = 'essencial' | 'avancado' | 'premium'
export type MembershipRole = 'owner' | 'admin' | 'member'
export type SalesStage = 'novo' | 'em_conversa' | 'demo_marcada' | 'fechou' | 'perdido'
export type SalesMessageDirection = 'in' | 'out'
export type SalesMessageType = 'text' | 'image' | 'audio' | 'video' | 'document' | 'template' | 'outro'
export type SalesMessageStatus = 'recebida' | 'enviando' | 'enviada' | 'entregue' | 'lida' | 'falhou'
export type MembershipStatus = 'pending' | 'active' | 'suspended'
export type AppointmentType = 'consulta' | 'retorno' | 'avaliacao' | 'procedimento' | 'outro'
export type AppointmentSource = 'bot' | 'manual' | 'importado'
export type AppointmentStatus =
  | 'agendado'
  | 'confirmado'
  | 'realizado'
  | 'cancelado'
  | 'no_show'
  | 'pendente_confirmacao_externa'
// Agendamento terceirizado: aguardando a clínica parceira confirmar o horário.
export const PENDING_EXTERNAL_STATUS = 'pendente_confirmacao_externa' as const
export type ConversationStatus = 'open' | 'resolved' | 'handoff'
export type MessageRole = 'user' | 'assistant' | 'system'
export type AvailabilityExceptionType = 'blocked' | 'extra'
export type WaitlistStatus = 'waiting' | 'scheduled' | 'cancelled' | 'expired'
export type RevenueStatus = 'previsto' | 'confirmado' | 'cancelado'
// Ciclo de receita automático (ver prompts/CICLO_RECEITA_COMO_FUNCIONA.md).
export type RevenuePaymentStatus = 'pending' | 'realized' | 'paid' | 'cancelled' | 'refunded'
export type RevenuePaymentMethod =
  | 'pix'
  | 'cartao_credito'
  | 'cartao_debito'
  | 'dinheiro'
  | 'transferencia'
  | 'outro'
export type RevenueSource = 'bot' | 'manual' | 'whatsapp_agent'
export type AdChannel = 'instagram' | 'google' | 'facebook' | 'tiktok' | 'outro'
export type AdCampaignSource = 'manual' | 'meta_sync'
export type NumberSource = 'own' | 'medscale'
// Origem de um custo variável da MedScale (ver supabase/migration_costs.sql).
export type CostProvider =
  | 'claude_agendamento'
  // Simulador da Clara (/admin): chamada real, separada do custo de atendimento.
  | 'claude_simulador'
  | 'claude_financeiro'
  | 'claude_soap'
  | 'whisper'
  | 'whatsapp_conversation'
export type OnboardingStep =
  | 'pending'
  | 'meta_app_created'
  | 'number_added'
  | 'webhook_set'
  | 'verified'
  | 'provisioning'
  | 'active'
export type HandoffTriggerReason =
  | 'user_request'
  | 'bot_uncertain'
  | 'max_turns'
  | 'out_of_hours'
  | 'injection_suspected'
  | 'clinica_externa_ambiguo'
  | 'clinica_externa_negacao'
  | 'clinica_externa_timeout'
  | 'cancelamento_terceirizado'
  | 'clinica_externa_falha_envio'
  | 'clinica_externa_config'
  // Unidade com agenda externa: a Clara coletou os dados e a equipe confirma.
  | 'external_scheduling'
  // ProDoctor: falha ao ler ou gravar na agenda oficial; a equipe assume.
  | 'prodoctor_falha'
export type PatientSex = 'feminino' | 'masculino'
export type SchedulingMode = 'internal' | 'external'
export type AppointmentModality = 'presencial' | 'teleconsulta'
export type IntakeField =
  | 'full_name'
  | 'birth_date'
  | 'sex'
  | 'insurance'
  | 'insurance_card_photo'
  | 'cpf'
  | 'email'
  | 'reason'
  | 'preference'
// handoff_logs.summary — só as chaves dos campos que a unidade coleta.
export interface ExternalRequestSummary {
  workspace_id: string
  phone: string
  full_name?: string
  birth_date?: string // AAAA-MM-DD
  insurance?: { convenio_id: string; name: string; card_number: string | null }
  particular?: boolean
  // Só quando a unidade pede a foto e o paciente não é particular.
  insurance_card_photo?: 'sent' | 'missing'
  cpf?: string
  email?: string
  reason?: string
  preference?: string
}
export type ClinicConfirmationDirection = 'outbound' | 'inbound'
export type ClinicConfirmationClassification = 'confirmacao' | 'negacao' | 'ambiguo'
export type TranscriptionStatus =
  | 'pending'
  | 'transcribing'
  | 'transcribed'
  | 'generating'
  | 'draft_ready'
  | 'signed'
  | 'error'
export type TranscriptionSource = 'system' | 'whatsapp'
export type BillingType = 'particular' | 'convenio'
export type TissGuideType = 'consulta' | 'sp_sadt'
export type TissGuideStatus = 'draft' | 'ready' | 'batched' | 'sent' | 'cancelled'
export type TissBatchStatus = 'generated' | 'sent' | 'error'
export type TissAuthorizationType = 'sp_sadt_request' | 'hospitalization_request' | 'opme_request'
export type TissAuthorizationStatus =
  | 'draft' | 'ready' | 'sent' | 'under_review' | 'pending_info'
  | 'authorized' | 'partially_authorized' | 'denied' | 'cancelled'
export type TissAuthorizationItemKind = 'procedure' | 'opme'
export type TissAuthorizationEventType =
  | 'created' | 'updated' | 'items_changed' | 'refreshed' | 'ready'
  | 'sent' | 'response_recorded' | 'cancelled' | 'xml_generated'
export type AccountNoteType = 'note' | 'call' | 'email' | 'meeting'
export type AccountTaskStatus = 'todo' | 'doing' | 'done'
export type AccountTaskSourceType = 'cost_alert' | 'feedback'
export type FeedbackStatus = 'new' | 'reviewed'
export type FinanceEntryType = 'pf' | 'pj'

// Módulos controláveis por account/membership. dashboard, patients e
// settings são sempre tratados como ativos pelo app (ver lib/session/server.ts).
export type ModuleSlug =
  | 'dashboard'
  | 'agenda'
  | 'conversations'
  | 'locations'
  | 'schedule'
  | 'waitlist'
  | 'return_reminders'
  | 'campaigns'
  | 'patients'
  | 'settings'
  | 'transcriptions'
  | 'finance'
  | 'revenue_cycle'
  | 'billing'

export interface Database {
  public: {
    Tables: {
      accounts: {
        Row: {
          id: string
          name: string
          slug: string
          plan: AccountPlan
          is_active: boolean
          modules: ModuleSlug[]
          max_workspaces: number
          max_members: number
          billing_email: string | null
          billing_ref: string | null
          created_by: string | null
          created_at: string
          updated_at: string
        }
        Insert: Partial<Database['public']['Tables']['accounts']['Row']> & { name: string; slug: string }
        Update: Partial<Database['public']['Tables']['accounts']['Row']>
        Relationships: []
      }
      workspaces: {
        Row: {
          id: string
          account_id: string
          name: string
          slug: string
          address: string | null
          city: string | null
          state: string | null
          zip_code: string | null
          // Campos exibidos pela Clara que variam por unidade (a config do bot
          // é única por account — ver bot_config).
          business_hours: string | null
          directions_parking: string | null
          contact_info: string | null
          consultation_price_from: number | null // abandonado: o app não lê nem grava (ver spec 2026-10-02-clara-config-split)
          handoff_number: string | null
          // Calendário Google desta unidade dentro da conexão única da account
          // (google_tokens é por account). null = calendário "primary".
          gcal_calendar_id: string | null
          // Agendamento terceirizado: só vale com os dois preenchidos. Telefone
          // só dígitos com DDI (5571999990000).
          is_outsourced: boolean
          external_clinic_phone: string | null
          // Clara por unidade (ver lib/bot/unit-settings.ts). Editável só pela
          // equipe MedScale — trigger protect_workspace_bot_settings.
          scheduling_mode: SchedulingMode
          intake_fields: IntakeField[]
          bot_instructions: string | null
          bot_settings_updated_by: string | null
          bot_settings_updated_at: string | null
          // Modelo de onde a configuração foi copiada (só referência; ver bot_presets).
          bot_preset_id: string | null
          // Atende particular nesta unidade (Clara e Agenda respeitam).
          accepts_private: boolean
          // Quem recebe por e-mail as solicitações de agendamento (máx. 5). Só MedScale altera.
          notification_emails: string[]
          // Último dia (AAAA-MM-DD) em que a Clara oferece horário. null = sem limite.
          booking_open_until: string | null
          cnes: string | null
          cnpj: string | null
          legal_name: string | null
          is_active: boolean
          is_default: boolean
          display_order: number
          created_at: string
          updated_at: string
        }
        Insert: Partial<Database['public']['Tables']['workspaces']['Row']> & { account_id: string; name: string; slug: string }
        Update: Partial<Database['public']['Tables']['workspaces']['Row']>
        Relationships: [
          {
            foreignKeyName: 'workspaces_account_id_fkey'
            columns: ['account_id']
            referencedRelation: 'accounts'
            referencedColumns: ['id']
          },
        ]
      }
      memberships: {
        Row: {
          id: string
          account_id: string
          user_id: string
          role: MembershipRole
          module_overrides: ModuleSlug[] | null
          workspace_ids: string[] | null
          invited_by: string | null
          invited_at: string
          accepted_at: string | null
          status: MembershipStatus
          handoff_push_enabled: boolean
        }
        Insert: Partial<Database['public']['Tables']['memberships']['Row']> & { account_id: string; user_id: string }
        Update: Partial<Database['public']['Tables']['memberships']['Row']>
        Relationships: [
          {
            foreignKeyName: 'memberships_account_id_fkey'
            columns: ['account_id']
            referencedRelation: 'accounts'
            referencedColumns: ['id']
          },
        ]
      }
      invites: {
        Row: {
          id: string
          account_id: string
          email: string
          role: MembershipRole
          token: string
          invited_by: string | null
          expires_at: string
          accepted_at: string | null
          created_at: string
        }
        Insert: Partial<Database['public']['Tables']['invites']['Row']> & { account_id: string; email: string }
        Update: Partial<Database['public']['Tables']['invites']['Row']>
        Relationships: [
          {
            foreignKeyName: 'invites_account_id_fkey'
            columns: ['account_id']
            referencedRelation: 'accounts'
            referencedColumns: ['id']
          },
        ]
      }
      medscale_admins: {
        Row: { user_id: string; created_at: string }
        Insert: { user_id: string; created_at?: string }
        Update: Partial<{ user_id: string; created_at: string }>
        Relationships: []
      }
      account_notes: {
        Row: {
          id: string
          account_id: string
          type: AccountNoteType
          body: string
          created_by: string | null
          created_at: string
          updated_at: string
        }
        Insert: Partial<Database['public']['Tables']['account_notes']['Row']> & { account_id: string; body: string }
        Update: Partial<Database['public']['Tables']['account_notes']['Row']>
        Relationships: [
          {
            foreignKeyName: 'account_notes_account_id_fkey'
            columns: ['account_id']
            referencedRelation: 'accounts'
            referencedColumns: ['id']
          },
        ]
      }
      account_tasks: {
        Row: {
          id: string
          account_id: string | null
          title: string
          description: string | null
          due_date: string | null
          assigned_to: string | null
          status: AccountTaskStatus
          position: number
          source_type: AccountTaskSourceType | null
          source_ref: string | null
          created_by: string | null
          completed_at: string | null
          created_at: string
          updated_at: string
        }
        Insert: Partial<Database['public']['Tables']['account_tasks']['Row']> & { title: string }
        Update: Partial<Database['public']['Tables']['account_tasks']['Row']>
        Relationships: [
          {
            foreignKeyName: 'account_tasks_account_id_fkey'
            columns: ['account_id']
            referencedRelation: 'accounts'
            referencedColumns: ['id']
          },
        ]
      }
      feedback: {
        Row: {
          id: string
          account_id: string | null
          workspace_id: string | null
          user_id: string | null
          message: string
          status: FeedbackStatus
          created_at: string
          updated_at: string
        }
        Insert: Partial<Database['public']['Tables']['feedback']['Row']> & { message: string }
        Update: Partial<Database['public']['Tables']['feedback']['Row']>
        Relationships: [
          {
            foreignKeyName: 'feedback_account_id_fkey'
            columns: ['account_id']
            referencedRelation: 'accounts'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'feedback_workspace_id_fkey'
            columns: ['workspace_id']
            referencedRelation: 'workspaces'
            referencedColumns: ['id']
          },
        ]
      }
      bot_presets: {
        Row: {
          id: string
          name: string
          description: string | null
          scheduling_mode: SchedulingMode
          intake_fields: IntakeField[]
          bot_instructions: string | null
          created_by: string | null
          created_at: string
          updated_at: string
        }
        Insert: Partial<Database['public']['Tables']['bot_presets']['Row']> & { name: string }
        Update: Partial<Database['public']['Tables']['bot_presets']['Row']>
        Relationships: []
      }
      cost_events: {
        Row: {
          id: string
          account_id: string
          workspace_id: string | null
          provider: CostProvider
          model: string | null
          input_tokens: number | null
          output_tokens: number | null
          quantity: number | null
          cost_brl: number
          related_id: string | null
          metadata: Record<string, unknown>
          created_at: string
        }
        Insert: Partial<Database['public']['Tables']['cost_events']['Row']> & {
          account_id: string
          provider: CostProvider
        }
        Update: Partial<Database['public']['Tables']['cost_events']['Row']>
        Relationships: [
          {
            foreignKeyName: 'cost_events_account_id_fkey'
            columns: ['account_id']
            referencedRelation: 'accounts'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'cost_events_workspace_id_fkey'
            columns: ['workspace_id']
            referencedRelation: 'workspaces'
            referencedColumns: ['id']
          },
        ]
      }
      profiles: {
        Row: {
          id: string
          full_name: string
          email: string | null
          avatar_url: string | null
          phone: string | null
          crm: string | null
          rqe: string | null
          crm_uf: string | null
          cbo_code: string | null
          specialty: string | null
          transcription_keywords: string[]
          last_workspace_id: string | null
          feedback_prompt_dismissed_at: string | null
          created_at: string
          updated_at: string
        }
        Insert: Partial<Database['public']['Tables']['profiles']['Row']> & { id: string; full_name: string }
        Update: Partial<Database['public']['Tables']['profiles']['Row']>
        Relationships: [
          {
            foreignKeyName: 'profiles_last_workspace_id_fkey'
            columns: ['last_workspace_id']
            referencedRelation: 'workspaces'
            referencedColumns: ['id']
          },
        ]
      }
      patients: {
        Row: {
          id: string
          account_id: string
          full_name: string
          phone: string
          email: string | null
          birth_date: string | null
          insurance_card_number: string | null
          cpf: string | null // só dígitos
          sex: PatientSex | null // exigido no cadastro do ProDoctor
          notes: string | null
          tags: string[]
          // Nome do perfil do WhatsApp (não é o nome real — ver displayPatientName).
          whatsapp_name: string | null
          created_by: string | null
          created_at: string
        }
        Insert: Partial<Database['public']['Tables']['patients']['Row']> & {
          account_id: string
          full_name: string
          phone: string
        }
        Update: Partial<Database['public']['Tables']['patients']['Row']>
        Relationships: [
          {
            foreignKeyName: 'patients_account_id_fkey'
            columns: ['account_id']
            referencedRelation: 'accounts'
            referencedColumns: ['id']
          },
        ]
      }
      health_insurers: {
        Row: {
          id: string
          account_id: string
          name: string
          ans_registry: string | null
          provider_code: string | null
          tiss_version: string
          default_consult_guide: TissGuideType
          batch_weekdays: number[]
          batch_hour: number
          max_guides_per_batch: number
          next_guide_number: number
          next_batch_number: number
          is_active: boolean
          created_at: string
          updated_at: string
        }
        Insert: Partial<Database['public']['Tables']['health_insurers']['Row']> & {
          account_id: string
          name: string
        }
        Update: Partial<Database['public']['Tables']['health_insurers']['Row']>
        Relationships: [
          {
            foreignKeyName: 'health_insurers_account_id_fkey'
            columns: ['account_id']
            referencedRelation: 'accounts'
            referencedColumns: ['id']
          },
        ]
      }
      // Convênios aceitos por unidade (Clara e Agenda só oferecem estes).
      health_insurer_workspaces: {
        Row: {
          insurer_id: string
          workspace_id: string
          account_id: string
          created_at: string
        }
        Insert: Partial<Database['public']['Tables']['health_insurer_workspaces']['Row']> & {
          insurer_id: string
          workspace_id: string
          account_id: string
        }
        Update: Partial<Database['public']['Tables']['health_insurer_workspaces']['Row']>
        Relationships: [
          {
            foreignKeyName: 'health_insurer_workspaces_insurer_id_fkey'
            columns: ['insurer_id']
            referencedRelation: 'health_insurers'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'health_insurer_workspaces_workspace_id_fkey'
            columns: ['workspace_id']
            referencedRelation: 'workspaces'
            referencedColumns: ['id']
          },
        ]
      }
      // Anexos de conversa (foto da carteirinha). Arquivo no bucket privado
      // 'insurance-cards'; storage_path nunca vai ao client.
      conversation_attachments: {
        Row: {
          id: string
          account_id: string
          workspace_id: string | null
          conversation_id: string
          kind: 'insurance_card'
          storage_path: string
          mime_type: string
          size_bytes: number
          whatsapp_media_id: string | null
          created_at: string
          deleted_at: string | null
        }
        Insert: Partial<Database['public']['Tables']['conversation_attachments']['Row']> & {
          account_id: string
          conversation_id: string
          kind: 'insurance_card'
          storage_path: string
          mime_type: string
          size_bytes: number
        }
        Update: Partial<Database['public']['Tables']['conversation_attachments']['Row']>
        Relationships: []
      }
      insurer_procedures: {
        Row: {
          id: string
          insurer_id: string
          account_id: string
          tuss_code: string
          description: string
          price_cents: number
          guide_type: TissGuideType
          is_active: boolean
        }
        Insert: Partial<Database['public']['Tables']['insurer_procedures']['Row']> & {
          insurer_id: string
          account_id: string
          tuss_code: string
          description: string
          price_cents: number
          guide_type: TissGuideType
        }
        Update: Partial<Database['public']['Tables']['insurer_procedures']['Row']>
        Relationships: [
          {
            foreignKeyName: 'insurer_procedures_insurer_id_fkey'
            columns: ['insurer_id']
            referencedRelation: 'health_insurers'
            referencedColumns: ['id']
          },
        ]
      }
      patient_insurances: {
        Row: {
          id: string
          account_id: string
          patient_id: string
          insurer_id: string
          card_number: string
          plan_name: string | null
          valid_until: string | null
          is_primary: boolean
          created_at: string
          updated_at: string
        }
        Insert: Partial<Database['public']['Tables']['patient_insurances']['Row']> & {
          account_id: string
          patient_id: string
          insurer_id: string
          card_number: string
        }
        Update: Partial<Database['public']['Tables']['patient_insurances']['Row']>
        Relationships: [
          {
            foreignKeyName: 'patient_insurances_insurer_id_fkey'
            columns: ['insurer_id']
            referencedRelation: 'health_insurers'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'patient_insurances_patient_id_fkey'
            columns: ['patient_id']
            referencedRelation: 'patients'
            referencedColumns: ['id']
          },
        ]
      }
      tiss_batches: {
        Row: {
          id: string
          account_id: string
          insurer_id: string
          batch_number: number
          tiss_version: string
          guide_type: TissGuideType
          status: TissBatchStatus
          xml_path: string | null
          hash_md5: string | null
          guide_count: number
          total_cents: number
          error_message: string | null
          created_by: string | null
          sent_at: string | null
          sent_by: string | null
          created_at: string
        }
        Insert: Partial<Database['public']['Tables']['tiss_batches']['Row']> & {
          account_id: string
          insurer_id: string
          batch_number: number
          tiss_version: string
          guide_type: TissGuideType
        }
        Update: Partial<Database['public']['Tables']['tiss_batches']['Row']>
        Relationships: [
          {
            foreignKeyName: 'tiss_batches_insurer_id_fkey'
            columns: ['insurer_id']
            referencedRelation: 'health_insurers'
            referencedColumns: ['id']
          },
        ]
      }
      tiss_guides: {
        Row: {
          id: string
          account_id: string
          workspace_id: string
          appointment_id: string
          insurer_id: string
          batch_id: string | null
          guide_type: TissGuideType
          provider_guide_number: string
          status: TissGuideStatus
          payload: unknown
          missing_fields: string[]
          total_cents: number
          service_date: string
          created_at: string
          updated_at: string
        }
        Insert: Partial<Database['public']['Tables']['tiss_guides']['Row']> & {
          account_id: string
          workspace_id: string
          appointment_id: string
          insurer_id: string
          guide_type: TissGuideType
          provider_guide_number: string
          payload: unknown
          service_date: string
        }
        Update: Partial<Database['public']['Tables']['tiss_guides']['Row']>
        Relationships: [
          {
            foreignKeyName: 'tiss_guides_insurer_id_fkey'
            columns: ['insurer_id']
            referencedRelation: 'health_insurers'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'tiss_guides_appointment_id_fkey'
            columns: ['appointment_id']
            referencedRelation: 'appointments'
            referencedColumns: ['id']
          },
        ]
      }
      tiss_authorizations: {
        Row: {
          id: string
          account_id: string
          workspace_id: string
          patient_id: string
          insurer_id: string
          appointment_id: string | null
          parent_id: string | null
          type: TissAuthorizationType
          status: TissAuthorizationStatus
          provider_guide_number: string
          payload: unknown
          missing_fields: string[]
          operator_guide_number: string | null
          password: string | null
          authorization_date: string | null
          password_valid_until: string | null
          response_status_code: string | null
          requested_at: string
          sent_at: string | null
          responded_at: string | null
          created_by: string | null
          updated_by: string | null
          created_at: string
          updated_at: string
        }
        Insert: Record<string, never>
        Update: Record<string, never>
        Relationships: [
          {
            foreignKeyName: 'tiss_authorizations_insurer_id_fkey'
            columns: ['insurer_id']
            referencedRelation: 'health_insurers'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'tiss_authorizations_patient_id_fkey'
            columns: ['patient_id']
            referencedRelation: 'patients'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'tiss_authorizations_appointment_id_fkey'
            columns: ['appointment_id']
            referencedRelation: 'appointments'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'tiss_authorizations_parent_id_fkey'
            columns: ['parent_id']
            referencedRelation: 'tiss_authorizations'
            referencedColumns: ['id']
          },
        ]
      }
      tiss_authorization_items: {
        Row: {
          id: string
          authorization_id: string
          account_id: string
          position: number
          kind: TissAuthorizationItemKind
          table_code: string
          code: string
          description: string
          quantity_requested: number
          quantity_authorized: number | null
          manufacturer_option: string | null
          requested_value_cents: number | null
          authorized_value_cents: number | null
          anvisa_registration: string | null
          manufacturer_reference: string | null
          operating_authorization: string | null
          created_at: string
          updated_at: string
        }
        Insert: Record<string, never>
        Update: Record<string, never>
        Relationships: [
          {
            foreignKeyName: 'tiss_authorization_items_authorization_id_fkey'
            columns: ['authorization_id']
            referencedRelation: 'tiss_authorizations'
            referencedColumns: ['id']
          },
        ]
      }
      tiss_authorization_events: {
        Row: {
          id: number
          authorization_id: string
          account_id: string
          event: TissAuthorizationEventType
          from_status: TissAuthorizationStatus | null
          to_status: TissAuthorizationStatus | null
          actor_id: string | null
          data: Record<string, unknown>
          created_at: string
        }
        Insert: Record<string, never>
        Update: Record<string, never>
        Relationships: [
          {
            foreignKeyName: 'tiss_authorization_events_authorization_id_fkey'
            columns: ['authorization_id']
            referencedRelation: 'tiss_authorizations'
            referencedColumns: ['id']
          },
        ]
      }
      appointments: {
        Row: {
          id: string
          workspace_id: string
          account_id: string
          doctor_id: string | null
          patient_id: string | null
          patient_name: string
          patient_phone: string
          scheduled_at: string
          duration_min: number
          type: AppointmentType | null // null = não definido (a Clara não conseguiu identificar)
          source: AppointmentSource
          status: AppointmentStatus
          notes: string | null
          procedure_id: string | null
          procedure_name: string | null
          price: number | null
          health_plan: string | null
          billing_type: BillingType
          insurer_id: string | null
          patient_insurance_id: string | null
          insurer_procedure_id: string | null
          authorization_number: string | null
          authorization_date: string | null
          gcal_event_id: string | null
          reminder_sent: boolean
          external_requested_at: string | null
          external_escalated_at: string | null
          prodoctor_local_codigo: number | null
          prodoctor_usuario_codigo: number | null
          prodoctor_paciente_codigo: number | null
          modality: AppointmentModality | null // null = não informada
          reason: string | null
          created_at: string
          updated_at: string
        }
        Insert: Partial<Database['public']['Tables']['appointments']['Row']> & {
          workspace_id: string
          account_id: string
          patient_name: string
          patient_phone: string
          scheduled_at: string
        }
        Update: Partial<Database['public']['Tables']['appointments']['Row']>
        Relationships: [
          {
            foreignKeyName: 'appointments_workspace_id_fkey'
            columns: ['workspace_id']
            referencedRelation: 'workspaces'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'appointments_patient_id_fkey'
            columns: ['patient_id']
            referencedRelation: 'patients'
            referencedColumns: ['id']
          },
        ]
      }
      transcriptions: {
        Row: {
          id: string
          workspace_id: string
          account_id: string
          appointment_id: string | null
          patient_id: string | null
          patient_name: string | null
          unit_name: string | null
          recorded_by: string
          audio_path: string
          duration_seconds: number | null
          transcript_text: string | null
          medical_record_draft: unknown | null
          medical_record_final: unknown | null
          status: TranscriptionStatus
          consent_confirmed: boolean
          source: TranscriptionSource
          error_message: string | null
          retry_count: number
          signed_at: string | null
          signed_by: string | null
          archived_at: string | null
          created_at: string
          updated_at: string
        }
        Insert: Partial<Database['public']['Tables']['transcriptions']['Row']> & {
          workspace_id: string
          account_id: string
          recorded_by: string
          audio_path: string
        }
        Update: Partial<Database['public']['Tables']['transcriptions']['Row']>
        Relationships: [
          {
            foreignKeyName: 'transcriptions_workspace_id_fkey'
            columns: ['workspace_id']
            referencedRelation: 'workspaces'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'transcriptions_patient_id_fkey'
            columns: ['patient_id']
            referencedRelation: 'patients'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'transcriptions_appointment_id_fkey'
            columns: ['appointment_id']
            referencedRelation: 'appointments'
            referencedColumns: ['id']
          },
        ]
      }
      conversations: {
        Row: {
          id: string
          // null até a Clara confirmar a unidade — a conversa é resolvida por
          // account + telefone (número único). A unidade real de cada consulta
          // fica em appointments.workspace_id.
          workspace_id: string | null
          account_id: string
          patient_id: string | null
          patient_phone: string
          status: ConversationStatus
          bot_paused: boolean
          // Pausa temporária (secretária respondeu pelo celular). Ver isBotPaused.
          bot_paused_until: string | null
          appointment_id: string | null
          started_at: string
          resolved_at: string | null
          archived_at: string | null
          summary: string | null
        }
        Insert: Partial<Database['public']['Tables']['conversations']['Row']> & {
          account_id: string
          patient_phone: string
        }
        Update: Partial<Database['public']['Tables']['conversations']['Row']>
        Relationships: [
          {
            foreignKeyName: 'conversations_workspace_id_fkey'
            columns: ['workspace_id']
            referencedRelation: 'workspaces'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'conversations_patient_id_fkey'
            columns: ['patient_id']
            referencedRelation: 'patients'
            referencedColumns: ['id']
          },
        ]
      }
      messages: {
        Row: {
          id: string
          conversation_id: string
          role: MessageRole
          content: string
          whatsapp_id: string | null
          sent_at: string
        }
        Insert: Partial<Database['public']['Tables']['messages']['Row']> & {
          conversation_id: string
          role: MessageRole
          content: string
        }
        Update: Partial<Database['public']['Tables']['messages']['Row']>
        Relationships: [
          {
            foreignKeyName: 'messages_conversation_id_fkey'
            columns: ['conversation_id']
            referencedRelation: 'conversations'
            referencedColumns: ['id']
          },
        ]
      }
      availability_rules: {
        Row: {
          id: string
          workspace_id: string
          doctor_id: string
          day_of_week: number
          start_time: string
          end_time: string
          slot_duration: number
          // Repetição (lib/scheduling/recurrence.ts): 1 = toda semana; 2–4 = a cada N
          // semanas a partir de anchor_date (obrigatória quando > 1).
          interval_weeks: number
          anchor_date: string | null
          is_active: boolean
          created_at: string
        }
        Insert: Partial<Database['public']['Tables']['availability_rules']['Row']> & {
          workspace_id: string
          doctor_id: string
          day_of_week: number
          start_time: string
          end_time: string
        }
        Update: Partial<Database['public']['Tables']['availability_rules']['Row']>
        Relationships: [
          {
            foreignKeyName: 'availability_rules_workspace_id_fkey'
            columns: ['workspace_id']
            referencedRelation: 'workspaces'
            referencedColumns: ['id']
          },
        ]
      }
      availability_exceptions: {
        Row: {
          id: string
          workspace_id: string
          doctor_id: string
          date: string
          type: AvailabilityExceptionType
          start_time: string | null
          end_time: string | null
          reason: string | null
          created_at: string
        }
        Insert: Partial<Database['public']['Tables']['availability_exceptions']['Row']> & {
          workspace_id: string
          doctor_id: string
          date: string
          type: AvailabilityExceptionType
        }
        Update: Partial<Database['public']['Tables']['availability_exceptions']['Row']>
        Relationships: [
          {
            foreignKeyName: 'availability_exceptions_workspace_id_fkey'
            columns: ['workspace_id']
            referencedRelation: 'workspaces'
            referencedColumns: ['id']
          },
        ]
      }
      waitlist: {
        Row: {
          id: string
          workspace_id: string
          account_id: string
          patient_id: string | null
          patient_name: string
          patient_phone: string
          doctor_id: string | null
          preferred_days: string[] | null
          preferred_times: string[] | null
          notes: string | null
          desired_date: string | null
          desired_time: string | null
          source: string
          status: WaitlistStatus
          notified_at: string | null
          created_at: string
        }
        Insert: Partial<Database['public']['Tables']['waitlist']['Row']> & {
          workspace_id: string
          account_id: string
          patient_name: string
          patient_phone: string
        }
        Update: Partial<Database['public']['Tables']['waitlist']['Row']>
        Relationships: [
          {
            foreignKeyName: 'waitlist_workspace_id_fkey'
            columns: ['workspace_id']
            referencedRelation: 'workspaces'
            referencedColumns: ['id']
          },
        ]
      }
      procedure_catalog: {
        Row: {
          id: string
          workspace_id: string
          name: string
          code: string | null
          default_price: number
          duration_min: number | null
          is_active: boolean
          created_at: string
          updated_at: string
        }
        Insert: Partial<Database['public']['Tables']['procedure_catalog']['Row']> & {
          workspace_id: string
          name: string
          default_price: number
        }
        Update: Partial<Database['public']['Tables']['procedure_catalog']['Row']>
        Relationships: [
          {
            foreignKeyName: 'procedure_catalog_workspace_id_fkey'
            columns: ['workspace_id']
            referencedRelation: 'workspaces'
            referencedColumns: ['id']
          },
        ]
      }
      revenue_entries: {
        Row: {
          id: string
          workspace_id: string
          account_id: string
          appointment_id: string | null
          patient_id: string | null
          procedure_id: string | null
          procedure_name: string | null
          amount: number
          status: RevenueStatus
          payment_status: RevenuePaymentStatus
          payment_method: RevenuePaymentMethod | null
          installments: number
          source: RevenueSource
          due_date: string | null
          paid_at: string | null
          notes: string | null
          entry_date: string
          created_at: string
        }
        Insert: Partial<Database['public']['Tables']['revenue_entries']['Row']> & {
          workspace_id: string
          account_id: string
          amount: number
        }
        Update: Partial<Database['public']['Tables']['revenue_entries']['Row']>
        Relationships: [
          {
            foreignKeyName: 'revenue_entries_workspace_id_fkey'
            columns: ['workspace_id']
            referencedRelation: 'workspaces'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'revenue_entries_appointment_id_fkey'
            columns: ['appointment_id']
            referencedRelation: 'appointments'
            referencedColumns: ['id']
          },
        ]
      }
      revenue_settings: {
        Row: {
          workspace_id: string
          account_id: string
          daily_summary_enabled: boolean
          daily_summary_hour: number
          daily_summary_only_with_activity: boolean
          overdue_tolerance_days: number
          updated_at: string
        }
        Insert: Partial<Database['public']['Tables']['revenue_settings']['Row']> & {
          workspace_id: string
          account_id: string
        }
        Update: Partial<Database['public']['Tables']['revenue_settings']['Row']>
        Relationships: [
          {
            foreignKeyName: 'revenue_settings_workspace_id_fkey'
            columns: ['workspace_id']
            referencedRelation: 'workspaces'
            referencedColumns: ['id']
          },
        ]
      }
      ad_campaigns: {
        Row: {
          id: string
          workspace_id: string
          account_id: string
          channel: AdChannel
          campaign_name: string | null
          period_start: string
          period_end: string
          spend: number
          impressions: number
          clicks: number
          leads: number
          source: AdCampaignSource
          external_campaign_id: string | null
          created_at: string
        }
        Insert: Partial<Database['public']['Tables']['ad_campaigns']['Row']> & {
          workspace_id: string
          account_id: string
          channel: AdChannel
          period_start: string
          period_end: string
        }
        Update: Partial<Database['public']['Tables']['ad_campaigns']['Row']>
        Relationships: [
          {
            foreignKeyName: 'ad_campaigns_workspace_id_fkey'
            columns: ['workspace_id']
            referencedRelation: 'workspaces'
            referencedColumns: ['id']
          },
        ]
      }
      bot_config: {
        Row: {
          id: string
          // Uma linha por account (número WhatsApp único, vale para todas as
          // unidades). Campos que variam por unidade ficam em workspaces.
          account_id: string
          bot_name: string
          specialty: string | null
          procedures: string[] // abandonado: o app não lê nem grava (ver spec 2026-10-02-clara-config-split)
          insurance_plans: string[] // abandonado: o app não lê nem grava (ver spec 2026-10-02-clara-config-split)
          accepts_private: boolean
          // Clara pergunta o convênio antes da unidade. Só MedScale altera.
          ask_insurance_first: boolean
          payment_methods: string[]
          pricing_info: string | null
          exam_preparation: string | null
          policies: string | null
          tone_of_voice: string | null
          handoff_instructions: string | null
          forbidden_actions: string | null
          faq: { question: string; answer: string }[]
          handoff_message: string
          welcome_message: string
          out_of_hours_message: string
          is_active: boolean
          whatsapp_number: string | null
          phone_number_id: string | null
          meta_token: string | null
          waba_id: string | null
          // Dataset da Conversions API ligado ao WABA, criado no primeiro envio.
          meta_dataset_id: string | null
          whatsapp_pin: string | null
          number_source: NumberSource
          onboarding_step: OnboardingStep
          webhook_verify_token: string
          provisioning_request: Record<string, unknown> | null
          created_at: string
          updated_at: string
        }
        Insert: Partial<Database['public']['Tables']['bot_config']['Row']> & { account_id: string }
        Update: Partial<Database['public']['Tables']['bot_config']['Row']>
        Relationships: [
          {
            foreignKeyName: 'bot_config_account_id_fkey'
            columns: ['account_id']
            referencedRelation: 'accounts'
            referencedColumns: ['id']
          },
        ]
      }
      google_tokens: {
        Row: {
          id: string
          // Uma conexão Google por account. O mapeamento unidade → calendário
          // fica em workspaces.gcal_calendar_id.
          account_id: string
          doctor_id: string
          access_token: string
          refresh_token: string
          token_expiry: string
          google_email: string | null
          connected_at: string
          updated_at: string
        }
        Insert: Partial<Database['public']['Tables']['google_tokens']['Row']> & {
          account_id: string
          doctor_id: string
          access_token: string
          refresh_token: string
          token_expiry: string
        }
        Update: Partial<Database['public']['Tables']['google_tokens']['Row']>
        Relationships: [
          {
            foreignKeyName: 'google_tokens_account_id_fkey'
            columns: ['account_id']
            referencedRelation: 'accounts'
            referencedColumns: ['id']
          },
        ]
      }
      meta_ads_connections: {
        Row: {
          id: string
          // Uma conexão do Facebook Ads por account (o mapeamento
          // unidade -> conta de anúncio fica em workspace_ad_accounts).
          account_id: string
          fb_user_id: string
          access_token: string
          token_expires_at: string | null
          scopes: string[]
          connected_by: string | null
          is_valid: boolean
          connected_at: string
          updated_at: string
        }
        Insert: Partial<Database['public']['Tables']['meta_ads_connections']['Row']> & {
          account_id: string
          fb_user_id: string
          access_token: string
        }
        Update: Partial<Database['public']['Tables']['meta_ads_connections']['Row']>
        Relationships: [
          {
            foreignKeyName: 'meta_ads_connections_account_id_fkey'
            columns: ['account_id']
            referencedRelation: 'accounts'
            referencedColumns: ['id']
          },
        ]
      }
      prodoctor_connections: {
        Row: {
          workspace_id: string
          account_id: string
          enabled: boolean
          api_key_enc: string
          api_password_enc: string
          api_key_last4: string | null
          local_codigo: number | null
          local_nome: string | null
          usuario_codigo: number | null
          usuario_nome: string | null
          particular_convenio_codigo: number | null
          particular_convenio_nome: string | null
          slots_cache: unknown | null
          slots_cached_at: string | null
          last_error: string | null
          last_error_at: string | null
          last_ok_at: string | null
          agenda_sync_enabled: boolean
          agenda_sync_started_at: string | null
          agenda_synced_at: string | null
          teleconsulta_enabled: boolean
          created_at: string
          updated_at: string
          updated_by: string | null
        }
        Insert: Partial<Database['public']['Tables']['prodoctor_connections']['Row']> & {
          workspace_id: string
          api_key_enc: string
          api_password_enc: string
        }
        Update: Partial<Database['public']['Tables']['prodoctor_connections']['Row']>
        Relationships: [
          {
            foreignKeyName: 'prodoctor_connections_workspace_id_fkey'
            columns: ['workspace_id']
            referencedRelation: 'workspaces'
            referencedColumns: ['id']
          },
        ]
      }
      prodoctor_agenda_events: {
        Row: {
          id: string
          workspace_id: string
          account_id: string
          local_codigo: number
          usuario_codigo: number
          starts_at: string
          paciente_codigo: number | null
          paciente_nome: string
          paciente_chave: string
          first_seen_at: string
          last_seen_at: string
        }
        Insert: Partial<Database['public']['Tables']['prodoctor_agenda_events']['Row']> & {
          workspace_id: string
          local_codigo: number
          usuario_codigo: number
          starts_at: string
          paciente_nome: string
          paciente_chave: string
        }
        Update: Partial<Database['public']['Tables']['prodoctor_agenda_events']['Row']>
        Relationships: [
          {
            foreignKeyName: 'prodoctor_agenda_events_workspace_id_fkey'
            columns: ['workspace_id']
            referencedRelation: 'workspaces'
            referencedColumns: ['id']
          },
        ]
      }
      return_reminders: {
        Row: {
          id: string
          workspace_id: string
          account_id: string
          patient_name: string
          patient_phone: string
          phone_key: string
          patient_key: string
          prodoctor_paciente_codigo: number | null
          due_date: string
          send_from: string
          consent: boolean
          consent_at: string | null
          status: 'pending' | 'closed' | 'cancelled' | 'opted_out'
          hold_reason: string | null
          last_checked_at: string | null
          created_by: string | null
          created_at: string
        }
        Insert: Partial<Database['public']['Tables']['return_reminders']['Row']> & {
          workspace_id: string
          account_id: string
          patient_name: string
          patient_phone: string
          phone_key: string
          patient_key: string
          due_date: string
          send_from: string
        }
        Update: Partial<Database['public']['Tables']['return_reminders']['Row']>
        Relationships: []
      }
      return_reminder_sends: {
        Row: {
          id: string
          reminder_id: string
          account_id: string
          patient_key: string
          attempt: number
          status: 'reserved' | 'sent' | 'failed' | 'undelivered'
          error_code: number | null
          whatsapp_id: string | null
          reserved_at: string
          sent_at: string | null
        }
        Insert: Partial<Database['public']['Tables']['return_reminder_sends']['Row']> & {
          reminder_id: string
          account_id: string
          patient_key: string
          attempt: number
        }
        Update: Partial<Database['public']['Tables']['return_reminder_sends']['Row']>
        Relationships: [
          {
            foreignKeyName: 'return_reminder_sends_reminder_id_fkey'
            columns: ['reminder_id']
            referencedRelation: 'return_reminders'
            referencedColumns: ['id']
          },
        ]
      }
      return_reminder_opt_outs: {
        Row: {
          account_id: string
          phone_key: string
          source: 'button' | 'clara' | 'team'
          created_at: string
        }
        Insert: Partial<Database['public']['Tables']['return_reminder_opt_outs']['Row']> & {
          account_id: string
          phone_key: string
          source: 'button' | 'clara' | 'team'
        }
        Update: Partial<Database['public']['Tables']['return_reminder_opt_outs']['Row']>
        Relationships: []
      }
      prodoctor_insurer_map: {
        Row: {
          workspace_id: string
          insurer_id: string
          convenio_codigo: number
          convenio_nome: string | null
        }
        Insert: Partial<Database['public']['Tables']['prodoctor_insurer_map']['Row']> & {
          workspace_id: string
          insurer_id: string
          convenio_codigo: number
        }
        Update: Partial<Database['public']['Tables']['prodoctor_insurer_map']['Row']>
        Relationships: [
          {
            foreignKeyName: 'prodoctor_insurer_map_workspace_id_fkey'
            columns: ['workspace_id']
            referencedRelation: 'workspaces'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'prodoctor_insurer_map_insurer_id_fkey'
            columns: ['insurer_id']
            referencedRelation: 'health_insurers'
            referencedColumns: ['id']
          },
        ]
      }
      prodoctor_patients: {
        Row: {
          workspace_id: string
          patient_id: string
          paciente_codigo: number
          nome_normalizado: string | null
          data_nascimento: string | null
          created_at: string
        }
        Insert: Partial<Database['public']['Tables']['prodoctor_patients']['Row']> & {
          workspace_id: string
          patient_id: string
          paciente_codigo: number
        }
        Update: Partial<Database['public']['Tables']['prodoctor_patients']['Row']>
        Relationships: [
          {
            foreignKeyName: 'prodoctor_patients_workspace_id_fkey'
            columns: ['workspace_id']
            referencedRelation: 'workspaces'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'prodoctor_patients_patient_id_fkey'
            columns: ['patient_id']
            referencedRelation: 'patients'
            referencedColumns: ['id']
          },
        ]
      }
      workspace_ad_accounts: {
        Row: {
          id: string
          workspace_id: string
          account_id: string
          ad_account_id: string
          ad_account_name: string | null
          created_at: string
        }
        Insert: Partial<Database['public']['Tables']['workspace_ad_accounts']['Row']> & {
          workspace_id: string
          account_id: string
          ad_account_id: string
        }
        Update: Partial<Database['public']['Tables']['workspace_ad_accounts']['Row']>
        Relationships: [
          {
            foreignKeyName: 'workspace_ad_accounts_workspace_id_fkey'
            columns: ['workspace_id']
            referencedRelation: 'workspaces'
            referencedColumns: ['id']
          },
        ]
      }
      lead_attributions: {
        Row: {
          id: string
          account_id: string
          // Só é preenchido depois que a conversa existe; o referral chega
          // antes disso, na primeira mensagem.
          conversation_id: string | null
          patient_phone: string
          // ID do anúncio, não da campanha — a tradução vive em meta_ad_map.
          source_id: string
          source_type: string
          ctwa_clid: string | null
          headline: string | null
          body: string | null
          source_url: string | null
          occurred_at: string
          created_at: string
        }
        Insert: Partial<Database['public']['Tables']['lead_attributions']['Row']> & {
          account_id: string
          patient_phone: string
          source_id: string
        }
        Update: Partial<Database['public']['Tables']['lead_attributions']['Row']>
        Relationships: [
          {
            foreignKeyName: 'lead_attributions_account_id_fkey'
            columns: ['account_id']
            referencedRelation: 'accounts'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'lead_attributions_conversation_id_fkey'
            columns: ['conversation_id']
            referencedRelation: 'conversations'
            referencedColumns: ['id']
          },
        ]
      }
      meta_conversion_events: {
        Row: {
          id: string
          account_id: string
          appointment_id: string | null
          // appt:<appointment_id> ou ext:<conversation_id>:<AAAA-MM-DD>
          dedup_key: string
          event_name: string
          ctwa_clid: string
          event_time: string
          status: 'pending' | 'sent' | 'failed'
          attempts: number
          last_error: string | null
          sent_at: string | null
          created_at: string
        }
        Insert: Partial<Database['public']['Tables']['meta_conversion_events']['Row']> & {
          account_id: string
          dedup_key: string
          ctwa_clid: string
          event_time: string
        }
        Update: Partial<Database['public']['Tables']['meta_conversion_events']['Row']>
        Relationships: [
          {
            foreignKeyName: 'meta_conversion_events_account_id_fkey'
            columns: ['account_id']
            referencedRelation: 'accounts'
            referencedColumns: ['id']
          },
        ]
      }
      meta_ad_map: {
        Row: {
          account_id: string
          ad_id: string
          campaign_id: string
          ad_name: string | null
          adset_name: string | null
          synced_at: string
        }
        Insert: Partial<Database['public']['Tables']['meta_ad_map']['Row']> & {
          account_id: string
          ad_id: string
          campaign_id: string
        }
        Update: Partial<Database['public']['Tables']['meta_ad_map']['Row']>
        Relationships: [
          {
            foreignKeyName: 'meta_ad_map_account_id_fkey'
            columns: ['account_id']
            referencedRelation: 'accounts'
            referencedColumns: ['id']
          },
        ]
      }
      webhook_logs: {
        Row: {
          id: string
          workspace_id: string | null
          payload: Record<string, unknown>
          processed: boolean
          error: string | null
          received_at: string
        }
        Insert: Partial<Database['public']['Tables']['webhook_logs']['Row']> & { payload: Record<string, unknown> }
        Update: Partial<Database['public']['Tables']['webhook_logs']['Row']>
        Relationships: [
          {
            foreignKeyName: 'webhook_logs_workspace_id_fkey'
            columns: ['workspace_id']
            referencedRelation: 'workspaces'
            referencedColumns: ['id']
          },
        ]
      }
      rate_limit_log: {
        Row: {
          id: number
          account_id: string
          phone: string
          window_start: string
          message_count: number
          blocked_at: string | null
          notified: boolean
        }
        Insert: Partial<Database['public']['Tables']['rate_limit_log']['Row']> & {
          account_id: string
          phone: string
        }
        Update: Partial<Database['public']['Tables']['rate_limit_log']['Row']>
        Relationships: [
          {
            foreignKeyName: 'rate_limit_log_account_id_fkey'
            columns: ['account_id']
            referencedRelation: 'accounts'
            referencedColumns: ['id']
          },
        ]
      }
      handoff_logs: {
        Row: {
          id: string
          workspace_id: string
          conversation_id: string | null
          patient_phone: string | null
          trigger_reason: HandoffTriggerReason | null
          handoff_to: string | null
          // Conteúdo descartado por suspeita de injection. Só existe aqui (RLS),
          // nunca em log externo. Coluna criada pela migration do hardening.
          flagged_content: string | null
          // Solicitação de agendamento ('external_scheduling'); pendente com resolved_at nulo.
          summary: ExternalRequestSummary | null
          resolved_at: string | null
          resolved_by: string | null
          // Aviso por e-mail da solicitação enviado.
          email_sent_at: string | null
          sent_at: string
        }
        Insert: Partial<Database['public']['Tables']['handoff_logs']['Row']> & { workspace_id: string }
        Update: Partial<Database['public']['Tables']['handoff_logs']['Row']>
        Relationships: [
          {
            foreignKeyName: 'handoff_logs_workspace_id_fkey'
            columns: ['workspace_id']
            referencedRelation: 'workspaces'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'handoff_logs_conversation_id_fkey'
            columns: ['conversation_id']
            referencedRelation: 'conversations'
            referencedColumns: ['id']
          },
        ]
      }
      clinic_confirmations: {
        Row: {
          id: string
          account_id: string
          workspace_id: string
          appointment_id: string | null
          direction: ClinicConfirmationDirection
          raw_text: string
          classification: ClinicConfirmationClassification | null
          whatsapp_id: string | null
          created_at: string
        }
        Insert: Partial<Database['public']['Tables']['clinic_confirmations']['Row']> & {
          account_id: string
          workspace_id: string
          direction: ClinicConfirmationDirection
          raw_text: string
        }
        Update: Partial<Database['public']['Tables']['clinic_confirmations']['Row']>
        Relationships: [
          {
            foreignKeyName: 'clinic_confirmations_account_id_fkey'
            columns: ['account_id']
            referencedRelation: 'accounts'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'clinic_confirmations_workspace_id_fkey'
            columns: ['workspace_id']
            referencedRelation: 'workspaces'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'clinic_confirmations_appointment_id_fkey'
            columns: ['appointment_id']
            referencedRelation: 'appointments'
            referencedColumns: ['id']
          },
        ]
      }
      account_handoff_hours: {
        Row: {
          id: string
          account_id: string
          day_of_week: number
          start_time: string
          end_time: string
          is_active: boolean
          created_at: string
        }
        Insert: Partial<Database['public']['Tables']['account_handoff_hours']['Row']> & {
          account_id: string
          day_of_week: number
          start_time: string
          end_time: string
        }
        Update: Partial<Database['public']['Tables']['account_handoff_hours']['Row']>
        Relationships: [{
          foreignKeyName: 'account_handoff_hours_account_id_fkey'
          columns: ['account_id']
          referencedRelation: 'accounts'
          referencedColumns: ['id']
        }]
      }
      handoff_hours: {
        Row: {
          id: string
          workspace_id: string
          day_of_week: number
          start_time: string
          end_time: string
          is_active: boolean
          created_at: string
        }
        Insert: Partial<Database['public']['Tables']['handoff_hours']['Row']> & {
          workspace_id: string
          day_of_week: number
          start_time: string
          end_time: string
        }
        Update: Partial<Database['public']['Tables']['handoff_hours']['Row']>
        Relationships: [
          {
            foreignKeyName: 'handoff_hours_workspace_id_fkey'
            columns: ['workspace_id']
            referencedRelation: 'workspaces'
            referencedColumns: ['id']
          },
        ]
      }
      push_subscriptions: {
        Row: {
          id: string
          user_id: string
          workspace_id: string
          endpoint: string
          p256dh: string
          auth: string
          user_agent: string | null
          created_at: string
        }
        Insert: Partial<Database['public']['Tables']['push_subscriptions']['Row']> & {
          user_id: string
          workspace_id: string
          endpoint: string
          p256dh: string
          auth: string
        }
        Update: Partial<Database['public']['Tables']['push_subscriptions']['Row']>
        Relationships: [
          {
            foreignKeyName: 'push_subscriptions_workspace_id_fkey'
            columns: ['workspace_id']
            referencedRelation: 'workspaces'
            referencedColumns: ['id']
          },
        ]
      }
      finance_entries: {
        Row: {
          id: string
          account_id: string
          // Unidade do lançamento. null = consolidado / account-wide (padrão
          // para PF). Para PJ a Clara financeira pergunta a unidade antes de gravar.
          workspace_id: string | null
          recorded_by_phone: string
          type: FinanceEntryType
          direction: 'in' | 'out'
          description: string | null
          amount: number
          category: string | null
          category_id: string | null
          subcategory_id: string | null
          raw_message: string
          entry_date: string
          revenue_entry_id: string | null
          created_at: string
        }
        Insert: Partial<Database['public']['Tables']['finance_entries']['Row']> & {
          account_id: string
          recorded_by_phone: string
          type: FinanceEntryType
          amount: number
          raw_message: string
        }
        Update: Partial<Database['public']['Tables']['finance_entries']['Row']>
        Relationships: [
          {
            foreignKeyName: 'finance_entries_account_id_fkey'
            columns: ['account_id']
            referencedRelation: 'accounts'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'finance_entries_workspace_id_fkey'
            columns: ['workspace_id']
            referencedRelation: 'workspaces'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'finance_entries_revenue_entry_id_fkey'
            columns: ['revenue_entry_id']
            referencedRelation: 'revenue_entries'
            referencedColumns: ['id']
          },
        ]
      }
      finance_sessions: {
        Row: {
          phone: string
          account_id: string
          pending_entry: Record<string, unknown> | null
          last_message_at: string
        }
        Insert: Partial<Database['public']['Tables']['finance_sessions']['Row']> & {
          phone: string
          account_id: string
        }
        Update: Partial<Database['public']['Tables']['finance_sessions']['Row']>
        Relationships: [
          {
            foreignKeyName: 'finance_sessions_account_id_fkey'
            columns: ['account_id']
            referencedRelation: 'accounts'
            referencedColumns: ['id']
          },
        ]
      }
      finance_categories: {
        Row: {
          id: string
          account_id: string
          kind: FinanceEntryType
          direction: 'in' | 'out'
          parent_id: string | null
          name: string
          sort_order: number
          is_archived: boolean
          // Gasto excessivo só vira sugestão em categoria não essencial.
          // Default true no banco: categoria antiga nunca revisada não dispara
          // alerta retroativo. Ver lib/finance/suggestions.ts.
          is_essential: boolean
          created_at: string
        }
        Insert: Partial<Database['public']['Tables']['finance_categories']['Row']> & {
          account_id: string
          kind: FinanceEntryType
          name: string
        }
        Update: Partial<Database['public']['Tables']['finance_categories']['Row']>
        Relationships: [
          {
            foreignKeyName: 'finance_categories_account_id_fkey'
            columns: ['account_id']
            referencedRelation: 'accounts'
            referencedColumns: ['id']
          },
          {
            foreignKeyName: 'finance_categories_parent_id_fkey'
            columns: ['parent_id']
            referencedRelation: 'finance_categories'
            referencedColumns: ['id']
          },
        ]
      }
      // --- Patrimônio (schema.sql seção 7C) ---
      finance_reserves: {
        Row: {
          id: string
          account_id: string
          kind: FinanceEntryType
          name: string
          archived_at: string | null
          created_at: string
        }
        Insert: Partial<Database['public']['Tables']['finance_reserves']['Row']> & {
          account_id: string
          name: string
        }
        Update: Partial<Database['public']['Tables']['finance_reserves']['Row']>
        Relationships: [
          {
            foreignKeyName: 'finance_reserves_account_id_fkey'
            columns: ['account_id']
            referencedRelation: 'accounts'
            referencedColumns: ['id']
          },
        ]
      }
      finance_reserve_movements: {
        Row: {
          id: string
          reserve_id: string
          account_id: string
          // Sempre positivo; o sinal está em `type`.
          amount: number
          type: 'deposit' | 'withdrawal'
          source: 'web' | 'whatsapp'
          note: string | null
          occurred_at: string
          created_at: string
        }
        Insert: Partial<Database['public']['Tables']['finance_reserve_movements']['Row']> & {
          reserve_id: string
          amount: number
          type: 'deposit' | 'withdrawal'
        }
        Update: Partial<Database['public']['Tables']['finance_reserve_movements']['Row']>
        Relationships: [
          {
            foreignKeyName: 'finance_reserve_movements_reserve_id_fkey'
            columns: ['reserve_id']
            referencedRelation: 'finance_reserves'
            referencedColumns: ['id']
          },
        ]
      }
      finance_investments: {
        Row: {
          id: string
          account_id: string
          kind: FinanceEntryType
          name: string
          type: 'renda_fixa' | 'renda_variavel' | 'cripto' | 'outro'
          invested_amount: number
          // Informado pelo owner. O estimado é derivado na leitura, nunca gravado.
          current_value: number | null
          rate_type: 'fixed_annual' | 'pct_cdi' | 'ipca_plus' | null
          rate_value: number | null
          start_date: string
          maturity_date: string | null
          notes: string | null
          created_at: string
          updated_at: string
        }
        Insert: Partial<Database['public']['Tables']['finance_investments']['Row']> & {
          account_id: string
          name: string
          type: 'renda_fixa' | 'renda_variavel' | 'cripto' | 'outro'
          invested_amount: number
        }
        Update: Partial<Database['public']['Tables']['finance_investments']['Row']>
        Relationships: [
          {
            foreignKeyName: 'finance_investments_account_id_fkey'
            columns: ['account_id']
            referencedRelation: 'accounts'
            referencedColumns: ['id']
          },
        ]
      }
      finance_projections: {
        Row: {
          id: string
          account_id: string
          category_id: string
          subcategory_id: string | null
          // Sempre o dia 1 do mês (normalizado por trigger).
          period_month: string
          projected_amount: number
          created_at: string
          updated_at: string
        }
        Insert: Partial<Database['public']['Tables']['finance_projections']['Row']> & {
          account_id: string
          category_id: string
          period_month: string
          projected_amount: number
        }
        Update: Partial<Database['public']['Tables']['finance_projections']['Row']>
        Relationships: [
          {
            foreignKeyName: 'finance_projections_category_id_fkey'
            columns: ['category_id']
            referencedRelation: 'finance_categories'
            referencedColumns: ['id']
          },
        ]
      }
      finance_goals: {
        Row: {
          id: string
          account_id: string
          kind: FinanceEntryType
          name: string
          mode: 'manual' | 'auto'
          target_amount: number | null
          target_date: string | null
          months_of_expenses: number
          linked_reserve_id: string | null
          status: 'active' | 'completed' | 'archived'
          created_at: string
          updated_at: string
        }
        Insert: Partial<Database['public']['Tables']['finance_goals']['Row']> & {
          account_id: string
          name: string
          mode: 'manual' | 'auto'
        }
        Update: Partial<Database['public']['Tables']['finance_goals']['Row']>
        Relationships: [
          {
            foreignKeyName: 'finance_goals_linked_reserve_id_fkey'
            columns: ['linked_reserve_id']
            referencedRelation: 'finance_reserves'
            referencedColumns: ['id']
          },
        ]
      }
      finance_suggestion_dismissals: {
        Row: {
          id: string
          account_id: string
          category_id: string
          subcategory_id: string | null
          period_month: string
          dismissed_at: string
        }
        Insert: Partial<Database['public']['Tables']['finance_suggestion_dismissals']['Row']> & {
          account_id: string
          category_id: string
          period_month: string
        }
        Update: Partial<Database['public']['Tables']['finance_suggestion_dismissals']['Row']>
        Relationships: [
          {
            foreignKeyName: 'finance_suggestion_dismissals_category_id_fkey'
            columns: ['category_id']
            referencedRelation: 'finance_categories'
            referencedColumns: ['id']
          },
        ]
      }
      finance_suggestion_settings: {
        Row: {
          account_id: string
          projection_tolerance_pct: number
          history_tolerance_pct: number
          updated_at: string
        }
        Insert: Partial<Database['public']['Tables']['finance_suggestion_settings']['Row']> & {
          account_id: string
        }
        Update: Partial<Database['public']['Tables']['finance_suggestion_settings']['Row']>
        Relationships: [
          {
            foreignKeyName: 'finance_suggestion_settings_account_id_fkey'
            columns: ['account_id']
            referencedRelation: 'accounts'
            referencedColumns: ['id']
          },
        ]
      }
      sales_whatsapp_connection: {
        Row: {
          singleton: boolean
          waba_id: string
          phone_number_id: string
          display_phone_number: string | null
          verified_name: string | null
          meta_token: string
          whatsapp_pin: string | null
          templates_seeded_at: string | null
          connected_at: string
          connected_by: string | null
        }
        Insert: Partial<Database['public']['Tables']['sales_whatsapp_connection']['Row']> & {
          waba_id: string
          phone_number_id: string
          meta_token: string
        }
        Update: Partial<Database['public']['Tables']['sales_whatsapp_connection']['Row']>
        Relationships: []
      }
      sales_leads: {
        Row: {
          id: string
          phone: string
          profile_name: string | null
          display_name: string | null
          stage: SalesStage
          notes: string | null
          last_message_at: string | null
          last_inbound_at: string | null
          last_message_preview: string | null
          unread_count: number
          created_at: string
        }
        Insert: Partial<Database['public']['Tables']['sales_leads']['Row']> & { phone: string }
        Update: Partial<Database['public']['Tables']['sales_leads']['Row']>
        Relationships: []
      }
      sales_messages: {
        Row: {
          id: string
          lead_id: string
          direction: SalesMessageDirection
          type: SalesMessageType
          body: string | null
          media_path: string | null
          media_mime: string | null
          media_filename: string | null
          template_name: string | null
          template_language: string | null
          template_variables: string[] | null
          whatsapp_id: string | null
          status: SalesMessageStatus
          error: string | null
          sent_by: string | null
          created_at: string
        }
        Insert: Partial<Database['public']['Tables']['sales_messages']['Row']> & {
          lead_id: string
          direction: SalesMessageDirection
          type: SalesMessageType
        }
        Update: Partial<Database['public']['Tables']['sales_messages']['Row']>
        Relationships: [
          {
            foreignKeyName: 'sales_messages_lead_id_fkey'
            columns: ['lead_id']
            referencedRelation: 'sales_leads'
            referencedColumns: ['id']
          },
        ]
      }
      sales_push_subscriptions: {
        Row: {
          id: string
          user_id: string
          endpoint: string
          p256dh: string
          auth: string
          user_agent: string | null
          created_at: string
        }
        Insert: Partial<Database['public']['Tables']['sales_push_subscriptions']['Row']> & {
          user_id: string
          endpoint: string
          p256dh: string
          auth: string
        }
        Update: Partial<Database['public']['Tables']['sales_push_subscriptions']['Row']>
        Relationships: []
      }
    }
    Views: Record<string, never>
    Functions: {
      claim_return_reminder_send: {
        Args: { p_reminder_id: string; p_attempt: number }
        Returns: string | null
      }
      sales_record_inbound: {
        Args: {
          p_phone: string
          p_profile_name: string | null
          p_whatsapp_id: string
          p_type: SalesMessageType
          p_body: string | null
          p_media_mime: string | null
          p_media_filename: string | null
          p_preview: string
          p_at: string
        }
        Returns: { message_id: string; lead_id: string }[]
      }
      sales_apply_status: {
        Args: { p_whatsapp_id: string; p_status: SalesMessageStatus; p_error: string | null }
        Returns: undefined
      }
      my_account_ids: { Args: Record<string, never>; Returns: string[] }
      my_workspace_ids: { Args: Record<string, never>; Returns: string[] }
      is_account_admin: { Args: { p_account_id: string }; Returns: boolean }
      is_account_owner: { Args: { p_account_id: string }; Returns: boolean }
      is_medscale_admin: { Args: Record<string, never>; Returns: boolean }
      trigger_transcription_process: {
        Args: { p_transcription_id: string; p_app_url: string }
        Returns: void
      }
      trigger_transcription_generate: {
        Args: { p_transcription_id: string; p_app_url: string }
        Returns: void
      }
      normalize_category_name: { Args: { p_name: string }; Returns: string }
      provision_finance_categories: {
        Args: { p_account_id: string; p_tree: Record<string, unknown> }
        Returns: undefined
      }
      ensure_finance_income_seed: {
        Args: { p_account_id: string }
        Returns: undefined
      }
      ensure_tiss_guide_for_appointment: {
        Args: { p_appointment_id: string }
        Returns: Record<string, unknown>
      }
      tiss_professional_for_appointment: {
        Args: { p_appointment_id: string }
        Returns: Record<string, unknown> | null
      }
      next_tiss_number: {
        Args: { p_insurer_id: string; p_kind: 'guide' | 'batch' }
        Returns: number
      }
      finalize_tiss_batch: {
        Args: {
          p_account_id: string
          p_insurer_id: string
          p_batch_number: number
          p_tiss_version: string
          p_guide_type: TissGuideType
          p_xml_path: string
          p_hash_md5: string
          p_total_cents: number
          p_created_by: string | null
          p_guide_ids: string[]
          p_expected_updated_at: Record<string, string>
        }
        Returns: string
      }
      mark_tiss_batch_sent: { Args: { p_batch_id: string }; Returns: boolean }
      tiss_authorization_professionals: {
        Args: { p_workspace_id: string }
        Returns: Array<{
          id: string
          full_name: string
          crm: string | null
          crm_uf: string | null
          cbo_code: string | null
        }>
      }
      create_tiss_authorization: {
        Args: {
          p_workspace_id: string
          p_patient_id: string
          p_insurer_id: string
          p_type: TissAuthorizationType
          p_appointment_id: string | null
          p_parent_id: string | null
          p_payload: unknown
          p_missing_fields: string[]
          p_items: unknown
        }
        Returns: { id: string; status: TissAuthorizationStatus; provider_guide_number: string }
      }
      update_tiss_authorization: {
        Args: {
          p_id: string
          p_expected_updated_at: string
          p_payload: unknown
          p_missing_fields: string[]
          p_items?: unknown
          p_requested_at?: string | null
          p_event?: 'updated' | 'refreshed'
        }
        Returns: { id: string; status: TissAuthorizationStatus; updated_at: string }
      }
      transition_tiss_authorization: {
        Args: { p_id: string; p_to: 'sent' | 'cancelled'; p_expected_updated_at: string }
        Returns: { id: string; status: TissAuthorizationStatus; updated_at: string }
      }
      record_tiss_authorization_response: {
        Args: {
          p_id: string
          p_expected_updated_at: string
          p_status_code: string
          p_operator_guide_number: string | null
          p_password: string | null
          p_authorization_date: string | null
          p_password_valid_until: string | null
          p_items?: unknown
        }
        Returns: { id: string; status: TissAuthorizationStatus; updated_at: string }
      }
      log_tiss_authorization_xml: { Args: { p_id: string; p_hash: string }; Returns: undefined }
    }
    Enums: Record<string, never>
    CompositeTypes: Record<string, never>
  }
}
