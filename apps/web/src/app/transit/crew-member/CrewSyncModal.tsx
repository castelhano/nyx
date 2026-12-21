'use client'

// Sincronizar operadores: pick a source (Globus) and what to compare → review the differences with
// the crew board before/after (DECISION items — nyx-only states — on top, always confirmed) →
// apply the selected ones → result per item. Rules: docs/integrations/globus/employee-sync.md

import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useQuery } from '@tanstack/react-query'
import {
  CREW_SYNC_GROUPS, CREW_SYNC_GROUP_LABEL, CREW_SYNC_SCOPES, CREW_SYNC_SCOPE_LABEL,
  type CrewSyncChoiceKey, type CrewSyncGroup, type CrewSyncItem, type CrewSyncPreview, type CrewSyncResult, type CrewSyncScope, type CrewSyncSourceInfo,
} from '@nyx/schemas'
import { Button } from '@/components/ui/button'
import { Icons } from '@/lib/icons'
import { apiFetch } from '@/lib/auth'
import { cn, extractError } from '@/lib/utils'
import { useShortcut, useShortcutContext } from '@/lib/keywatch'
import { localToday } from '@/lib/plan-vigence'

const ORIGIN = 'apps/web/src/app/transit/crew-member/CrewSyncModal.tsx'
const BASE   = '/transit/crew-member/sync'

type Step = 'source' | 'review' | 'result'
interface Props { onClose: () => void; onApplied: () => void }

async function call<T>(path: string, body?: unknown): Promise<T> {
  const res = await apiFetch(path, body ? { method: 'POST', body: JSON.stringify(body) } : undefined)
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(extractError(json))
  return json as T
}

const time = (iso: string) => new Date(iso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })

