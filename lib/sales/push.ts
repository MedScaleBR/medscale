import { createAdminClient } from '@/lib/supabase/server'
import { pushConfigured, webpush } from '@/lib/push/vapid'

// Push das conversas comerciais: só para aparelhos de admins da MedScale
// (medscale_admins). Não passa por memberships nem por push_subscriptions das
// clínicas, então nunca chega a cliente. Fire-and-forget: nunca lança.
export async function sendSalesPush(payload: { title: string; body: string; url: string }): Promise<void> {
  if (!pushConfigured) {
    console.warn('[sales-push] VAPID keys ausentes — push ignorado')
    return
  }
  try {
    const supabase = createAdminClient()
    const { data: admins } = await supabase.from('medscale_admins').select('user_id')
    const userIds = (admins ?? []).map((a) => a.user_id)
    if (!userIds.length) return

    const { data: subs } = await supabase
      .from('sales_push_subscriptions')
      .select('id, endpoint, p256dh, auth')
      .in('user_id', userIds)
    if (!subs?.length) return

    const body = JSON.stringify(payload)
    await Promise.allSettled(
      subs.map(async (sub) => {
        try {
          await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, body)
        } catch (err) {
          const statusCode = (err as { statusCode?: number })?.statusCode
          if (statusCode === 404 || statusCode === 410) {
            await supabase.from('sales_push_subscriptions').delete().eq('id', sub.id)
          } else {
            console.error('[sales-push] falha ao enviar, status', statusCode)
          }
        }
      })
    )
  } catch (err) {
    console.error('[sales-push] sendSalesPush falhou', err)
  }
}
