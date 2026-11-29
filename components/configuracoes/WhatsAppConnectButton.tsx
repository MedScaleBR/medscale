'use client'

import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { loadFbSdk } from '@/lib/meta/fb-sdk'
import { friendlyErrorMessage } from '@/lib/friendly-errors'

interface Props {
  isConnected: boolean
  /** número conectado pelo app do WhatsApp Business (Coexistence) */
  isCoexistence: boolean
  whatsappNumber: string | null
  /** false quando faltam NEXT_PUBLIC_META_APP_ID / config do Embedded Signup */
  isConfigured: boolean
  appId: string
  configId: string
  /** rota que recebe { code, waba_id, phone_number_id } — padrão: fluxo da Clara */
  endpoint?: string
  /** para onde ir depois de conectar */
  successHref?: string
  /** false = só número novo na Cloud API (sem opção de app do WhatsApp Business) */
  allowCoexistence?: boolean
}

// A Meta não deixa desregistrar pela API um número em Coexistence: o nosso
// "Desconectar" só tira a Clara do WABA; o vínculo em si sai pelo app.
const INSTRUCAO_DESCONEXAO_COEXISTENCE =
  'Para desvincular o número da Meta de vez, abra o app do WhatsApp Business e vá em Configurações > Conta > Plataforma comercial.'

// Allowlist exata: `endsWith('facebook.com')` aceitaria `evilfacebook.com`, que
// qualquer um registra, e o forjador passaria waba_id/phone_number_id nossos.
const ORIGENS_META = ['https://www.facebook.com', 'https://web.facebook.com']

