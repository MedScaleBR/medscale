'use client'

import { useEffect, useRef } from 'react'
import { useRouter } from 'next/navigation'

const POLL_INTERVAL_MS = 60_000

// Atualiza o layout quando o acesso do usuário muda no servidor (atribuído a
// uma nova account, papel/módulos/unidades alterados). Checa ao voltar para a
// aba e a cada minuto enquanto ela está visível; se a assinatura do servidor
// diferir da usada no último render, dá router.refresh() — o layout é
// re-renderizado com as memberships novas, sem precisar sair e entrar.
export function MembershipWatcher({ signature }: { signature: string }) {
  const router = useRouter()
  const current = useRef(signature)
  const refreshing = useRef(false)

  useEffect(() => {
    current.current = signature
    refreshing.current = false
  }, [signature])

  useEffect(() => {
    let cancelled = false

    async function check() {
      if (document.visibilityState !== 'visible' || refreshing.current) return
      try {
        const res = await fetch('/api/session/signature', { cache: 'no-store' })
        if (!res.ok || cancelled) return
        const { signature: latest } = (await res.json()) as { signature: string }
        if (latest !== current.current) {
          refreshing.current = true
          current.current = latest
          router.refresh()
        }
      } catch {
        // offline / erro transitório — tenta de novo no próximo ciclo
      }
    }

    const onVisible = () => {
      if (document.visibilityState === 'visible') void check()
    }

    const interval = window.setInterval(check, POLL_INTERVAL_MS)
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', onVisible)
    return () => {
      cancelled = true
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', onVisible)
    }
  }, [router])

  return null
}
