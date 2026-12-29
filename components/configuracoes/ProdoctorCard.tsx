'use client'

import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { friendlyErrorMessage } from '@/lib/friendly-errors'
import {
  credentialsEditTransition,
  lastErrorText,
  type CardSelections,
  type CatalogItem,
  type InsurerMapItem,
} from '@/lib/prodoctor/card-state'

export interface ProdoctorUnit {
  workspaceId: string
  name: string
  schedulingMode: string
  isOutsourced: boolean
  connected: boolean
  enabled: boolean
  apiKeyLast4: string | null
  localCodigo: number | null
  localNome: string | null
  usuarioCodigo: number | null
  usuarioNome: string | null
  particularConvenioCodigo: number | null
  particularConvenioNome: string | null
  lastError: string | null
  lastErrorAt: string | null
  lastOkAt: string | null
  /** null: opção indisponível (migration da agenda pendente). */
  agendaSyncEnabled?: boolean | null
  agendaSyncedAt?: string | null
  /** null: opção indisponível (migration da teleconsulta pendente). */
  teleconsultaEnabled?: boolean | null
}

const NONE = '__none__'
const FALLBACK_ERROR = 'Não foi possível concluir esta ação. Tente novamente.'

const isExternal = (u: ProdoctorUnit) => u.schedulingMode === 'external' || u.isOutsourced

async function readJson(res: Response) {
  return (await res.json().catch(() => ({}))) as Record<string, unknown>
}

function withCurrent(items: CatalogItem[], codigo: number | null, nome: string | null): CatalogItem[] {
  if (codigo === null || items.some((i) => i.codigo === codigo)) return items
  return [{ codigo, nome: nome ?? `Código ${codigo}` }, ...items]
}

