'use client'

import { useState } from 'react'
import Link from 'next/link'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog'
import { Plus, Star, Trash2 } from 'lucide-react'
import { applyCep, CEP_ADDRESS_HINT, lookupCep, maskCep } from '@/lib/cep'
import { friendlyErrorMessage } from '@/lib/friendly-errors'
import type { Database } from '@/types/database'

type WorkspaceRow = Pick<
  Database['public']['Tables']['workspaces']['Row'],
  'id' | 'name' | 'slug' | 'address' | 'city' | 'state' | 'zip_code' | 'is_active' | 'is_default' | 'display_order'
>

const EMPTY_FORM = { name: '', address: '', city: '', state: '', zip_code: '' }

interface WorkspacesClientProps {
  initialWorkspaces: WorkspaceRow[]
  canManage: boolean
  apiBase?: string // '/api/workspaces' (padrão) ou '/api/admin/accounts/<id>/workspaces'
  // true em /locais: o nome da unidade abre a página de detalhe; o admin não usa
  linkToDetail?: boolean
  // true em /locais (owner/admin): mostra "Excluir unidade". A unidade é
  // arquivada; consultas e histórico continuam guardados.
  canDelete?: boolean
}

export function WorkspacesClient({
  initialWorkspaces,
  canManage,
  apiBase = '/api/workspaces',
  linkToDetail = false,
  canDelete = false,
}: WorkspacesClientProps) {
  const [workspaces, setWorkspaces] = useState(initialWorkspaces)
  const [open, setOpen] = useState(false)
  const [form, setForm] = useState(EMPTY_FORM)
  const [saving, setSaving] = useState(false)
  const [cepLoading, setCepLoading] = useState(false)
  const [cepError, setCepError] = useState(false)
  // Rua que o CEP trouxe: enquanto o endereço for só ela, falta o número.
  const [cepAddress, setCepAddress] = useState('')
  const [toDelete, setToDelete] = useState<WorkspaceRow | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)

  const activeCount = workspaces.filter((w) => w.is_active).length

  const closeDelete = () => {
    setToDelete(null)
    setDeleteError(null)
  }

  const handleDelete = async () => {
    if (!toDelete) return
    setDeleting(true)
    setDeleteError(null)
    try {
      const res = await fetch(`${apiBase}/${toDelete.id}`, { method: 'DELETE' })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        setDeleteError(friendlyErrorMessage(body.error, 'Não foi possível excluir a unidade. Tente novamente.'))
        return
      }
      const removedId = toDelete.id
      const newDefaultId: string | null = body.newDefaultId ?? null
      setWorkspaces((prev) =>
        prev
          .filter((w) => w.id !== removedId)
          .map((w) => (newDefaultId ? { ...w, is_default: w.id === newDefaultId } : w))
      )
      closeDelete()
    } finally {
      setDeleting(false)
    }
  }

  const handleCepChange = async (raw: string) => {
    const { digits, masked } = maskCep(raw)
    setForm((f) => ({ ...f, zip_code: masked }))
    setCepError(false)
    if (digits.length !== 8) return

    setCepLoading(true)
    const found = await lookupCep(digits)
    setCepLoading(false)
    if (!found) {
      setCepError(true)
      return
    }
    setForm((f) => applyCep(f, found))
    setCepAddress(found.address)
  }

  const handleCreate = async () => {
    if (!form.name) return
    setSaving(true)
    try {
      const res = await fetch(apiBase, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      })
      if (res.ok) {
        const created = await res.json()
        setWorkspaces((prev) => [...prev, created])
        setForm(EMPTY_FORM)
        setOpen(false)
      }
    } finally {
      setSaving(false)
    }
  }

  const handleSetDefault = async (id: string) => {
    const res = await fetch(`${apiBase}/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ is_default: true }),
    })
    if (res.ok) {
      setWorkspaces((prev) => prev.map((w) => ({ ...w, is_default: w.id === id })))
    }
  }

  return (
    <div className="space-y-4">
      {canManage && (
        <div className="flex justify-end">
          <Button
            onClick={() => setOpen(true)}
            className="gap-2 bg-[var(--cyan)] text-[var(--navy-dark)] hover:bg-[var(--cyan-dark)]"
          >
            <Plus className="h-4 w-4" />
            Nova unidade
          </Button>
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {workspaces.map((w) => (
          <div key={w.id} className="rounded-xl border border-[var(--navy-06)] bg-white p-5 shadow-[var(--shadow-sm)]">
            <div className="flex items-start justify-between gap-2">
              {linkToDetail ? (
                <Link href={`/locais/${w.id}`} className="font-medium text-gray-900 hover:text-[var(--cyan-dark)] hover:underline">
                  {w.name}
                </Link>
              ) : (
                <p className="font-medium text-gray-900">{w.name}</p>
              )}
              {w.is_default && <Badge className="border-none bg-[var(--cyan-10)] text-[var(--cyan-dark)]">Padrão</Badge>}
              {!w.is_active && <Badge className="border-none bg-gray-100 text-gray-500">Excluída</Badge>}
            </div>
            {(w.address || w.city) && (
              <p className="mt-1 text-xs text-gray-400">
                {[w.address, w.city, w.state].filter(Boolean).join(', ')}
                {w.zip_code ? ` — ${w.zip_code}` : ''}
              </p>
            )}
            {canManage && w.is_active && (!w.is_default || (canDelete && activeCount > 1)) && (
              <div className="mt-3 flex items-center justify-between gap-2">
                {!w.is_default ? (
                  <button
                    onClick={() => handleSetDefault(w.id)}
                    className="flex items-center gap-1 text-xs text-[var(--cyan-dark)] hover:underline"
                  >
                    <Star className="h-3 w-3" />
                    Definir como padrão
                  </button>
                ) : (
                  <span />
                )}
                {canDelete && activeCount > 1 && (
                  <button
                    onClick={() => setToDelete(w)}
                    className="flex items-center gap-1 text-xs text-red-500 hover:underline"
                  >
                    <Trash2 className="h-3 w-3" />
                    Excluir
                  </button>
                )}
              </div>
            )}
          </div>
        ))}
      </div>

      <Dialog open={!!toDelete} onOpenChange={(o) => !o && closeDelete()}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Excluir {toDelete?.name}?</DialogTitle>
          </DialogHeader>
          <div className="space-y-2 text-sm text-gray-600">
            <p>
              A unidade some da agenda, das configurações e da Clara. Consultas passadas, pacientes, conversas e
              financeiro continuam guardados.
            </p>
            {toDelete?.is_default && <p>Outra unidade passa a ser a padrão.</p>}
            <p>Só dá para excluir uma unidade sem consultas marcadas daqui para frente.</p>
            {deleteError && <p className="text-xs text-red-500">{deleteError}</p>}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={closeDelete} disabled={deleting}>
              Cancelar
            </Button>
            <Button variant="destructive" onClick={handleDelete} disabled={deleting}>
              {deleting ? 'Excluindo...' : 'Excluir unidade'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Nova unidade</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <Label htmlFor="name">Nome</Label>
              <Input id="name" value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} />
            </div>
            <div>
              <Label htmlFor="zip_code">CEP</Label>
              <Input
                id="zip_code"
                value={form.zip_code}
                onChange={(e) => handleCepChange(e.target.value)}
                placeholder="00000-000"
                inputMode="numeric"
                maxLength={9}
              />
              {cepLoading && <p className="mt-1 text-xs text-gray-400">Buscando endereço...</p>}
              {cepError && <p className="mt-1 text-xs text-red-500">CEP não encontrado</p>}
            </div>
            <div>
              <Label htmlFor="address">Endereço</Label>
              <Input id="address" value={form.address} onChange={(e) => setForm((f) => ({ ...f, address: e.target.value }))} />
              {cepAddress && form.address === cepAddress && (
                <p className="mt-1 text-xs text-amber-600">{CEP_ADDRESS_HINT}</p>
              )}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label htmlFor="city">Cidade</Label>
                <Input id="city" value={form.city} onChange={(e) => setForm((f) => ({ ...f, city: e.target.value }))} />
              </div>
              <div>
                <Label htmlFor="state">Estado</Label>
                <Input id="state" value={form.state} onChange={(e) => setForm((f) => ({ ...f, state: e.target.value }))} />
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button
              onClick={handleCreate}
              disabled={saving}
              className="bg-[var(--cyan)] text-[var(--navy-dark)] hover:bg-[var(--cyan-dark)]"
            >
              {saving ? 'Salvando...' : 'Salvar'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
