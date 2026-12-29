import * as Sentry from '@sentry/nextjs'
import { createClient } from '@/lib/supabase/server'
import { resolveActiveSession } from '@/lib/session/server'
import { BotInboxClient, type ConversationWithMessages } from '@/components/bot/BotInboxClient'
import { loadInboxConversations } from '@/lib/bot/load-inbox'

export default async function BotPage() {
  const session = await resolveActiveSession()
  if (!session) return null

  // As mais recentes; conversas mais antigas chegam pela busca.
  const supabase = await createClient()
  let items: ConversationWithMessages[] | null = null
  try {
    items = await loadInboxConversations(supabase, session.accountId)
  } catch (err) {
    Sentry.captureException(err, { tags: { area: 'bot', flow: 'inbox' } })
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-6">
      <div>
        <h1 className="text-xl font-medium text-gray-900">Conversas</h1>
        <p className="text-sm text-gray-400">Atendimentos conduzidos pela Maria no WhatsApp.</p>
      </div>
      {items ? (
        <BotInboxClient initialConversations={items} />
      ) : (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          Não foi possível carregar as conversas. Atualize a página para tentar de novo.
        </div>
      )}
    </div>
  )
}
