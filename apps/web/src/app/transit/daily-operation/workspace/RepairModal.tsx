'use client'

// "Reparar" — the period's pendências fixed changing as little as possible: the server's proposal
// (per target: the option found, or the options to pick from when the crew is short) → editable
// list → summary per day (published days flagged with the crew notified) → confirm. Confirming
// sends the chosen options' steps; the server refuses (409) when the day changed since.

import { Fragment, useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  DAY_REPAIR_LABEL, REPAIR_OPTION_LABEL,
  type CrewRole, type DayRepairKind, type DayRepairProposal, type RepairItem,
} from '@nyx/schemas'
import { Button } from '@/components/ui/button'
import { Icons } from '@/lib/icons'
import { apiFetch } from '@/lib/auth'
import { cn, extractError } from '@/lib/utils'
import { useShortcut, useShortcutContext } from '@/lib/keywatch'
import { WEEKDAY, fmtDay, weekday } from './board'

const ORIGIN = 'apps/web/src/app/transit/daily-operation/workspace/RepairModal.tsx'

// the words of each kind — "Compensar sobra" lists crew members, not pendências
const COPY: Record<DayRepairKind, {
  intro: string; columns: [string, string, string, string]; empty: string; skip: string; picked: (n: number, total: number) => string
  summary: [string, string, string]; confirm: string
}> = {
  crew: {
    intro:   'Primeiro quem está livre; depois trocas com o mínimo de operadores; sem isso, as opções de quadro insuficiente para escolher. Tabelas travadas não mudam.',
    columns: ['Tabela', 'Pendência', 'Hoje', 'Solução'], empty: 'Nenhuma pendência a reparar no período.', skip: '— não reparar —',
    picked:  (n, total) => `${n} de ${total} pendência(s) com solução escolhida`,
    summary: ['Pendências', 'Reparadas', 'Restam'], confirm: 'Confirmar reparo',
  },
  vehicles: {
    intro:   'Primeiro um carro livre do tipo certo; sem isso, um giro com um bloco que aceite o carro que sobrou.',
    columns: ['Bloco', 'Pendência', 'Hoje', 'Solução'], empty: 'Nenhuma pendência a reparar no período.', skip: '— não reparar —',
    picked:  (n, total) => `${n} de ${total} pendência(s) com solução escolhida`,
    summary: ['Pendências', 'Reparadas', 'Restam'], confirm: 'Confirmar reparo',
  },
  surplus: {
    intro:   'Por turno, tantos quantos sobraram: o pedido do operador para o dia primeiro, depois quem tem mais horas no banco (saldo do mês anterior primeiro; encostada na folga pesa a favor) recebe folga compensada, e a tabela dele vai para a sobra — livre, ou por troca, mexendo no mínimo. Só entra quem a sobra consegue cobrir. Tabelas travadas e operadores fixos não mudam.',
    columns: ['Operador', 'Turno · banco', 'Tabela', 'Quem assume'], empty: 'Nenhuma sobra a compensar no dia.', skip: '— não compensar —',
    picked:  n => `${n} folga(s) compensada(s) escolhida(s)`,
    summary: ['Propostas', 'Compensadas', 'Fora'], confirm: 'Confirmar compensação',
  },
}

// Compensar sobra — the note of a folga the crew member asked for (surplus-repair.calc.ts), set apart
const REQUEST_NOTE = 'a pedido do operador'

// Compensar sobra — the ones the generator wouldn't give, apart: unmarked, the user confirms
const GROUP_COPY: Record<NonNullable<RepairItem['group']>, { title: string; text: string }> = {
  RULE:     { title: 'Fora da regra', text: 'a folga compensada não fica encostada numa folga do operador (configuração: obrigatório encostar). Marque as que quer dar mesmo assim.' },
  RESERVED: { title: 'Reservados para pedido', text: 'o operador pediu folga compensada nos próximos dias e o saldo não cobre as duas. Marque para dar agora mesmo assim.' },
}

export interface RepairRequest { kind: DayRepairKind; from: string; to: string; onlyId?: string }

interface Props extends RepairRequest {
  branchId: string
  role:     CrewRole
  canApply: boolean
  onApplied: (changed: number) => void
  onClose:  () => void
}

async function post<T>(path: string, body: unknown): Promise<T> {
  const res = await apiFetch(path, { method: 'POST', body: JSON.stringify(body) })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(extractError(json))
  return json as T
}

