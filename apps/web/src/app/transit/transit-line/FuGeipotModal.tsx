'use client'

import { useEffect, useRef, useState } from 'react'
import { createPortal }         from 'react-dom'
import { useQuery }             from '@tanstack/react-query'
import {
  FU_COMPANIES, FU_COMPANY_NAMES, FU_EXTENSION_DEFAULTS, FU_PLANNED_COMPANIES,
  type FuCittatiDates, type FuCompany, type FuDayGroup, type FuGeipotRequest, type FuGeipotResult, type FuSource,
} from '@nyx/schemas'
import { Button }               from '@/components/ui/button'
import { DurationInput }        from '@/components/ui/duration-input'
import { Input }                from '@/components/ui/input'
import { MonthInput }           from '@/components/ui/month-input'
import { Select }               from '@/components/ui/select'
import { Switch }               from '@/components/ui/switch'
import { apiFetch }             from '@/lib/auth'
import { Icons }                from '@/lib/icons'
import { useShortcut, useShortcutContext } from '@/lib/keywatch'
import { localToday }           from '@/lib/plan-vigence'
import { httpError, httpRetry } from '@/lib/query'
import { useToast }             from '@/lib/toast-context'
import { extractError }         from '@/lib/utils'

const CONTEXT = 'fu_geipot_md'
const DAYS: { group: FuDayGroup; label: string }[] = [
  { group: 'DU', label: 'Dia útil' }, { group: 'SAB', label: 'Sábado' }, { group: 'DOM', label: 'Domingo' },
]
const SOURCE_LABEL: Record<FuSource, string> = { PLAN: 'Planejamento', CITTATI: 'GPS Cittati' }
const sourcesOf = (c: FuCompany): FuSource[] => (FU_PLANNED_COMPANIES.includes(c) ? ['PLAN', 'CITTATI'] : ['CITTATI'])
const fu = (v: number | undefined) => v?.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) ?? '—'

