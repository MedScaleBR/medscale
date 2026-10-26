/**
 * Roda ensureTemplates em todas as accounts com WhatsApp conectado: cria nas
 * WABAs os templates que faltam e registra o status em whatsapp_templates.
 * Idempotente. Em série, uma account por vez.
 *
 *   npm run whatsapp:templates
 *
 * Lê NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY e TOKEN_ENCRYPTION_KEY
 * do .env.local — aponte para o projeto (dev ou prod) que quer ajustar.
 * Log só com ids, nome do template e status.
 */
import { createAdminClient } from '../lib/supabase/server'
import { ensureTemplates } from '../lib/whatsapp/templates/ensure'

async function main() {
  const supabase = createAdminClient()
  const { data: configs, error } = await supabase
    .from('bot_config')
    .select('account_id, waba_id')
    .not('waba_id', 'is', null)
    .order('account_id')

  if (error) throw new Error(error.message)
  if (!configs?.length) {
    console.log('Nenhuma account com WhatsApp conectado.')
    return
  }

  let problems = 0
  for (const c of configs) {
    const results = await ensureTemplates(c.account_id)
    console.log(`account ${c.account_id} (WABA ${c.waba_id})`)
    if (results.length === 0) console.log('  nenhum template necessário (ou falha ao ler a account)')
    for (const r of results) {
      console.log(`  ${r.name}: ${r.status} (${r.action})`)
      if (r.status !== 'approved' && r.status !== 'pending') problems += 1
    }
  }

  if (problems > 0) {
    console.log(`\n${problems} template(s) com problema — veja o /admin.`)
    process.exit(1)
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : 'falhou')
  process.exit(1)
})
