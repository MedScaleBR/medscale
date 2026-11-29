import type { Database } from '@/types/database'

export type Lead = Database['public']['Tables']['sales_leads']['Row']
export type Message = Database['public']['Tables']['sales_messages']['Row']

export interface ConnectionInfo {
  displayPhoneNumber: string | null
  verifiedName: string | null
  templatesSeeded: boolean
}
