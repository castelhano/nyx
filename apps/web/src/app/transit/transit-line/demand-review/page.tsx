'use client'

import { useEffect, useState } from 'react'
import { useRouter }           from 'next/navigation'
import { Icons }               from '@/lib/icons'
import { cn, extractError }    from '@/lib/utils'
import { Button }              from '@/components/ui/button'
import { Select }              from '@/components/ui/select'
import { Input }               from '@/components/ui/input'
import { Breadcrumb }          from '@/components/ui/breadcrumb'
import { useTopbarActions }    from '@/components/layout/topbar-actions-context'
import { useShortcut }         from '@/lib/keywatch'
import { apiFetch }            from '@/lib/auth'
import { useToast }            from '@/lib/toast-context'
import { suggestDayTypeCode, type DayTypeOption } from '../cycle-map/cycle-utils'
import { DayReview }           from './DayReview'
import { dayLabel, daysBetween, isoDay, pct, type ReviewListItem } from './types'

// lines: only these are reviewed (a company of a shared line that isn't ours)
interface Operator { key: string; label: string; lines: string[] | null }
interface DayType extends DayTypeOption { name: string }

// the week up to yesterday: the Cittati BI is refreshed overnight
function defaultPeriod() {
  const to   = new Date(); to.setDate(to.getDate() - 1)
  const from = new Date(to); from.setDate(from.getDate() - 6)
  return { from: isoDay(from), to: isoDay(to) }
}

