import { NextRequest, NextResponse } from 'next/server'
import * as Sentry from '@sentry/nextjs'
import { createAdminClient } from '@/lib/supabase/server'
import { requireMedscaleAdmin } from '@/lib/admin/require-admin'
import { encryptToken } from '@/lib/crypto'
import {
  exchangeEmbeddedSignupCode,
  fetchPhoneNumberInfo,
  generatePin,
  isEmbeddedSignupConfigured,
  registerPhoneNumber,
  subscribeAppToWaba,
  unsubscribeAppFromWaba,
} from '@/lib/meta/embedded-signup'
import { ensureWhatsAppTemplates } from '@/lib/meta/whatsapp-templates'
import { SALES_TEMPLATES } from '@/lib/sales/templates'
import { getSalesConnection, invalidateSalesConnectionCache } from '@/lib/sales/connection'

// Conecta o número comercial (sem coexistência: registro com PIN). Nada é
// gravado antes de todos os passos da Meta darem certo.
export async function POST(req: NextRequest) {
  const auth = await requireMedscaleAdmin()
  if ('error' in auth) return auth.error

  if (!isEmbeddedSignupConfigured()) {
    return NextResponse.json({ error: 'Integração do WhatsApp ainda não liberada pela Meta.' }, { status: 503 })
  }

  const body = await req.json().catch(() => ({}))
  const { code, waba_id, phone_number_id } = body as { code?: string; waba_id?: string; phone_number_id?: string }
  if (!code || !waba_id || !phone_number_id) {
    return NextResponse.json({ error: 'code, waba_id e phone_number_id são obrigatórios' }, { status: 400 })
  }

  // O número financeiro da MedScale tem webhook próprio: nunca vira comercial.
  if (process.env.FINANCE_PHONE_NUMBER_ID && phone_number_id === process.env.FINANCE_PHONE_NUMBER_ID) {
    return NextResponse.json({ error: 'Este é o número financeiro da MedScale e não pode virar o número comercial.' }, { status: 409 })
  }

  const admin = createAdminClient()
  const { data: clinic } = await admin.from('bot_config').select('account_id').eq('phone_number_id', phone_number_id).maybeSingle()
  if (clinic) {
    return NextResponse.json({ error: 'Este número já está conectado à Clara de uma clínica.' }, { status: 409 })
  }

  const pin = generatePin()
  let token: string
  let info: { displayPhoneNumber: string | null; verifiedName: string | null }
  try {
    token = await exchangeEmbeddedSignupCode(code)
    await subscribeAppToWaba(waba_id, token)
    await registerPhoneNumber(phone_number_id, pin, token)
    info = await fetchPhoneNumberInfo(phone_number_id, token)
  } catch (err) {
    Sentry.captureException(err, { tags: { area: 'sales', flow: 'connect' } })
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Falha ao conectar com a Meta.' }, { status: 400 })
  }

  // Conexão anterior, lida antes do upsert que a sobrescreve.
  const previous = await getSalesConnection().catch(() => null)

  const { error } = await admin.from('sales_whatsapp_connection').upsert(
    {
      singleton: true,
      waba_id,
      phone_number_id,
      meta_token: encryptToken(token),
      whatsapp_pin: encryptToken(pin),
      display_phone_number: info.displayPhoneNumber,
      verified_name: info.verifiedName,
      templates_seeded_at: null,
      connected_at: new Date().toISOString(),
      connected_by: auth.user.id,
    },
    { onConflict: 'singleton' }
  )
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  invalidateSalesConnectionCache()

  // Reconexão com outra WABA: só depois de gravar, desinscreve o app da antiga (best-effort).
  if (previous && previous.wabaId !== waba_id) {
    await unsubscribeAppFromWaba(previous.wabaId, previous.token).catch((err) =>
      Sentry.captureException(err, { tags: { area: 'sales', flow: 'connect' } })
    )
  }

  // A conexão já está salva: falha nos templates nunca vira 500.
  let failed: { name: string; error: string }[] = []
  try {
    failed = (await ensureWhatsAppTemplates(waba_id, token, SALES_TEMPLATES)).failed
  } catch (err) {
    failed = [{ name: '*', error: err instanceof Error ? err.message : 'erro ao criar templates' }]
  }
  if (failed.length === 0) {
    const { error: seedError } = await admin
      .from('sales_whatsapp_connection')
      .update({ templates_seeded_at: new Date().toISOString() })
      .eq('singleton', true)
    if (seedError) {
      Sentry.captureMessage('Falha ao marcar templates comerciais como criados', {
        level: 'warning',
        tags: { area: 'sales', flow: 'connect' },
        extra: { message: seedError.message },
      })
    }
  } else {
    Sentry.captureMessage('Falha ao criar templates comerciais', {
      level: 'warning',
      tags: { area: 'sales', flow: 'connect' },
      extra: { waba_id, failed },
    })
  }

  return NextResponse.json({ ok: true, whatsappNumber: info.displayPhoneNumber })
}

// Desconecta: apaga só a conexão; leads e histórico ficam.
export async function DELETE() {
  const auth = await requireMedscaleAdmin()
  if ('error' in auth) return auth.error

  const conn = await getSalesConnection()
  if (conn) {
    await unsubscribeAppFromWaba(conn.wabaId, conn.token).catch((err) =>
      Sentry.captureException(err, { tags: { area: 'sales', flow: 'disconnect' } })
    )
  }
  const { error } = await createAdminClient().from('sales_whatsapp_connection').delete().eq('singleton', true)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  invalidateSalesConnectionCache()
  return NextResponse.json({ ok: true })
}