function UnitPanel({
  unit,
  onSaved,
  onClose,
}: {
  unit: ProdoctorUnit
  onSaved: (u: ProdoctorUnit) => void
  onClose: () => void
}) {
  const external = isExternal(unit)
  const [apiKey, setApiKey] = useState('')
  const [apiPassword, setApiPassword] = useState('')
  const [locais, setLocais] = useState<CatalogItem[]>([])
  const [usuarios, setUsuarios] = useState<CatalogItem[]>([])
  const [convenios, setConvenios] = useState<CatalogItem[]>([])
  const [catalogLoaded, setCatalogLoaded] = useState(false)
  const [insurers, setInsurers] = useState<InsurerMapItem[]>([])
  const [localCodigo, setLocalCodigo] = useState<number | null>(unit.localCodigo)
  const [usuarioCodigo, setUsuarioCodigo] = useState<number | null>(unit.usuarioCodigo)
  const [particular, setParticular] = useState<number | null>(unit.particularConvenioCodigo)
  const [enabled, setEnabled] = useState(unit.enabled)
  const agendaAvailable = unit.agendaSyncEnabled != null
  const [agendaSync, setAgendaSync] = useState(unit.agendaSyncEnabled === true)
  const teleconsultaAvailable = unit.teleconsultaEnabled != null
  const [teleconsulta, setTeleconsulta] = useState(unit.teleconsultaEnabled === true)
  const [busy, setBusy] = useState<'test' | 'save' | 'catalog' | null>(null)
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const [insurerError, setInsurerError] = useState<string | null>(null)
  // Escolhas de antes de começar a digitar chave/senha: voltam se os dois campos forem apagados.
  const [snapshot, setSnapshot] = useState<CardSelections | null>(null)
  // Fixo no momento em que o painel abre: o carregamento inicial não deve rodar de novo
  // quando salvar a chave muda unit.connected (senão sobrescreveria as edições).
  const [initiallyConnected] = useState(unit.connected)
  const credsDirty = apiKey !== '' || apiPassword !== ''

  const base = `/api/prodoctor`

  const fetchCatalog = useCallback(
    async (kind: 'locais' | 'usuarios' | 'convenios') => {
      const res = await fetch(`${base}/catalog/${unit.workspaceId}?kind=${kind}`)
      const json = await readJson(res)
      if (!res.ok) throw new Error(String(json.error ?? FALLBACK_ERROR))
      return (json.items as CatalogItem[]) ?? []
    },
    [base, unit.workspaceId],
  )

  const loadCatalog = useCallback(async () => {
    setBusy('catalog')
    setError(null)
    try {
      const [l, u, c] = await Promise.all([fetchCatalog('locais'), fetchCatalog('usuarios'), fetchCatalog('convenios')])
      setLocais(l)
      setUsuarios(u)
      setConvenios(c)
      setCatalogLoaded(true)
    } catch (err) {
      setError(err instanceof Error ? err.message : FALLBACK_ERROR)
    } finally {
      setBusy(null)
    }
  }, [fetchCatalog])

  // Mapeamento de convênios (lista do MedScale) e, se já há credenciais salvas, o catálogo.
  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const res = await fetch(`${base}/insurer-map/${unit.workspaceId}`)
        const json = await readJson(res)
        if (!res.ok) throw new Error(String(json.error ?? FALLBACK_ERROR))
        if (!cancelled) {
          const items = (json.items as InsurerMapItem[]) ?? []
          setInsurers(items)
          setInsurerError(null)
          // Chegou depois de começar a digitar: a cópia guardada fica com o mapeamento real.
          setSnapshot((s) => (s ? { ...s, insurers: items } : s))
        }
      } catch (err) {
        if (!cancelled) setInsurerError(err instanceof Error ? err.message : FALLBACK_ERROR)
      }
      if (!cancelled && initiallyConnected) await loadCatalog()
    })()
    return () => {
      cancelled = true
    }
  }, [base, unit.workspaceId, initiallyConnected, loadCatalog])

  const applySelections = (s: CardSelections) => {
    setLocalCodigo(s.localCodigo)
    setUsuarioCodigo(s.usuarioCodigo)
    setParticular(s.particular)
    setEnabled(s.enabled)
    setCatalogLoaded(s.catalogLoaded)
    setLocais(s.locais)
    setUsuarios(s.usuarios)
    setConvenios(s.convenios)
    setInsurers(s.insurers)
  }
  // Chave/senha novas podem apontar para outro contrato: os códigos escolhidos antes
  // deixam de valer. Apagar os dois campos devolve as escolhas de antes.
  const onCredentialsChange = (nextKey: string, nextPassword: string) => {
    setApiKey(nextKey)
    setApiPassword(nextPassword)
    const current: CardSelections = {
      localCodigo, usuarioCodigo, particular, enabled, catalogLoaded, locais, usuarios, convenios, insurers,
    }
    const next = credentialsEditTransition({
      wasDirty: credsDirty,
      isDirty: nextKey !== '' || nextPassword !== '',
      current,
      snapshot,
    })
    if (next.selections !== current) {
      applySelections(next.selections)
      setTestResult(null)
      setSaved(false)
    }
    setSnapshot(next.snapshot)
  }
  const onKeyChange = (v: string) => onCredentialsChange(v, apiPassword)
  const onPasswordChange = (v: string) => onCredentialsChange(apiKey, v)

  const nameOf = (list: CatalogItem[], codigo: number | null) =>
    codigo === null ? null : (list.find((i) => i.codigo === codigo)?.nome ?? null)

  const test = async () => {
    setBusy('test')
    setError(null)
    setTestResult(null)
    try {
      const res = await fetch(`${base}/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workspaceId: unit.workspaceId, apiKey, apiPassword }),
      })
      const json = await readJson(res)
      if (!res.ok) throw new Error(String(json.error ?? FALLBACK_ERROR))
      if (json.ok === true) {
        setLocais((json.locais as CatalogItem[]) ?? [])
        setTestResult({ ok: true, text: 'Conectado ao contrato.' })
      } else {
        setTestResult({ ok: false, text: friendlyErrorMessage(String(json.error ?? ''), 'A conexão não funcionou. Confira a chave, a senha e as permissões.') })
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : FALLBACK_ERROR)
    } finally {
      setBusy(null)
    }
  }

  const putConnection = async (extra: Record<string, unknown>) => {
    const res = await fetch(`${base}/connections/${unit.workspaceId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey, apiPassword, ...extra }),
    })
    const json = await readJson(res)
    if (!res.ok) throw new Error(String(json.error ?? FALLBACK_ERROR))
    return json as unknown as ProdoctorUnit
  }

  // As listas de médico e convênios exigem credenciais salvas: salva só a chave e carrega.
  const saveCredentialsAndLoad = async () => {
    setBusy('save')
    setError(null)
    try {
      if (!credsDirty) {
        // Credenciais já salvas: só recarrega as listas.
        await loadCatalog()
        return
      }
      // Credencial nova: zera local, médico, particular e desliga, para nada antigo valer no contrato novo.
      const dto = await putConnection({
        localCodigo: null,
        localNome: null,
        usuarioCodigo: null,
        usuarioNome: null,
        particularConvenioCodigo: null,
        particularConvenioNome: null,
        enabled: false,
      })
      setApiKey('')
      setApiPassword('')
      setSnapshot(null)
      onSaved(dto)
      if (unit.connected) {
        const res = await fetch(`${base}/insurer-map/${unit.workspaceId}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            items: insurers.map((i) => ({ insurerId: i.insurerId, convenioCodigo: null, convenioNome: null })),
          }),
        })
        if (!res.ok) {
          const json = await readJson(res)
          setError(`Chave salva, mas o mapeamento antigo de convênios não foi limpo: ${String(json.error ?? FALLBACK_ERROR)}`)
        }
      }
      await loadCatalog()
    } catch (err) {
      setError(err instanceof Error ? err.message : FALLBACK_ERROR)
    } finally {
      setBusy(null)
    }
  }

  const save = async () => {
    setBusy('save')
    setError(null)
    setSaved(false)
    try {
      const dto = await putConnection({
        localCodigo,
        localNome: nameOf(withCurrent(locais, localCodigo, unit.localNome), localCodigo),
        usuarioCodigo,
        usuarioNome: nameOf(withCurrent(usuarios, usuarioCodigo, unit.usuarioNome), usuarioCodigo),
        particularConvenioCodigo: particular,
        particularConvenioNome: nameOf(withCurrent(convenios, particular, unit.particularConvenioNome), particular),
        enabled: external ? false : enabled && localCodigo !== null && usuarioCodigo !== null,
        // Só com a integração ligada; desligar a opção apaga as importadas.
        ...(agendaAvailable
          ? { agendaSyncEnabled: !external && enabled && localCodigo !== null && usuarioCodigo !== null && agendaSync }
          : {}),
        ...(teleconsultaAvailable
          ? { teleconsultaEnabled: !external && enabled && localCodigo !== null && usuarioCodigo !== null && teleconsulta }
          : {}),
      })
      // Conexão salva: reflete já na tela, mesmo que o mapeamento falhe abaixo.
      setApiKey('')
      setApiPassword('')
      onSaved(dto)
      if (insurers.length > 0 && catalogLoaded) {
        const res = await fetch(`${base}/insurer-map/${unit.workspaceId}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            items: insurers.map((i) => ({
              insurerId: i.insurerId,
              convenioCodigo: i.convenioCodigo,
              convenioNome: i.convenioNome,
            })),
          }),
        })
        const json = await readJson(res)
        if (!res.ok) {
          setError(`Conexão salva, mas o mapeamento de convênios não foi salvo: ${String(json.error ?? FALLBACK_ERROR)}`)
          return
        }
        setInsurerError(null)
      }
      setSaved(true)
    } catch (err) {
      setError(err instanceof Error ? err.message : FALLBACK_ERROR)
    } finally {
      setBusy(null)
    }
  }

  const setInsurerConvenio = (insurerId: string, value: string) => {
    const codigo = value === NONE ? null : Number(value)
    setInsurers((list) =>
      list.map((i) =>
        i.insurerId === insurerId
          ? { ...i, convenioCodigo: codigo, convenioNome: nameOf(convenios, codigo) }
          : i,
      ),
    )
  }

  const canEnable = localCodigo !== null && usuarioCodigo !== null
  const needsCatalog = !unit.connected || credsDirty || !catalogLoaded
  const localItems = withCurrent(locais, localCodigo, unit.localNome)
  const usuarioItems = withCurrent(usuarios, usuarioCodigo, unit.usuarioNome)
  const convenioItems = withCurrent(convenios, particular, unit.particularConvenioNome)
  const keyPlaceholder = unit.apiKeyLast4 ? `••••${unit.apiKeyLast4} — deixe em branco para manter` : ''

  return (
    <div className="mt-3 space-y-4 rounded-lg border border-[var(--navy-06)] bg-gray-50/50 p-4">
      <p className="text-xs text-gray-500">
        No ProDoctor, crie a chave da API Aberta e dê a ela as permissões Acessar, Incluir e Alterar na Agenda.
      </p>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor={`pd-key-${unit.workspaceId}`}>Chave da API</Label>
          <Input
            id={`pd-key-${unit.workspaceId}`}
            type="password"
            autoComplete="off"
            value={apiKey}
            placeholder={keyPlaceholder}
            onChange={(e) => onKeyChange(e.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`pd-pass-${unit.workspaceId}`}>Senha da chave</Label>
          <Input
            id={`pd-pass-${unit.workspaceId}`}
            type="password"
            autoComplete="new-password"
            value={apiPassword}
            placeholder={unit.connected ? '•••• — deixe em branco para manter' : ''}
            onChange={(e) => onPasswordChange(e.target.value)}
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" variant="outline" size="sm" onClick={test} disabled={busy !== null || (!unit.connected && (!apiKey || !apiPassword))}>
          {busy === 'test' ? 'Testando...' : 'Testar conexão'}
        </Button>
        {needsCatalog && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={saveCredentialsAndLoad}
            disabled={busy !== null || (!unit.connected && (!apiKey || !apiPassword))}
          >
            {credsDirty || !unit.connected ? 'Salvar chave e carregar médicos' : 'Carregar médicos e convênios'}
          </Button>
        )}
        {testResult && (
          <span className={`text-xs ${testResult.ok ? 'text-green-600' : 'text-red-600'}`}>
            {testResult.ok ? '✓ ' : ''}{testResult.text}
          </span>
        )}
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label>Local ProDoctor</Label>
          <Select
            value={localCodigo === null ? null : String(localCodigo)}
            onValueChange={(v) => v && setLocalCodigo(Number(v))}
          >
            <SelectTrigger className="w-full"><SelectValue placeholder="Escolha o local" /></SelectTrigger>
            <SelectContent>
              {localItems.map((i) => <SelectItem key={i.codigo} value={String(i.codigo)}>{i.nome}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label>Médico</Label>
          <Select
            value={usuarioCodigo === null ? null : String(usuarioCodigo)}
            onValueChange={(v) => v && setUsuarioCodigo(Number(v))}
          >
            <SelectTrigger className="w-full"><SelectValue placeholder={catalogLoaded ? 'Escolha o médico' : 'Salve a chave para listar'} /></SelectTrigger>
            <SelectContent>
              {usuarioItems.map((i) => <SelectItem key={i.codigo} value={String(i.codigo)}>{i.nome}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="space-y-1.5">
        <Label>Particular é o convênio</Label>
        <Select
          value={particular === null ? NONE : String(particular)}
          onValueChange={(v) => v && setParticular(v === NONE ? null : Number(v))}
        >
          <SelectTrigger className="w-full sm:w-80"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value={NONE}>— não definido</SelectItem>
            {convenioItems.map((i) => <SelectItem key={i.codigo} value={String(i.codigo)}>{i.nome}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>

      {insurerError && (
        <p className="text-xs text-red-600">
          Não foi possível carregar os convênios: {friendlyErrorMessage(insurerError, FALLBACK_ERROR)}
        </p>
      )}
      {insurers.length > 0 && (
        <div>
          <Label>Convênios</Label>
          {!catalogLoaded && <p className="mt-1 text-xs text-gray-400">Salve a chave para listar os convênios do ProDoctor.</p>}
          {catalogLoaded && (
            <div className="mt-2 space-y-2">
              {insurers.map((i) => (
                <div key={i.insurerId} className="flex flex-wrap items-center gap-2">
                  <span className="w-44 shrink-0 truncate text-xs font-medium text-gray-600">{i.insurerName}</span>
                  <span className="text-xs text-gray-400">→</span>
                  <Select
                    value={i.convenioCodigo === null ? NONE : String(i.convenioCodigo)}
                    onValueChange={(v) => v && setInsurerConvenio(i.insurerId, v)}
                  >
                    <SelectTrigger className="w-64"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NONE}>— não atende pelo ProDoctor</SelectItem>
                      {withCurrent(convenios, i.convenioCodigo, i.convenioNome).map((c) => (
                        <SelectItem key={c.codigo} value={String(c.codigo)}>{c.nome}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {external ? (
        <p className="text-xs text-gray-500">
          Esta unidade usa agenda externa ou agendamento terceirizado, por isso o ProDoctor não pode ser ligado nela.
        </p>
      ) : (
        <div className="flex items-center gap-3">
          <Switch checked={enabled && canEnable} onCheckedChange={setEnabled} disabled={!canEnable || busy !== null || credsDirty} />
          <span className="text-sm text-gray-700">Usar o ProDoctor nesta unidade</span>
          {!canEnable && <span className="text-xs text-gray-400">Escolha o local e o médico para ligar.</span>}
        </div>
      )}

      {!external && agendaAvailable && (
        <div className="space-y-1">
          <div className="flex items-center gap-3">
            <Switch
              checked={agendaSync && enabled && canEnable}
              onCheckedChange={setAgendaSync}
              disabled={!enabled || !canEnable || busy !== null || credsDirty}
            />
            <span className="text-sm text-gray-700">Mostrar na agenda as consultas marcadas no ProDoctor</span>
          </div>
          <p className="text-xs text-gray-400">
            Só para consulta: aparecem na /agenda, sem lembrete, cobrança ou cadastro de paciente. Desligar remove as importadas.
            {unit.agendaSyncEnabled && unit.agendaSyncedAt &&
              ` Última atualização: ${new Date(unit.agendaSyncedAt).toLocaleString('pt-BR')}.`}
          </p>
        </div>
      )}

      {!external && teleconsultaAvailable && (
        <div className="space-y-1">
          <div className="flex items-center gap-3">
            <Switch
              checked={teleconsulta && enabled && canEnable}
              onCheckedChange={setTeleconsulta}
              disabled={!enabled || !canEnable || busy !== null || credsDirty}
            />
            <span className="text-sm text-gray-700">Atende teleconsulta</span>
          </div>
          <p className="text-xs text-gray-400">
            A Clara pergunta se a consulta é presencial ou teleconsulta e, na teleconsulta, pede o e-mail do paciente. O link é enviado pelo ProDoctor.
          </p>
        </div>
      )}

      {unit.lastError && (
        <p className="text-xs text-red-600">
          Último erro: {lastErrorText(unit.lastError)}
          {unit.lastErrorAt && ` (${new Date(unit.lastErrorAt).toLocaleString('pt-BR')})`}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          size="sm"
          onClick={save}
          disabled={busy !== null || credsDirty}
          className="bg-[var(--cyan)] text-[var(--navy-dark)] hover:bg-[var(--cyan-dark)]"
        >
          {busy === 'save' ? 'Salvando...' : 'Salvar'}
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={onClose} disabled={busy !== null}>Fechar</Button>
        {saved && <span className="text-xs text-green-600">Salvo com sucesso.</span>}
        {error && <span className="text-xs text-red-600">{friendlyErrorMessage(error, FALLBACK_ERROR)}</span>}
      </div>
    </div>
  )
}

export function ProdoctorCard() {
  const [units, setUnits] = useState<ProdoctorUnit[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [openId, setOpenId] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const res = await fetch('/api/prodoctor/connections')
        const json = await readJson(res)
        if (!res.ok) throw new Error(String(json.error ?? FALLBACK_ERROR))
        if (!cancelled) setUnits((json.units as ProdoctorUnit[]) ?? [])
      } catch (err) {
        if (!cancelled) setLoadError(err instanceof Error ? err.message : FALLBACK_ERROR)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  const update = (u: ProdoctorUnit) => setUnits((list) => (list ?? []).map((x) => (x.workspaceId === u.workspaceId ? u : x)))

  return (
    <div className="rounded-xl border border-[var(--navy-06)] bg-white p-6 shadow-[var(--shadow-sm)]">
      <h2 className="text-sm font-medium text-gray-900">ProDoctor</h2>
      <p className="mt-0.5 text-xs text-gray-400">Use a agenda do ProDoctor como agenda oficial da Clara.</p>

      {loadError && <p className="mt-3 text-xs text-red-500">{friendlyErrorMessage(loadError, FALLBACK_ERROR)}</p>}
      {!units && !loadError && <p className="mt-3 text-xs text-gray-400">Carregando unidades…</p>}

      <div className="mt-3 space-y-3">
        {(units ?? []).map((u) => {
          const status = u.lastError
            ? { dot: 'bg-red-500', text: `Erro: ${lastErrorText(u.lastError)}` }
            : u.enabled
              ? { dot: 'bg-green-500', text: `Conectado · ${u.usuarioNome ?? 'sem médico'} · ${u.localNome ?? 'sem local'}` }
              : u.connected
                ? { dot: 'bg-amber-400', text: 'Chave salva, integração desligada' }
                : { dot: 'bg-gray-300', text: 'Não conectado' }
          return (
            <div key={u.workspaceId}>
              <div className="flex flex-wrap items-center gap-3">
                <span className="w-40 shrink-0 truncate text-xs font-medium text-gray-600">{u.name}</span>
                <span className="flex min-w-0 flex-1 items-center gap-2 text-xs text-gray-500">
                  <span className={`h-2 w-2 shrink-0 rounded-full ${status.dot}`} />
                  <span className="truncate">{status.text}</span>
                </span>
                <Button type="button" variant="outline" size="sm" onClick={() => setOpenId(openId === u.workspaceId ? null : u.workspaceId)}>
                  {openId === u.workspaceId ? 'Fechar' : u.connected ? 'Editar' : 'Conectar'}
                </Button>
              </div>
              {openId === u.workspaceId && <UnitPanel key={u.workspaceId} unit={u} onSaved={update} onClose={() => setOpenId(null)} />}
            </div>
          )
        })}
        {units && units.length === 0 && <p className="text-xs text-gray-400">Nenhuma unidade ativa.</p>}
      </div>
    </div>
  )
}