export function RepairModal({ kind, from, to, onlyId, branchId, role, canApply, onApplied, onClose }: Props) {
  useShortcutContext('day_repair_md', `Atalhos — ${DAY_REPAIR_LABEL[kind]}`)
  const ctx = { branchId, role, from, to }
  // Compensar sobra: who the user left out of this proposal ("Próximo") — the next in the bank's
  // order takes his place; nothing kept once the modal closes
  const [excluded, setExcluded] = useState<{ id: string; label: string }[]>([])
  const proposeCtx = { ...ctx, exclude: excluded.map(e => e.id) }
  const { data, error: proposeError, isFetching } = useQuery<DayRepairProposal>({
    queryKey: ['transit', 'day-repair', kind, proposeCtx],
    queryFn:  () => post(`/transit/day-repair/${kind}/propose`, proposeCtx),
    gcTime:   0,
    // the list stays while the next proposal comes
    placeholderData: prev => prev,
  })
  const items = useMemo(() => (data?.items ?? []).filter(i => !onlyId || i.id === onlyId), [data, onlyId])

  // the option chosen per item — undefined: as proposed
  const [chosen, setChosen] = useState<Record<string, number | null>>({})
  const [step, setStep]     = useState<'list' | 'preview'>('list')
  const [busy, setBusy]     = useState(false)
  const [error, setError]   = useState<string | null>(null)
  const pick = (it: RepairItem) => (it.id in chosen ? chosen[it.id] : it.proposed)
  const picked = items.flatMap(it => { const k = pick(it); return k == null ? [] : [{ it, option: it.options[k] }] })

  const days = [...new Set(items.map(i => i.date))].sort()
  // a crew member / car chosen twice on a day
  const clash = useMemo(() => {
    const seen = new Set<string>(), out = new Set<string>()
    for (const { it, option } of picked) {
      for (const s of option.steps) {
        const who = s.type === 'crew' ? s.to : s.type === 'vehicle' ? s.to : null
        if (!who) continue
        const k = `${it.date}|${who}`
        if (seen.has(k)) out.add(it.date)
        seen.add(k)
      }
    }
    return out
  }, [picked])

  async function next() {
    if (busy || !picked.length) return
    setError(null)
    if (step === 'list') { setStep('preview'); return }
    if (!canApply || clash.size) return
    setBusy(true)
    try {
      const res = await post<{ changed: number }>(`/transit/day-repair/${kind}/apply`, { ...ctx, steps: picked.flatMap(p => p.option.steps) })
      onApplied(res.changed)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao aplicar')
      setBusy(false)
    }
  }
  const reset = () => { setChosen({}); setExcluded([]); setStep('list'); setError(null) }
  // the crew member an item of Compensar sobra gives the folga to
  const compMember = (it: RepairItem) => {
    const s = it.options[0]?.steps.find(x => x.type === 'compOffAdd')
    return s?.type === 'compOffAdd' ? s.crewMemberId : null
  }
  const leaveOut = (it: RepairItem) => {
    const id = compMember(it)
    if (id) setExcluded(list => [...list, { id, label: it.label }])
  }

  useShortcut('alt+g', () => void next(), { desc: step === 'list' ? 'Resumo' : 'Confirmar reparo', icon: Icons.Save, context: 'day_repair_md', origin: ORIGIN })
  useShortcut('alt+l', reset, { desc: 'Voltar à proposta', icon: Icons.RotateCcw, context: 'day_repair_md', origin: ORIGIN, display: false })
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  const row = (it: RepairItem) => {
    const k = pick(it)
    const option = k == null ? null : it.options[k]
    return (
      <tr key={it.id} className="border-b border-border/60 [&>td]:py-1.5 [&>td]:px-2 align-top">
        <td className="whitespace-nowrap font-medium">{it.label}{days.length === 1 && it.published && <PublishedBadge />}</td>
        <td className="text-xs text-muted-foreground">{it.reason}</td>
        <td className="text-xs whitespace-nowrap">{it.current ?? <span className="text-muted-foreground">—</span>}</td>
        <td>
          {it.options.length ? (
            <div className="space-y-1">
              <div className="flex items-center gap-1.5">
                {it.group ? (
                  // out of the rule: one option, the user marks it to confirm
                  <label className="flex flex-1 items-center gap-2 text-xs cursor-pointer">
                    <input type="checkbox" checked={k != null} onChange={e => setChosen({ ...chosen, [it.id]: e.target.checked ? 0 : null })} className="accent-amber-600" />
                    <span>{REPAIR_OPTION_LABEL[it.options[0].kind]}: {it.options[0].text}</span>
                  </label>
                ) : (
                  <select value={k ?? ''} onChange={e => setChosen({ ...chosen, [it.id]: e.target.value === '' ? null : Number(e.target.value) })}
                    className={cn('h-7 w-full border rounded-sm text-xs bg-input-bg px-1.5', k == null ? 'border-amber-500/60 text-muted-foreground' : 'border-input')}>
                    <option value="">{it.proposed == null ? '— escolher (quadro insuficiente) —' : COPY[kind].skip}</option>
                    {it.options.map((o, i) => <option key={i} value={i}>{REPAIR_OPTION_LABEL[o.kind]}: {o.text}</option>)}
                  </select>
                )}
                {kind === 'surplus' && compMember(it) && (
                  <Button type="button" size="sm" variant="outline" className="h-7 text-xs shrink-0" disabled={isFetching}
                    title="Deixar este operador fora da proposta — o próximo do turno, pela ordem do banco, entra no lugar"
                    onClick={() => leaveOut(it)}>
                    Próximo
                  </Button>
                )}
              </div>
              {(option ?? (it.group ? it.options[0] : null))?.notes.length ? (
                <div className="flex flex-wrap gap-1">
                  {(option ?? it.options[0]).notes.map(n => (
                    <span key={n} className={cn('rounded-sm px-1.5 py-0.5 text-[11px]', n === REQUEST_NOTE ? 'bg-accent text-accent-foreground font-medium' : 'bg-muted text-muted-foreground')}>{n}</span>
                  ))}
                </div>
              ) : null}
            </div>
          ) : <span className="text-xs text-muted-foreground">{it.unsolved ?? 'sem solução'}</span>}
        </td>
      </tr>
    )
  }

  const solvedOn = (d: string) => picked.filter(p => p.it.date === d).length
  const affectedOn = (d: string) => new Set(picked.filter(p => p.it.date === d).flatMap(p => p.option.affected)).size
  const publishedDays = days.filter(d => items.some(i => i.date === d && i.published) && solvedOn(d) > 0)

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div className="absolute inset-0 bg-black/40" onClick={onClose} />
      <div className="relative z-10 bg-card border border-border rounded-lg shadow-xl w-full max-w-5xl mx-4 max-h-[88vh] flex flex-col">
        <header className="px-6 pt-5 pb-3 space-y-1 border-b border-border">
          <div className="flex items-center gap-2">
            <Icons.Wrench className="w-4 h-4 text-muted-foreground" />
            <h2 className="text-base font-semibold">Reparar · {DAY_REPAIR_LABEL[kind]}</h2>
            <span className="text-sm text-muted-foreground">— {from === to ? fmtDay(from) : `${fmtDay(from)} a ${fmtDay(to)}`}</span>
            <span className="ms-auto flex items-center gap-1.5 text-xs text-muted-foreground">
              <span className={cn(step === 'list' && 'text-foreground font-medium')}>1 Proposta</span>
              <Icons.ChevronRight className="w-3 h-3" />
              <span className={cn(step === 'preview' && 'text-foreground font-medium')}>2 Resumo</span>
            </span>
          </div>
          <p className="text-xs text-muted-foreground">{COPY[kind].intro}</p>
        </header>

        <div className="overflow-auto px-6 py-4 space-y-4">
          {isFetching && <p className="text-sm text-muted-foreground">Calculando a proposta…</p>}
          {proposeError && <p className="flex gap-2 text-sm text-destructive"><Icons.AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />{proposeError instanceof Error ? proposeError.message : 'Erro'}</p>}
          {data && !items.length && <p className="text-sm text-muted-foreground">{COPY[kind].empty}</p>}
          {step === 'list' && excluded.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs">
              <span className="text-muted-foreground">Fora desta proposta:</span>
              {excluded.map(e => (
                <span key={e.id} className="inline-flex items-center gap-1 rounded-sm bg-card border border-border px-1.5 py-0.5">
                  {e.label}
                  <button type="button" title="Trazer de volta" className="text-muted-foreground hover:text-foreground"
                    onClick={() => setExcluded(list => list.filter(x => x.id !== e.id))}>
                    <Icons.X className="w-3 h-3" />
                  </button>
                </span>
              ))}
            </div>
          )}

          {step === 'list' && items.length > 0 && (
            <table className="w-full text-sm">
              <thead className="text-xs text-muted-foreground">
                <tr className="[&>th]:py-1.5 [&>th]:px-2 [&>th]:text-left [&>th]:font-medium border-b border-border">
                  <th>{COPY[kind].columns[0]}</th><th>{COPY[kind].columns[1]}</th><th>{COPY[kind].columns[2]}</th><th className="w-[45%]">{COPY[kind].columns[3]}</th>
                </tr>
              </thead>
              <tbody>
                {days.map(d => (
                  <Fragment key={d}>
                    {days.length > 1 && (
                      <tr><td colSpan={4} className="pt-3 pb-1 px-2 text-xs font-medium">
                        {WEEKDAY[weekday(d)]} {fmtDay(d)}
                        {items.some(i => i.date === d && i.published) && <PublishedBadge />}
                      </td></tr>
                    )}
                    {items.filter(i => i.date === d && !i.group).map(row)}
                    {(['RULE', 'RESERVED'] as const).map(g => {
                      const list = items.filter(i => i.date === d && i.group === g)
                      return list.length > 0 && (
                        <Fragment key={g}>
                          <tr><td colSpan={4} className="pt-4 pb-1.5 px-0">
                            <p className="flex gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
                              <Icons.AlertTriangle className="w-4 h-4 shrink-0" />
                              <span><span className="font-medium">{GROUP_COPY[g].title}</span> — {GROUP_COPY[g].text}</span>
                            </p>
                          </td></tr>
                          {list.map(row)}
                        </Fragment>
                      )
                    })}
                  </Fragment>
                ))}
              </tbody>
            </table>
          )}

          {step === 'preview' && (
            <div className="space-y-3">
              <table className="w-full text-sm tabular-nums">
                <thead className="text-xs text-muted-foreground">
                  <tr className="[&>th]:py-1.5 [&>th]:px-2 [&>th]:font-medium border-b border-border">
                    <th className="text-left">Dia</th><th className="text-right">{COPY[kind].summary[0]}</th><th className="text-right">{COPY[kind].summary[1]}</th><th className="text-right">{COPY[kind].summary[2]}</th><th className="text-right">Operadores afetados</th><th />
                  </tr>
                </thead>
                <tbody>
                  {days.map(d => {
                    const total = items.filter(i => i.date === d && (!i.group || pick(i) != null)).length
                    return (
                      <tr key={d} className="border-b border-border/60 [&>td]:py-1.5 [&>td]:px-2">
                        <td>{WEEKDAY[weekday(d)]} {fmtDay(d)}</td>
                        <td className="text-right">{total}</td>
                        <td className="text-right text-emerald-600 dark:text-emerald-400">{solvedOn(d)}</td>
                        <td className="text-right">{total - solvedOn(d)}</td>
                        <td className="text-right">{kind !== 'vehicles' ? affectedOn(d) : '—'}</td>
                        <td className="text-right">
                          {items.some(i => i.date === d && i.published) && solvedOn(d) > 0 && <PublishedBadge />}
                          {clash.has(d) && <span className="ms-2 text-xs text-destructive">mesmo {kind !== 'vehicles' ? 'operador' : 'carro'} em duas opções</span>}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
              {publishedDays.length > 0 && (
                <p className="flex gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300">
                  <Icons.AlertTriangle className="w-4 h-4 shrink-0" />
                  {publishedDays.length} dia(s) já publicado(s): cada mudança fica no histórico do dia e chega aos operadores afetados.
                </p>
              )}
            </div>
          )}
        </div>

        <footer className="flex items-center gap-2 px-6 py-3 border-t border-border">
          {error ? <span className="flex-1 flex gap-1.5 text-xs text-destructive"><Icons.AlertCircle className="w-3.5 h-3.5 shrink-0 mt-px" />{error}</span>
            : <span className="text-xs text-muted-foreground me-auto">{COPY[kind].picked(picked.length, items.length)}</span>}
          <Button type="button" variant="cancel" size="sm" onClick={step === 'list' ? onClose : () => { setStep('list'); setError(null) }}>
            {step === 'list' ? 'Cancelar' : 'Voltar'}
          </Button>
          {step === 'list'
            ? <Button type="button" size="sm" disabled={!picked.length} onClick={() => void next()}>Resumo</Button>
            : <Button type="button" variant="safeConfirm" size="sm" disabled={busy || !canApply || clash.size > 0} onClick={() => void next()}>{busy ? 'Aplicando…' : COPY[kind].confirm}</Button>}
        </footer>
      </div>
    </div>
  )
}

function PublishedBadge() {
  return <span className="ms-2 rounded-sm bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">publicado</span>
}
