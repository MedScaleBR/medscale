'use client'

import { useEffect, useState } from 'react'
import { Bell, BellOff } from 'lucide-react'
import { getSubscriptionStatus, subscribeToPush, unsubscribeFromPush, type SubscriptionStatus } from '@/lib/push/client'

function isIos(): boolean {
  return /iPhone|iPad|iPod/.test(navigator.userAgent)
}

function isStandalone(): boolean {
  return window.matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true
}

export function PushSetup() {
  const [status, setStatus] = useState<SubscriptionStatus | 'loading'>('loading')
  const [needsInstall, setNeedsInstall] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    // No iPhone, push só existe no app salvo na tela de início (iOS 16.4+).
    let ativo = true
    const precisaInstalar = isIos() && !isStandalone()
    const lerStatus = precisaInstalar ? Promise.resolve(null) : getSubscriptionStatus()
    lerStatus.then((s) => {
      if (!ativo) return
      if (s === null) setNeedsInstall(true)
      else setStatus(s)
    })
    return () => {
      ativo = false
    }
  }, [])

  if (needsInstall) {
    return (
      <p className="max-w-xs text-xs text-gray-500">
        Para receber notificações no iPhone: Safari → Compartilhar → Adicionar à Tela de Início, e abra pelo ícone.
      </p>
    )
  }
  if (status === 'loading' || status === 'unsupported') return null
  if (status === 'denied') return <p className="text-xs text-gray-500">Notificações bloqueadas nas configurações do aparelho.</p>

  const toggle = async () => {
    setError(null)
    try {
      if (status === 'subscribed') {
        await unsubscribeFromPush({ path: '/api/admin/sales/push', method: 'DELETE' })
        setStatus('unsubscribed')
      } else {
        await subscribeToPush('/api/admin/sales/push')
        setStatus('subscribed')
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Falha ao ativar notificações.')
      setStatus(await getSubscriptionStatus())
    }
  }

  return (
    <div className="flex items-center gap-2">
      <button onClick={toggle} className="flex items-center gap-1 rounded-lg border border-gray-200 px-3 py-1.5 text-sm">
        {status === 'subscribed' ? <BellOff className="h-4 w-4" aria-hidden /> : <Bell className="h-4 w-4" aria-hidden />}
        {status === 'subscribed' ? 'Desativar notificações' : 'Ativar notificações'}
      </button>
      {error && <span className="text-xs text-red-600">{error}</span>}
    </div>
  )
}
