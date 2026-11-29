'use client'

import { WhatsAppConnectButton } from '@/components/configuracoes/WhatsAppConnectButton'

export function ConnectCard({ isConfigured, appId, configId }: { isConfigured: boolean; appId: string; configId: string }) {
  return (
    <div className="mx-auto mt-10 max-w-lg rounded-2xl border border-gray-200 bg-white p-6">
      <h1 className="text-lg font-medium text-gray-900">Conectar o número comercial</h1>
      <p className="mt-2 text-sm text-gray-500">
        As conversas com leads ficam aqui, para os três sócios lerem e responderem. Nenhum robô responde por este número.
      </p>
      <ul className="mt-4 list-disc space-y-1 pl-5 text-sm text-gray-600">
        <li>O número não pode estar ativo em nenhum WhatsApp (nem pessoal, nem Business). Se estiver, apague a conta nele antes.</li>
        <li>A Meta confirma o número por SMS ou ligação durante a conexão.</li>
        <li>Depois de conectado, o número só funciona por este painel.</li>
      </ul>
      <div className="mt-6">
        <WhatsAppConnectButton
          isConnected={false}
          isCoexistence={false}
          whatsappNumber={null}
          isConfigured={isConfigured}
          appId={appId}
          configId={configId}
          endpoint="/api/admin/sales/whatsapp/connect"
          successHref="/admin/conversas"
          allowCoexistence={false}
        />
      </div>
    </div>
  )
}