// Line demand review (docs/architecture/transit/line-demand.md): Prodata boardings
// reconciled with Cittati trips, day by day; confirmed days are averaged into a day type's demand.
export default function DemandReviewPage() {
  const router    = useRouter()
  const { toast } = useToast()

  const [operators, setOperators] = useState<Operator[]>([])
  const [operator,  setOperator]  = useState('')
  const [period,    setPeriod]    = useState(defaultPeriod)
  const [items,     setItems]     = useState<Map<string, ReviewListItem>>(new Map())
  const [selected,  setSelected]  = useState<Set<string>>(new Set())
  const [running,   setRunning]   = useState(false)
  const [progress,  setProgress]  = useState<{ done: number; total: number; day: string } | null>(null)
  const [reviewId,  setReviewId]  = useState<string | null>(null)
  const [dayTypes,  setDayTypes]  = useState<DayType[]>([])
  const [dayType,   setDayType]   = useState('')
  const [applying,  setApplying]  = useState(false)

  const days = daysBetween(period.from, period.to)

  useEffect(() => {
    apiFetch('/transit/demand-review/operators').then(r => r.json()).then((list: Operator[]) => {
      setOperators(list ?? [])
      setOperator(o => o || list?.[0]?.key || '')
    }).catch(() => setOperators([]))
    apiFetch('/transit/day-type?pageSize=100').then(r => r.json()).then(({ data }: { data: DayType[] }) => setDayTypes(data ?? []))
  }, [])

  async function loadList() {
    if (!operator || !period.from || !period.to) return
    const qs  = new URLSearchParams({ operator, from: period.from, to: period.to })
    const res = await apiFetch(`/transit/demand-review?${qs}`)
    const body = await res.json().catch(() => ({}))
    if (!res.ok) { toast.error(extractError(body, 'Erro ao carregar as revisões')); return }
    setItems(new Map((body as ReviewListItem[]).map(i => [i.day, i])))
  }

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    loadList()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [operator, period.from, period.to])

  // until one is picked, the day type most confirmed selected days fall under
  const confirmedSelected = [...selected].filter(d => items.get(d)?.status === 'CONFIRMED').sort()
  const dayTypeCode       = dayType || suggestDayTypeCode(confirmedSelected, dayTypes) || ''

  // one request per day, so the screen can tell how far it got (each day reads Prodata and Cittati)
  async function handleRun() {
    const list = [...selected].sort()
    if (running || list.length === 0) return
    setRunning(true)
    let done = 0
    try {
      for (const day of list) {
        setProgress({ done, total: list.length, day })
        const res  = await apiFetch('/transit/demand-review/run', { method: 'POST', body: JSON.stringify({ operator, days: [day] }) })
        const body = await res.json().catch(() => ({}))
        if (!res.ok) {
          toast.error(`${dayLabel(day)}: ${extractError(body, 'Erro ao conciliar')}`)
          break
        }
        setItems(prev => {
          const next = new Map(prev)
          for (const i of body as ReviewListItem[]) next.set(i.day, i)
          return next
        })
        done++
      }
      if (done > 0) toast.success(`${done} ${done === 1 ? 'dia conciliado' : 'dias conciliados'}`)
    } finally {
      setRunning(false)
      setProgress(null)
    }
  }

  async function handleApply() {
    if (applying || !dayTypeCode || confirmedSelected.length === 0) return
    setApplying(true)
    try {
      const res  = await apiFetch('/transit/demand-review/apply', { method: 'POST', body: JSON.stringify({ operator, dayTypeCode, days: confirmedSelected }) })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) { toast.error(extractError(body, 'Erro ao aplicar a demanda')); return }
      toast.success(`Demanda de ${body.updated} linhas atualizada (${dayTypeCode}, média de ${body.days} ${body.days === 1 ? 'dia' : 'dias'})`)
      const incomplete = (body.incomplete ?? []) as { line: string; days: string[] }[]
      if (incomplete.length > 0) {
        toast.error(`Demanda abaixo da real — falta confirmar outra empresa da linha: ${incomplete.map(i => `${i.line} (${i.days.map(dayLabel).join(', ')})`).join('; ')}`)
      }
    } finally {
      setApplying(false)
    }
  }

  function toggle(day: string) {
    setSelected(prev => {
      const next = new Set(prev)
      if (next.has(day)) next.delete(day)
      else next.add(day)
      return next
    })
  }

  useTopbarActions(reviewId ? [] : [{
    label:    running ? 'Conciliando…' : 'Conciliar',
    icon:     Icons.Play,
    onClick:  handleRun,
    primary:  true,
    disabled: running || selected.size === 0,
    keybind:  'ALT+G',
  }], [reviewId, running, selected, operator])

  // the day review has its own alt+g/v/l
  useShortcut('alt+g', handleRun, { desc: 'Conciliar os dias marcados', icon: Icons.Play, enabled: !reviewId })
  useShortcut('alt+v', () => router.push('/transit/transit-line'), { desc: 'Voltar', icon: Icons.ArrowLeft, order: 2, enabled: !reviewId })
  useShortcut('alt+l', loadList, { display: false, enabled: !reviewId })

  if (reviewId) {
    return (
      <DayReview
        id={reviewId}
        onBack={() => { setReviewId(null); loadList() }}
      />
    )
  }

  const opLabel = operators.find(o => o.key === operator)?.label ?? ''

  return (
    <div className="flex flex-col h-full overflow-hidden">
      <div className="px-6 pt-4 pb-2 shrink-0">
        <Breadcrumb segments={[
          { label: 'Transit',         href: '/transit' },
          { label: 'Linhas',          href: '/transit/transit-line' },
          { label: 'Revisar Demanda' },
        ]} />
      </div>

      <div className="flex-1 overflow-y-auto px-6 pb-6 space-y-5">
        <div className="flex flex-wrap items-center gap-4">
          <div className="flex items-center gap-2">
            <span className="text-sm text-muted-foreground">Empresa</span>
            <Select value={operator} onChange={e => { setOperator(e.target.value); setSelected(new Set()) }} size="sm" className="w-48">
              {operators.length === 0 && <option value="">Carregando…</option>}
              {operators.map(o => <option key={o.key} value={o.key}>{o.label}{o.lines ? ` (só ${o.lines.join(', ')})` : ''}</option>)}
            </Select>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-sm text-muted-foreground">Período</span>
            <Input size="sm" type="date" value={period.from} onChange={e => setPeriod(p => ({ ...p, from: e.target.value }))} className="w-40" />
            <span className="text-sm text-muted-foreground">a</span>
            <Input size="sm" type="date" value={period.to} onChange={e => setPeriod(p => ({ ...p, to: e.target.value }))} className="w-40" />
          </div>
          <p className="text-xs text-muted-foreground">
            Embarques da Prodata conferidos com as viagens da Cittati. O BI da Cittati traz até o dia anterior.
          </p>
        </div>

        {progress && (
          <div className="border border-border rounded-lg p-3 space-y-2">
            <div className="flex items-center gap-2 text-sm">
              <Icons.Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />
              <span>Conciliando {dayLabel(progress.day)} — lendo a Prodata e a Cittati</span>
              <span className="ml-auto text-xs text-muted-foreground tabular-nums">{progress.done} de {progress.total}</span>
            </div>
            <div className="w-full h-1.5 bg-muted rounded-full overflow-hidden">
              <div
                className="h-full bg-accent transition-all duration-500"
                style={{ width: `${Math.max(4, (progress.done / progress.total) * 100)}%` }}
              />
            </div>
          </div>
        )}

        <div className="border border-border rounded-lg overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-muted text-xs text-muted-foreground">
              <tr>
                <th className="w-10 px-3 py-2">
                  <input
                    type="checkbox"
                    checked={days.length > 0 && days.every(d => selected.has(d))}
                    onChange={e => setSelected(e.target.checked ? new Set(days) : new Set())}
                  />
                </th>
                <th className="text-left px-3 py-2 font-medium">Dia</th>
                <th className="text-left px-3 py-2 font-medium">Situação</th>
                <th className="text-right px-3 py-2 font-medium">Embarques</th>
                <th className="text-right px-3 py-2 font-medium" title="Atribuídos dentro da viagem ou na tolerância do terminal, e linhas sem GPS">Automático</th>
                <th className="text-left px-3 py-2 font-medium w-56" title="Embarques com destino: automáticos + decididos na revisão (descartados contam como resolvidos)">Conciliado</th>
                <th className="text-right px-3 py-2 font-medium" title="Embarques cuja linha na Prodata não era a da viagem do GPS">Linha divergente</th>
                <th className="text-right px-3 py-2 font-medium">Sem decisão</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody>
              {days.map(day => {
                const it   = items.get(day)
                const s    = it?.summary
                const auto = s ? s.stageA + s.stageB + s.noGps : 0
                return (
                  <tr key={day} className="border-t border-border hover:bg-muted/40">
                    <td className="px-3 py-2 text-center">
                      <input type="checkbox" checked={selected.has(day)} onChange={() => toggle(day)} />
                    </td>
                    <td className="px-3 py-2 font-mono cursor-pointer select-none" onClick={() => toggle(day)}>{dayLabel(day)}</td>
                    <td className="px-3 py-2">
                      {!it && <span className="text-muted-foreground">Sem revisão</span>}
                      {it?.status === 'DRAFT' && <span className="text-amber-600 dark:text-amber-400">Rascunho</span>}
                      {it?.status === 'CONFIRMED' && <span className="text-emerald-600 dark:text-emerald-400">Confirmado</span>}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums">{s ? s.total.toLocaleString('pt-BR') : ''}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{s ? pct(auto, s.total) : ''}</td>
                    <td className="px-3 py-2">{it && s && <Reconciled auto={auto} item={it} />}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{s ? s.divergentLine.toLocaleString('pt-BR') : ''}</td>
                    <td className={cn('px-3 py-2 text-right tabular-nums', it && it.pending > 0 && 'text-amber-600 dark:text-amber-400')}>
                      {it ? it.pending.toLocaleString('pt-BR') : ''}
                    </td>
                    <td className="px-3 py-2 text-right">
                      {it && <Button size="sm" variant="ghost" onClick={() => setReviewId(it.id)}>Revisar</Button>}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>

        <div className="flex items-center gap-4 text-xs text-muted-foreground -mt-2">
          <span>Conciliado:</span>
          <span className="flex items-center gap-1.5"><span className="w-3 h-2 rounded-sm bg-emerald-600 dark:bg-emerald-600/60 inline-block" /> automático</span>
          <span className="flex items-center gap-1.5"><span className="w-3 h-2 rounded-sm bg-sky-500 dark:bg-sky-600/60 inline-block" /> decidido na revisão</span>
          <span className="flex items-center gap-1.5"><span className="w-3 h-2 rounded-sm bg-muted dark:bg-white/15 inline-block" /> sem decisão</span>
        </div>

        <div className="border border-border rounded-lg p-4 space-y-3 max-w-3xl">
          <h2 className="text-sm font-semibold">Aplicar ao tipo de dia</h2>
          <p className="text-xs text-muted-foreground">
            Média dos dias confirmados marcados acima, por linha, sentido e hora, dividida pelos dias em que a linha rodou.
            Substitui a demanda do tipo de dia nas linhas {opLabel ? `da ${opLabel} ` : ''}que aparecem nesses dias.
            Numa linha compartilhada, entram também os embarques confirmados da outra empresa nos mesmos dias.
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-sm text-muted-foreground">Tipo de dia</span>
            <Select value={dayTypeCode} onChange={e => setDayType(e.target.value)} size="sm" className="w-56">
              <option value="">Selecionar…</option>
              {dayTypes.map(dt => <option key={dt.code} value={dt.code}>{dt.name} ({dt.code})</option>)}
            </Select>
            <span className="text-xs text-muted-foreground">
              {confirmedSelected.length} {confirmedSelected.length === 1 ? 'dia confirmado marcado' : 'dias confirmados marcados'}
            </span>
            <Button size="sm" onClick={handleApply} disabled={applying || !dayTypeCode || confirmedSelected.length === 0} className="ml-auto">
              {applying ? 'Aplicando…' : 'Aplicar demanda'}
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}

// share of the day's boardings with a destination: automatic, then decided in the review
function Reconciled({ auto, item }: { auto: number; item: ReviewListItem }) {
  const total   = item.summary.total
  if (total === 0) return null
  const autoPct = (auto / total) * 100
  const decPct  = ((item.decided + item.discarded) / total) * 100
  const done    = Math.min(100, autoPct + decPct)
  // rounded like the Automático column, but never 100% with boardings still to decide
  const shown   = Math.min(item.pending > 0 ? 99 : 100, Math.round(done))
  return (
    <div
      className="flex items-center gap-2"
      title={`Automático ${Math.round(autoPct)}% · revisão ${Math.round(decPct)}% · sem decisão ${item.pending.toLocaleString('pt-BR')}`}
    >
      <div className="flex-1 h-2 bg-muted dark:bg-white/15 rounded-full overflow-hidden flex">
        <div className="h-full bg-emerald-600 dark:bg-emerald-600/60" style={{ width: `${autoPct}%` }} />
        <div className="h-full bg-sky-500 dark:bg-sky-600/60" style={{ width: `${decPct}%` }} />
      </div>
      <span className={cn('text-xs tabular-nums w-10 text-right', done >= 99.5 ? 'text-emerald-600 dark:text-emerald-500/80' : 'text-muted-foreground')}>
        {shown}%
      </span>
    </div>
  )
}