export function CrewSyncModal({ onClose, onApplied }: Props) {
  useShortcutContext('crew_sync_md', 'Atalhos — Sincronizar operadores')
  const [step, setStep] = useState<Step>('source')
  const [sourcePick, setSource] = useState('')
  // null: every branch of the source
  const [branchPick, setBranchIds] = useState<string[] | null>(null)
  const [scopes, setScopes] = useState<CrewSyncScope[]>([...CREW_SYNC_SCOPES])
  const [preview, setPreview] = useState<CrewSyncPreview | null>(null)
  const [checked, setChecked] = useState<Record<string, boolean>>({})
  const [choice, setChoice] = useState<Record<string, CrewSyncChoiceKey>>({})
  const [shiftFrom, setShiftFrom] = useState<Record<string, string>>({})
  const [tab, setTab] = useState<CrewSyncGroup | 'ALL'>('ALL')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<CrewSyncResult | null>(null)

  const { data: sources, error: sourcesError } = useQuery({
    queryKey: ['transit', 'crew-member', 'sync', 'sources'],
    queryFn:  () => call<CrewSyncSourceInfo[]>(`${BASE}/sources`),
  })
  const source = sourcePick || sources?.[0]?.key || ''
  const current = sources?.find(s => s.key === source)
  const branchIds = branchPick ?? current?.branches.map(b => b.id) ?? []

  // ── review state ──
  const items = preview?.items ?? []
  const decisions = items.filter(i => i.group === 'DECISION')
  const others = items.filter(i => i.group !== 'DECISION')
  const groups = CREW_SYNC_GROUPS.filter(g => g !== 'DECISION' && others.some(i => i.group === g))
  const shown = tab === 'ALL' ? others : others.filter(i => i.group === tab)
  const applicable = (i: CrewSyncItem) => !i.blocked
  const selected = items.filter(i => applicable(i) && (i.group === 'DECISION' || checked[i.id]))
  const changes = selected.filter(i => i.group !== 'DECISION' || choice[i.id] === 'apply').length
  const shiftBranches = preview?.branches.filter(b => selected.some(i => i.group === 'SHIFT' && i.branchId === b.id)) ?? []
  const validDates = shiftBranches.every(b => (shiftFrom[b.id] ?? '') >= localToday())

  const board = (() => {
    if (!preview) return null
    const count = (state: Map<string, { active: boolean; shift: string | null }>) => {
      const by: Record<string, number> = {}
      for (const m of state.values()) if (m.active) by[m.shift ?? '—'] = (by[m.shift ?? '—'] ?? 0) + 1
      return by
    }
    const before = new Map(Object.entries(preview.members))
    const after = new Map(before)
    for (const i of selected) {
      const effect = i.group === 'DECISION' ? i.choices?.find(c => c.key === choice[i.id])?.effect ?? {} : i.effect
      const cur = after.get(i.code) ?? { active: false, shift: null }
      after.set(i.code, { active: effect.active ?? cur.active, shift: effect.shift !== undefined ? effect.shift : cur.shift })
    }
    const b = count(before), a = count(after)
    const cols = [...preview.shifts, ...(b['—'] || a['—'] ? ['—'] : [])]
    return { cols, before: b, after: a }
  })()

  async function consult() {
    if (!source || !branchIds.length || !scopes.length) return
    setBusy(`Consultando ${current?.label ?? 'a fonte'}`)
    setError(null)
    try {
      const p = await call<CrewSyncPreview>(`${BASE}/preview`, { source, branchIds, scopes })
      setPreview(p)
      setChecked(Object.fromEntries(p.items.map(i => [i.id, i.checked])))
      setChoice(Object.fromEntries(p.items.filter(i => i.choice).map(i => [i.id, i.choice!])))
      setShiftFrom(Object.fromEntries(p.branches.map(b => [b.id, b.shiftFrom])))
      setTab('ALL')
      setStep('review')
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(null)
    }
  }

  // the source's current crew as a workbook, one tab per branch checked
  async function downloadBoard() {
    if (!current?.hasBoard || !branchIds.length) return
    setBusy('Gerando o quadro atual')
    setError(null)
    try {
      const res = await apiFetch(`${BASE}/board`, { method: 'POST', body: JSON.stringify({ source, branchIds }) })
      if (!res.ok) throw new Error(extractError(await res.json().catch(() => ({}))))
      const url = URL.createObjectURL(await res.blob())
      Object.assign(document.createElement('a'), { href: url, download: `quadro-${source.toLowerCase()}-${localToday()}.xlsx` }).click()
      URL.revokeObjectURL(url)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(null)
    }
  }

  async function apply() {
    if (!preview || !selected.length || !validDates) return
    setBusy('Aplicando')
    setError(null)
    try {
      const r = await call<CrewSyncResult>(`${BASE}/apply`, {
        source, branchIds, scopes, shiftFrom,
        items: selected.map(i => ({ id: i.id, signature: i.signature, ...(i.group === 'DECISION' ? { choice: choice[i.id] } : {}) })),
      })
      setResult(r)
      setStep('result')
      if (r.applied.length) onApplied()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(null)
    }
  }

  function reset() {
    if (!preview) return
    setChecked(Object.fromEntries(preview.items.map(i => [i.id, i.checked])))
    setChoice(Object.fromEntries(preview.items.filter(i => i.choice).map(i => [i.id, i.choice!])))
    setShiftFrom(Object.fromEntries(preview.branches.map(b => [b.id, b.shiftFrom])))
  }

  function back() {
    if (busy) return
    if (step === 'review') setStep('source')
    else onClose()
  }

  useShortcut('alt+g', () => void (step === 'source' ? consult() : step === 'review' ? apply() : onClose()), {
    desc: step === 'source' ? 'Consultar' : step === 'review' ? 'Aplicar' : 'Fechar', icon: Icons.Save, context: 'crew_sync_md', origin: ORIGIN,
  })
  useShortcut('alt+v', back, { desc: step === 'review' ? 'Voltar à fonte' : 'Fechar', icon: Icons.ArrowLeft, context: 'crew_sync_md', origin: ORIGIN })
  useShortcut('alt+l', reset, { desc: 'Restaurar a seleção sugerida', icon: Icons.RotateCcw, context: 'crew_sync_md', origin: ORIGIN, display: false })

  useEffect(() => {
    function onKey(e: KeyboardEvent) { if (e.key === 'Escape' && !busy) onClose() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose, busy])

  const toggleAll = (list: CrewSyncItem[], on: boolean) =>
    setChecked({ ...checked, ...Object.fromEntries(list.filter(applicable).map(i => [i.id, on])) })

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div className="absolute inset-0 bg-black/40" onClick={() => !busy && onClose()} />
      <div className={cn('relative z-10 bg-card border border-border rounded-lg shadow-xl w-full mx-4 max-h-[90vh] flex flex-col', step === 'source' ? 'max-w-lg' : 'max-w-5xl')}>
        <header className="px-6 pt-5 pb-3 border-b border-border flex items-center gap-2">
          <Icons.RefreshCw className="w-4 h-4 text-muted-foreground" />
          <h2 className="text-base font-semibold">Sincronizar operadores</h2>
          {preview && step !== 'source' && <span className="text-sm text-muted-foreground">— {preview.sourceLabel} · consultado {time(preview.fetchedAt)}</span>}
          <span className="ms-auto flex items-center gap-1.5 text-xs text-muted-foreground">
            <span className={cn(step === 'source' && 'text-foreground font-medium')}>1 Fonte</span>
            <Icons.ChevronRight className="w-3 h-3" />
            <span className={cn(step === 'review' && 'text-foreground font-medium')}>2 Revisão</span>
            <Icons.ChevronRight className="w-3 h-3" />
            <span className={cn(step === 'result' && 'text-foreground font-medium')}>3 Resultado</span>
          </span>
        </header>

        <div className="overflow-auto px-6 py-4 space-y-4 min-h-0">
          {sourcesError && <ErrorLine text={sourcesError.message} />}
          {error && <ErrorLine text={error} />}
          {busy && <p className="flex items-center gap-2 text-sm text-muted-foreground"><Icons.Loader2 className="w-4 h-4 animate-spin" />{busy}…</p>}

          {step === 'source' && (
            <div className="space-y-4">
              <label className="block space-y-1">
                <span className="text-sm">Fonte</span>
                <select value={source} autoFocus onChange={e => {
                  setSource(e.target.value)
                  setBranchIds(null)
                }} className="h-9 w-full border border-input rounded-sm bg-input-bg px-2 text-sm">
                  {sources?.map(s => <option key={s.key} value={s.key}>{s.label}</option>)}
                </select>
              </label>
              <fieldset className="space-y-1">
                <legend className="text-sm mb-1">Filiais</legend>
                {current?.branches.length === 0 && <p className="text-xs text-muted-foreground">Nenhuma filial desta fonte no seu acesso.</p>}
                {current?.branches.map(b => (
                  <label key={b.id} className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={branchIds.includes(b.id)} onChange={e => setBranchIds(e.target.checked ? [...branchIds, b.id] : branchIds.filter(x => x !== b.id))} />
                    {b.name}
                  </label>
                ))}
              </fieldset>
              <fieldset className="space-y-1">
                <legend className="text-sm mb-1">Comparar</legend>
                <div className="flex gap-4">
                  {CREW_SYNC_SCOPES.map(s => (
                    <label key={s} className="flex items-center gap-2 text-sm">
                      <input type="checkbox" checked={scopes.includes(s)} onChange={e => setScopes(e.target.checked ? [...scopes, s] : scopes.filter(x => x !== s))} />
                      {CREW_SYNC_SCOPE_LABEL[s]}
                    </label>
                  ))}
                </div>
              </fieldset>
              <p className="text-xs text-muted-foreground">Só consulta: nada muda até você confirmar na revisão.</p>
            </div>
          )}

          {step === 'review' && preview && board && (
            <>
              <table className="text-sm">
                <thead className="text-xs text-muted-foreground">
                  <tr className="[&>th]:px-3 [&>th]:py-1 [&>th]:font-medium [&>th]:text-right">
                    <th className="!text-left">Quadro ativo</th>
                    {board.cols.map(c => <th key={c}>{c === '—' ? 'sem turno' : c}</th>)}
                    <th>Total</th>
                  </tr>
                </thead>
                <tbody>
                  {(['before', 'after'] as const).map(k => {
                    const row = board[k]
                    const total = Object.values(row).reduce((a, b) => a + b, 0)
                    const beforeTotal = Object.values(board.before).reduce((a, b) => a + b, 0)
                    return (
                      <tr key={k} className="[&>td]:px-3 [&>td]:py-1 [&>td]:text-right tabular-nums">
                        <td className="!text-left text-muted-foreground">{k === 'before' ? 'Atual' : 'Após sync'}</td>
                        {board.cols.map(c => (
                          <td key={c} className={cn(k === 'after' && (row[c] ?? 0) !== (board.before[c] ?? 0) && 'font-semibold text-foreground')}>{row[c] ?? 0}</td>
                        ))}
                        <td className={cn('font-medium', k === 'after' && total !== beforeTotal && 'font-semibold')}>{total}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>

              {decisions.length > 0 && (
                <section className="rounded-md border border-amber-500/50 bg-amber-500/5">
                  <h3 className="flex items-center gap-2 px-3 py-2 text-sm font-medium text-amber-700 dark:text-amber-400 border-b border-amber-500/30">
                    <Icons.AlertTriangle className="w-4 h-4" />
                    Estado só do nyx ({decisions.length}): confirme cada um
                  </h3>
                  <table className="w-full text-sm">
                    <tbody>
                      {decisions.map(i => (
                        <tr key={i.id} className="border-b border-amber-500/20 last:border-0 [&>td]:px-3 [&>td]:py-1.5 align-middle">
                          <td className="whitespace-nowrap"><span className="font-mono text-xs text-muted-foreground me-2">{i.code}</span>{i.name}</td>
                          <td className="whitespace-nowrap">{i.current} <Icons.ArrowRight className="inline w-3.5 h-3.5 mx-1 text-muted-foreground" /> fonte: <b className="font-medium">{i.proposed}</b></td>
                          <td className="text-xs text-muted-foreground">{i.note}</td>
                          <td className="whitespace-nowrap text-end">
                            {i.choices?.map(c => (
                              <label key={c.key} className="ms-3 inline-flex items-center gap-1.5 text-xs">
                                <input type="radio" name={i.id} checked={choice[i.id] === c.key} onChange={() => setChoice({ ...choice, [i.id]: c.key })} />
                                {c.label}
                              </label>
                            ))}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </section>
              )}

              {others.length === 0 && decisions.length === 0 && (
                <p className="flex items-center gap-2 text-sm text-muted-foreground py-6 justify-center"><Icons.CheckCircle className="w-4 h-4" />Nenhuma diferença: o nyx está de acordo com a fonte.</p>
              )}

              {others.length > 0 && (
                <>
                  <div className="flex flex-wrap gap-1 border-b border-border">
                    {(['ALL', ...groups] as const).map(g => {
                      const list = g === 'ALL' ? others : others.filter(i => i.group === g)
                      return (
                        <button key={g} type="button" onClick={() => setTab(g)}
                          className={cn('px-3 py-1.5 text-sm -mb-px border-b-2', tab === g ? 'border-foreground font-medium' : 'border-transparent text-muted-foreground hover:text-foreground')}>
                          {g === 'ALL' ? 'Todos' : CREW_SYNC_GROUP_LABEL[g]} <span className="text-xs text-muted-foreground">{list.length}</span>
                        </button>
                      )
                    })}
                  </div>
                  <table className="w-full text-sm">
                    <thead className="text-xs text-muted-foreground">
                      <tr className="[&>th]:py-1.5 [&>th]:px-2 [&>th]:text-left [&>th]:font-medium border-b border-border">
                        <th className="w-8">
                          <input type="checkbox" title="Marcar todos" checked={shown.filter(applicable).length > 0 && shown.filter(applicable).every(i => checked[i.id])}
                            onChange={e => toggleAll(shown, e.target.checked)} />
                        </th>
                        <th>Operador</th><th>Campo</th><th>nyx</th><th>{preview.sourceLabel}</th><th>Obs.</th>
                      </tr>
                    </thead>
                    <tbody>
                      {shown.map(i => (
                        <tr key={i.id} className={cn('border-b border-border/60 [&>td]:py-1.5 [&>td]:px-2 align-middle', (i.blocked || !checked[i.id]) && 'opacity-55')}>
                          <td>{!i.blocked && <input type="checkbox" checked={!!checked[i.id]} onChange={() => setChecked({ ...checked, [i.id]: !checked[i.id] })} />}</td>
                          <td className="whitespace-nowrap"><span className="font-mono text-xs text-muted-foreground me-2">{i.code}</span>{i.name}</td>
                          <td className="whitespace-nowrap text-xs">{CREW_SYNC_GROUP_LABEL[i.group]}</td>
                          <td className="whitespace-nowrap">{i.current ?? '—'}</td>
                          <td className="whitespace-nowrap font-medium">{i.proposed ?? '—'}</td>
                          <td className="text-xs">
                            {i.blocked && <span className="flex items-center gap-1 text-amber-600 dark:text-amber-400"><Icons.AlertCircle className="w-3.5 h-3.5 shrink-0" />{i.blocked}</span>}
                            {i.note && <span className="text-muted-foreground">{i.note}</span>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </>
              )}
            </>
          )}

          {step === 'result' && result && (
            <div className="space-y-3 text-sm">
              <p className="flex items-center gap-2"><Icons.CheckCircle className="w-4 h-4 text-emerald-600" />{result.applied.length} aplicado(s)</p>
              {result.changed.length > 0 && (
                <ResultList tone="amber" title={`${result.changed.length} mudaram desde a consulta (não aplicados): consulte de novo`} rows={result.changed.map(c => ({ ...c, text: '' }))} />
              )}
              {result.failed.length > 0 && (
                <ResultList tone="red" title={`${result.failed.length} com erro`} rows={result.failed.map(f => ({ ...f, text: f.error }))} />
              )}
              {result.applied.length > 0 && <ResultList tone="plain" title="Aplicados" rows={result.applied} />}
            </div>
          )}
        </div>

        <footer className="flex items-center gap-3 px-6 py-3 border-t border-border">
          {step === 'source' && current?.hasBoard && (
            <Button type="button" variant="outline" size="sm" onClick={() => void downloadBoard()} disabled={!!busy || !branchIds.length}
              title={`Baixar os operadores ativos no ${current.label}, com período e folga de hoje`}>
              <Icons.Download className="w-4 h-4" />
              Quadro atual
            </Button>
          )}
          {step === 'review' && shiftBranches.length > 0 && (
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <span className="text-muted-foreground">Turno a partir de</span>
              {shiftBranches.map(b => (
                <label key={b.id} className="flex items-center gap-1.5">
                  {b.name}
                  <input type="date" min={localToday()} value={shiftFrom[b.id] ?? ''} onChange={e => setShiftFrom({ ...shiftFrom, [b.id]: e.target.value })}
                    className={cn('h-7 border rounded-sm bg-input-bg px-1.5', (shiftFrom[b.id] ?? '') >= localToday() ? 'border-input' : 'border-amber-500/60')} />
                </label>
              ))}
            </div>
          )}
          <span className="ms-auto text-xs text-muted-foreground">{step === 'review' && `${changes} alteração(ões) selecionada(s)`}</span>
          {step === 'source' && <>
            <Button type="button" variant="outline" size="sm" onClick={onClose}>Cancelar</Button>
            <Button type="button" size="sm" onClick={() => void consult()} disabled={!!busy || !source || !branchIds.length || !scopes.length}>Consultar</Button>
          </>}
          {step === 'review' && <>
            <Button type="button" variant="outline" size="sm" onClick={back} disabled={!!busy}>Voltar</Button>
            <Button type="button" size="sm" onClick={() => void apply()} disabled={!!busy || !selected.length || !validDates}>
              {changes ? `Aplicar ${changes} alteração(ões)` : 'Confirmar'}
            </Button>
          </>}
          {step === 'result' && <Button type="button" size="sm" onClick={onClose}>Fechar</Button>}
        </footer>
      </div>
    </div>,
    document.body,
  )
}

function ErrorLine({ text }: { text: string }) {
  return <p className="flex gap-2 text-sm text-destructive"><Icons.AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />{text}</p>
}

function ResultList({ title, rows, tone }: { title: string; rows: { id: string; code: string; name: string; text: string }[]; tone: 'amber' | 'red' | 'plain' }) {
  return (
    <section>
      <h3 className={cn('text-sm font-medium mb-1', tone === 'amber' && 'text-amber-600 dark:text-amber-400', tone === 'red' && 'text-destructive')}>{title}</h3>
      <ul className="text-xs space-y-0.5">
        {rows.map(r => (
          <li key={r.id}><span className="font-mono text-muted-foreground me-2">{r.code}</span>{r.name}{r.text && <span className="text-muted-foreground"> · {r.text}</span>}</li>
        ))}
      </ul>
    </section>
  )
}
