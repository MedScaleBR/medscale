// "Impressão digital" do que o usuário logado pode acessar: accounts ativas,
// papel, módulos e unidades liberadas em cada uma. O layout do dashboard é
// renderizado uma vez e o Next não o re-renderiza na navegação client-side —
// então, quando um admin atribui alguém a uma account (ou muda papel/módulos/
// unidades), a pessoa só via a mudança depois de sair e entrar de novo. O
// MembershipWatcher compara esta assinatura com a do servidor e dá
// router.refresh() quando ela muda.

export interface MembershipSignatureRow {
  role: string
  module_overrides: string[] | null
  workspace_ids: string[] | null
  account: {
    id: string
    is_active: boolean
    modules: string[] | null
    workspaces: Array<{ id: string; is_active: boolean }> | null
  } | null
}

const sorted = (values: string[] | null | undefined) => (values ? [...values].sort().join(',') : '*')

export function membershipSignature(rows: MembershipSignatureRow[]): string {
  return rows
    .filter((r) => r.account?.is_active)
    .map((r) => {
      const account = r.account!
      const workspaces = (account.workspaces ?? []).filter((w) => w.is_active).map((w) => w.id)
      return [
        account.id,
        r.role,
        sorted(account.modules),
        sorted(r.module_overrides),
        sorted(r.workspace_ids),
        sorted(workspaces),
      ].join('|')
    })
    .sort()
    .join(';')
}