export function WhatsAppConnectButton({
  isConnected,
  isCoexistence,
  whatsappNumber,
  isConfigured,
  appId,
  configId,
  endpoint = '/api/whatsapp/embedded-signup',
  successHref = '/configuracoes?whatsapp=connected',
  allowCoexistence = true,
}: Props) {
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const sessionInfo = useRef<{ waba_id?: string; phone_number_id?: string; coexistence?: boolean }>({})
  // Distingue desistência do usuário de popup que nunca abriu: sem isso as duas
  // terminam no mesmo callback sem `code` e o botão fica mudo.
  const cancelled = useRef(false)

  // O popup do Embedded Signup devolve WABA e Phone Number ID por postMessage —
  // o callback do FB.login traz só o `code`. Precisamos dos dois lados.
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!ORIGENS_META.includes(event.origin)) return
      try {
        const data = JSON.parse(event.data)
        if (data.type !== 'WA_EMBEDDED_SIGNUP') return
        if (data.event === 'FINISH') sessionInfo.current = data.data ?? {}
        // Coexistence termina com outro evento e manda só o waba_id — o número
        // o backend busca no próprio WABA.
        if (data.event === 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING') {
          sessionInfo.current = { ...(data.data ?? {}), coexistence: true }
        }
        if (data.event === 'FINISH_ONLY_WABA') {
          setError('A conta foi criada, mas nenhum número foi adicionado. Conecte de novo e escolha um número.')
          cancelled.current = true
          setLoading(false)
        }
        if (data.event === 'CANCEL') {
          cancelled.current = true
          setLoading(false)
        }
        if (data.event === 'ERROR') {
          setError(data.data?.error_message ?? 'A Meta interrompeu a conexão.')
          setLoading(false)
        }
      } catch {
        // mensagens de outros produtos da Meta trafegam no mesmo canal
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [])

  // Carrega o SDK antes de qualquer clique. Dentro do handler o download
  // consumiria a ativação do gesto e o Chrome bloquearia o popup em silêncio.
  const [sdkReady, setSdkReady] = useState(false)
  useEffect(() => {
    if (!isConfigured || isConnected) return
    let ativo = true
    loadFbSdk(appId)
      .then(() => {
        if (ativo) setSdkReady(true)
      })
      .catch((err: unknown) => {
        if (ativo) setError(err instanceof Error ? err.message : 'Falha ao carregar o SDK do Facebook.')
      })
    return () => {
      ativo = false
    }
  }, [isConfigured, isConnected, appId])

  const handleConnect = () => {
    if (!window.FB) {
      setError('O SDK do Facebook ainda não carregou. Aguarde um instante e tente de novo.')
      return
    }
    setLoading(true)
    setError(null)
    sessionInfo.current = {}
    cancelled.current = false
    const finishSignup = async (response: { authResponse?: { code?: string } }) => {
      const code = response.authResponse?.code
      const { waba_id, phone_number_id, coexistence } = sessionInfo.current
      if (!code || !waba_id || (!phone_number_id && !coexistence)) {
        // Desistência é silenciosa; qualquer outro caminho sem dados é
        // falha real (popup bloqueado, fluxo interrompido) e precisa
        // aparecer — foi o que escondeu esse bug até agora.
        if (!cancelled.current) {
          setError(
            'A conexão não foi concluída. Se nenhuma janela da Meta abriu, libere os popups deste site no navegador e tente de novo.'
          )
        }
        setLoading(false)
        return
      }
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, waba_id, phone_number_id, coexistence }),
      })
      const json = await res.json()
      if (!res.ok) {
        setError(json.error ?? 'Não foi possível concluir a conexão.')
        setLoading(false)
        return
      }
      // Navegação de página inteira: precisa recarregar os dados do servidor
      // (workspace.whatsappNumber, whatsappConnected) que vêm por props do page.tsx.
      window.location.href = successHref
    }
    try {
      window.FB.login(
        // O SDK valida o tipo do callback e rejeita async function
        // ("Expression is of type asyncfunction, not function"), dentro de uma
        // promise — sem stack útil e sem erro na tela. Tem que ser função comum.
        (response) => {
          finishSignup(response).catch((err: unknown) => {
            setError(err instanceof Error ? err.message : 'Falha ao concluir a conexão.')
            setLoading(false)
          })
        },
        {
          config_id: configId,
          response_type: 'code',
          override_default_response_type: true,
          // featureType habilita o Coexistence: o cliente conecta o número que já
          // usa no app do WhatsApp Business em vez de ser obrigado a migrar para
          // um número novo. Sem isso a tela de seleção de WABA nunca oferece a
          // opção "conectar conta existente do WhatsApp Business app".
          extras: allowCoexistence
            ? { sessionInfoVersion: '3', featureType: 'whatsapp_business_app_onboarding' }
            : { sessionInfoVersion: '3' },
        }
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao iniciar a conexão.')
      setLoading(false)
    }
  }

  const handleDisconnect = async () => {
    const aviso = 'Desconectar o WhatsApp? A Clara para de responder os pacientes.'
    if (!confirm(isCoexistence ? `${aviso}\n\n${INSTRUCAO_DESCONEXAO_COEXISTENCE}` : aviso)) return
    setLoading(true)
    await fetch('/api/bot/onboarding/disconnect', { method: 'DELETE' })
    window.location.reload()
  }

  if (isConnected) {
    return (
      <div className="space-y-2">
        <div className="flex items-center gap-3">
          <Badge className="border-none bg-green-50 text-green-700">
            ✓ Conectado{whatsappNumber ? ` — ${whatsappNumber}` : ''}
          </Badge>
          <Button
            variant="outline"
            size="sm"
            onClick={handleDisconnect}
            disabled={loading}
            className="border-red-200 text-red-500 hover:text-red-700"
          >
            Desconectar
          </Button>
        </div>
        {isCoexistence && (
          <p className="text-xs text-gray-400">
            Este número continua funcionando no app do WhatsApp Business. {INSTRUCAO_DESCONEXAO_COEXISTENCE}
          </p>
        )}
      </div>
    )
  }

  return (
    <div className="space-y-2">
      <Button
        onClick={handleConnect}
        disabled={loading || !isConfigured || !sdkReady}
        className="bg-[var(--cyan)] font-medium text-[var(--navy-dark)] hover:bg-[var(--cyan-dark)]"
      >
        {!isConfigured
          ? 'Integração em aprovação na Meta'
          : loading
            ? 'Conectando...'
            : !sdkReady
              ? 'Carregando...'
              : 'Conectar WhatsApp'}
      </Button>
      {error && <p className="text-sm text-red-500">{friendlyErrorMessage(error, "Não foi possível conectar o WhatsApp. Tente novamente. Se o problema continuar, entre em contato com o suporte.")}</p>}
    </div>
  )
}