// "Calcular FU": the month's FU by the GEIPOT method, checked here before the workbook is exported
// (docs/architecture/transit/fu-geipot.md)
export function FuGeipotModal({ onClose }: { onClose: () => void }) {
  const { toast } = useToast()
  const [scopeId,   setScopeId]   = useState('')
  const [month,     setMonth]     = useState(localToday().slice(0, 7))
  const [marked,    setMarked]    = useState<FuCompany[]>([...FU_COMPANIES])
  const [sources,   setSources]   = useState(() => Object.fromEntries(FU_COMPANIES.map(c => [c, sourcesOf(c)[0]])) as Record<FuCompany, FuSource>)
  // typed over the suggested ones
  const [typed,     setTyped]     = useState<Partial<Record<FuDayGroup, string>>>({})
  const [extend,    setExtend]    = useState(false)
  const [extension, setExtension] = useState(FU_EXTENSION_DEFAULTS)
  const [result,    setResult]    = useState<{ key: string; data: FuGeipotResult } | null>(null)
  const [busy,      setBusy]      = useState<'calculate' | 'export' | null>(null)

  const { data: scopes } = useQuery<{ id: string; name: string }[]>({
    queryKey: ['transit', 'scope', 'fu-geipot'],
    queryFn: async () => {
      const res = await apiFetch('/transit/scope?pageSize=200')
      if (!res.ok) throw httpError(res.status)
      return (await res.json()).data
    },
    retry: httpRetry,
  })
  const scope = scopeId || scopes?.[0]?.id || ''

  const usesCittati = marked.some(c => sources[c] === 'CITTATI')
  const { data: suggested, isFetching: suggesting, isError: noSuggestion } = useQuery<FuCittatiDates>({
    queryKey: ['transit', 'fu-geipot', 'cittati-dates', scope, month],
    queryFn: async () => {
      const res = await apiFetch(`/transit/fu-geipot/cittati-dates?${new URLSearchParams({ scopeId: scope, month })}`)
      if (!res.ok) throw httpError(res.status)
      return res.json()
    },
    enabled:   usesCittati && !!scope,
    staleTime: 300_000,
    retry:     httpRetry,
  })
  const dateOf = (group: FuDayGroup) => typed[group] ?? suggested?.[group] ?? ''
  const dates  = { DU: dateOf('DU'), SAB: dateOf('SAB'), DOM: dateOf('DOM') }
  const datesMissing = usesCittati && !suggesting && Object.values(dates).some(d => !d)

  const request: FuGeipotRequest = {
    scopeId: scope, month,
    companies:    FU_COMPANIES.filter(c => marked.includes(c)).map(company => ({ company, source: sources[company] })),
    cittatiDates: usesCittati ? dates : null,
    extension:    extend ? extension : null,
  }
  const key     = JSON.stringify(request)
  // a result only stands for the choices it was calculated with
  const current = result?.key === key ? result.data : null
  const ready   = !!scope && marked.length > 0 && !(usesCittati && suggesting) && !datesMissing && !busy

  useShortcutContext(CONTEXT)
  useShortcut('alt+g', () => { void calculate() }, { desc: 'Calcular', icon: Icons.Calculator, context: CONTEXT, origin: 'app/transit/transit-line/FuGeipotModal' })
  useEffect(() => {
    function onKey(e: KeyboardEvent) { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  async function post(path: string): Promise<Response> {
    const res = await apiFetch(path, { method: 'POST', body: key })
    if (!res.ok) throw new Error(extractError(await res.json().catch(() => ({})), 'Falha ao calcular o FU'))
    return res
  }

  async function calculate() {
    if (!ready) return
    setBusy('calculate')
    try {
      const res = await post('/transit/fu-geipot')
      setResult({ key, data: await res.json() })
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Falha ao calcular o FU')
    } finally {
      setBusy(null)
    }
  }

  async function exportWorkbook() {
    setBusy('export')
    try {
      const res = await post('/transit/fu-geipot/workbook')
      const url = URL.createObjectURL(await res.blob())
      Object.assign(document.createElement('a'), { href: url, download: `fu-geipot-${month}${extend ? '-prolongado' : ''}.xlsx` }).click()
      URL.revokeObjectURL(url)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Falha ao exportar a planilha')
    } finally {
      setBusy(null)
    }
  }

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-start justify-center pt-16" role="dialog" aria-modal="true" aria-labelledby="fu-geipot-title">
      <div className="absolute inset-0 bg-black/50" onClick={onClose} />
      <form
        onSubmit={e => { e.preventDefault(); void calculate() }}
        className="relative z-10 w-full max-w-2xl mx-4 bg-card border border-border rounded-lg shadow-xl flex flex-col max-h-[85vh] text-sm"
      >
        <div className="px-5 py-4 border-b border-border">
          <h2 id="fu-geipot-title" className="text-base font-semibold">Calcular FU</h2>
          <p className="text-xs text-muted-foreground mt-0.5">Fator de utilização pela metodologia GEIPOT, sempre pelo programado</p>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
          <div className="flex flex-wrap gap-4">
            <div className="space-y-1">
              <span className="block text-xs text-muted-foreground">Mês</span>
              <MonthInput value={month} onChange={m => { setMonth(m); setTyped({}) }} className="w-36" title="Mês de referência" />
            </div>
            {(scopes?.length ?? 0) > 1 && (
              <label className="space-y-1">
                <span className="block text-xs text-muted-foreground">Escopo</span>
                <Select size="sm" value={scope} onChange={e => setScopeId(e.target.value)} className="w-48">
                  {scopes!.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                </Select>
              </label>
            )}
          </div>

          <div className="space-y-1.5">
            <span className="block text-xs text-muted-foreground">Empresas e fonte dos dados</span>
            {FU_COMPANIES.map(c => {
              const on = marked.includes(c)
              return (
                <div key={c} className="flex items-center gap-3 h-8">
                  <label className="flex items-center gap-2 w-40 cursor-pointer">
                    <input type="checkbox" checked={on} onChange={() => setMarked(m => (on ? m.filter(x => x !== c) : [...m, c]))} className="accent-primary" />
                    {FU_COMPANY_NAMES[c]}
                  </label>
                  <Select
                    size="sm" className="w-44" aria-label={`Fonte de ${FU_COMPANY_NAMES[c]}`}
                    value={sources[c]} disabled={!on || sourcesOf(c).length === 1}
                    onChange={e => setSources(s => ({ ...s, [c]: e.target.value as FuSource }))}
                  >
                    {sourcesOf(c).map(s => <option key={s} value={s}>{SOURCE_LABEL[s]}</option>)}
                  </Select>
                </div>
              )
            })}
          </div>

          {usesCittati && (
            <div className="space-y-1.5">
              <span className="flex items-center gap-2 text-xs text-muted-foreground">
                Dias lidos no Cittati
                {suggesting && <Icons.Loader2 className="w-3.5 h-3.5 animate-spin" />}
              </span>
              <div className="flex flex-wrap gap-4">
                {DAYS.map(({ group, label }) => (
                  <label key={group} className="space-y-1">
                    <span className="block text-xs">{label}</span>
                    <Input size="sm" type="date" value={dates[group]} onChange={e => setTyped(d => ({ ...d, [group]: e.target.value }))} className="w-40" />
                  </label>
                ))}
              </div>
              {datesMissing && (
                <p className="text-xs text-amber-700 dark:text-amber-400">
                  {noSuggestion ? 'Não foi possível consultar o Cittati para sugerir os dias.' : 'O Cittati não tem programação para todos os tipos de dia neste mês.'} Informe os dias que faltam; podem ser de outro mês.
                </p>
              )}
            </div>
          )}

          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <Switch id="fu-extend" checked={extend} onToggle={() => setExtend(v => !v)} />
              <label htmlFor="fu-extend" className="cursor-pointer">Prolongar jornadas curtas</label>
            </div>
            <p className="text-xs text-muted-foreground">
              {extend ? 'Cada pegada do carro vai até completar a jornada, sem entrar na pegada seguinte.' : 'Desligado: conta o uso real dos carros.'}
            </p>
            {extend && (
              <div className="flex flex-wrap gap-6">
                <label className="space-y-1">
                  <span className="block text-xs">Espera máxima do mesmo condutor</span>
                  <DurationInput value={extension.maxGapMinutes} max={480} onChange={v => setExtension(x => ({ ...x, maxGapMinutes: v }))} />
                </label>
                <label className="space-y-1">
                  <span className="block text-xs">Hora extra aceita por condutor</span>
                  <DurationInput value={extension.overtimeMinutes} max={240} onChange={v => setExtension(x => ({ ...x, overtimeMinutes: v }))} />
                </label>
              </div>
            )}
          </div>

          {current && <Result data={current} />}
        </div>

        <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-border">
          {result && !current && !busy && <span className="mr-auto text-xs text-muted-foreground">As opções mudaram: calcule de novo.</span>}
          <Button type="button" variant="outline" onClick={onClose}>Fechar</Button>
          <Button type="submit" variant={current ? 'outline' : 'default'} disabled={!ready} title="Alt+G">
            {busy === 'calculate' ? <Icons.Loader2 className="w-4 h-4 animate-spin" /> : <Icons.Calculator className="w-4 h-4" />}Calcular
          </Button>
          <Button type="button" onClick={exportWorkbook} disabled={!current || !!busy || current.companies.some(c => !c.figures['5x2'])}>
            {busy === 'export' ? <Icons.Loader2 className="w-4 h-4 animate-spin" /> : <Icons.Download className="w-4 h-4" />}Exportar
          </Button>
        </div>
      </form>
    </div>,
    document.body,
  )
}

function Result({ data }: { data: FuGeipotResult }) {
  const ref    = useRef<HTMLDivElement>(null)
  const warned = data.companies.filter(c => c.warnings.length)
  // it opens below the options: the warnings would go unseen
  useEffect(() => { ref.current?.scrollIntoView({ block: 'end' }) }, [data])
  const row = (name: string, figures: FuGeipotResult['system'], basis?: string) => (
    <>
      <td className="py-1.5 pr-3">
        {name}
        {basis && <span className="block text-[11px] text-muted-foreground">{basis}</span>}
      </td>
      <td className="py-1.5 px-3 text-right tabular-nums">{figures['5x2']?.peak ?? '—'}</td>
      <td className="py-1.5 px-3 text-right tabular-nums font-semibold">{fu(figures['5x2']?.fu)}</td>
      <td className="py-1.5 pl-3 text-right tabular-nums text-muted-foreground">{fu(figures['6x1']?.fu)}</td>
    </>
  )
  return (
    <div ref={ref} className="space-y-3 border-t border-border pt-4">
      <table className="w-full">
        <thead>
          <tr className="text-xs text-muted-foreground border-b border-border">
            <th className="py-1.5 pr-3 text-left font-medium">Empresa</th>
            <th className="py-1.5 px-3 text-right font-medium">Pico (carros)</th>
            <th className="py-1.5 px-3 text-right font-medium">FU 5x2</th>
            <th className="py-1.5 pl-3 text-right font-medium">FU 6x1</th>
          </tr>
        </thead>
        <tbody>
          {data.companies.map(c => (
            <tr key={c.company} className="border-b border-border align-top">
              {row(c.name, c.figures, `${SOURCE_LABEL[c.source]}${c.basis.DU ? ` · ${c.basis.DU}` : ''}`)}
            </tr>
          ))}
          {data.companies.length > 1 && <tr className="font-medium">{row('Sistema', data.system)}</tr>}
        </tbody>
      </table>
      {warned.length > 0 && (
        <div className="rounded-md bg-amber-100 text-amber-900 dark:bg-amber-900/30 dark:text-amber-200 px-3 py-2 text-xs space-y-1.5">
          {warned.map(c => (
            <div key={c.company}>
              <span className="font-semibold">{c.name}</span>
              <ul className="list-disc pl-4">{c.warnings.map(w => <li key={w}>{w}</li>)}</ul>
            </div>
          ))}
        </div>
      )}
      <p className="text-xs text-muted-foreground">A planilha abre em 5x2; o regime se troca na aba SISTEMA.</p>
    </div>
  )
}
