import { WhatsAppConnectButton } from '@/components/configuracoes/WhatsAppConnectButton'
import { clientTemplateStatus, TONE_CLASS } from '@/lib/whatsapp/templates/status-labels'
import type { AccountTemplateStatus } from '@/lib/whatsapp/templates/account-status'
import { cn } from '@/lib/utils'

// Só leitura: a MedScale cria e acompanha os templates; aqui a clínica vê se
// cada mensagem automática já pode sair. Owner/admin (a página já restringe).
export function WhatsAppTemplatesStatus({
  templates: rawTemplates,
  ownNumber,
  connect,
}: {
  templates: AccountTemplateStatus[]
  /** number_source 'own'. Número da MedScale não tem o que o cliente reconectar: o problema é nosso. */
  ownNumber: boolean
  connect: { isCoexistence: boolean; whatsappNumber: string | null; isConfigured: boolean; appId: string; configId: string }
}) {
  const templates = rawTemplates.map((t) =>
    !ownNumber && t.status === 'no_permission' ? { ...t, status: 'error' as const } : t
  )
  if (templates.length === 0) return null
  const needsReconnect = templates.some((t) => t.status === 'no_permission')

  return (
    <section className="rounded-xl border border-[var(--navy-06)] bg-white p-6 shadow-[var(--shadow-sm)]">
      <h2 className="text-xs font-medium uppercase tracking-wide text-gray-500">Mensagens automáticas do WhatsApp</h2>
      <p className="mt-1 mb-4 text-sm text-gray-400">
        Lembretes e avisos que a Clara manda fora de uma conversa precisam de um modelo aprovado pela Meta.
        A MedScale cadastra e acompanha cada um.
      </p>
      <ul className="divide-y divide-[var(--navy-06)]">
        {templates.map((t) => {
          const { text, tone } = clientTemplateStatus(t.status)
          return (
            <li key={t.name} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
              <span className="text-sm text-gray-900">{t.label}</span>
              <span className={cn('rounded-full px-2.5 py-0.5 text-xs', TONE_CLASS[tone])}>{text}</span>
            </li>
          )
        })}
      </ul>
      {needsReconnect && (
        <div className="mt-4 space-y-2 rounded-lg bg-red-50/60 p-3">
          <p className="text-sm text-gray-700">
            A conexão atual não deixa a MedScale cadastrar os modelos de mensagem. Reconecte o WhatsApp e
            autorize todas as permissões pedidas pela Meta.
          </p>
          <WhatsAppConnectButton isConnected reconnect {...connect} />
        </div>
      )}
    </section>
  )
}
