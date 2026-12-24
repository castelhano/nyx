'use client'

// Adherence — supply × demand per line of the plan: how much supply each band runs above what its
// demand needs, ordered by that slack weighted by the confidence of the suggestion. Read-only on any
// status; "Ajustar" (a draft only) takes the selected lines to the goal planning, prefilled.

import { Fragment, useMemo, useState } from 'react'
import { useParams, useRouter } from 'next/navigation'
import { useQuery } from '@tanstack/react-query'
import {
  hourToLabel, adherenceCuts, adherenceCutsStorageKey, adherenceSplits, ADHERENCE_INTENSITIES, ADHERENCE_REFERENCES, ADHERENCE_CONFIDENCE_ALERTS,
  type AdherenceUnit, type AdherenceBand, type AdherenceConfidence, type AdherenceIntensity, type AdherenceMode, type GoalLineAlert,
} from '@nyx/schemas'
import { Breadcrumb } from '@/components/ui/breadcrumb'
import { Badge } from '@/components/ui/badge'
import { DayTypeBadge } from '../components/DayTypeBadge'
import { MultiSelect } from '@/components/ui/multi-select'
import { Switch } from '@/components/ui/switch'
import { Select } from '@/components/ui/select'
import { useTopbarActions } from '@/components/layout/topbar-actions-context'
import { useShortcut } from '@/lib/keywatch'
import { apiFetch } from '@/lib/auth'
import { Icons } from '@/lib/icons'
import { extractError, cn } from '@/lib/utils'
import { PeaksModal, storedPeaks, peaksParam, adherencePeaksKey } from './PeaksModal'

interface AdherenceResult {
  options: {
    plan:     { id: string; description: string | null; status: string; dayTypeCode: string; dayTypeName: string; dayTypeColor: string | null }
    lines:    { lineId: string; code: string; name: string; branchIds: string[] }[]
    branches: { id: string; name: string; abbr: string; isControlled: boolean }[]
  }
  reference:    { peakHours: [number, number][]; peak: number; offPeak: number; maxCutShare: number | null; maxHeadway: number }
  branchIds:    string[]
  families:     boolean
  intensity:    AdherenceIntensity
  mode:         AdherenceMode
  units:        AdherenceUnit[]
  dayTypeNames: Record<string, string>
}

const CONFIDENCE: Record<AdherenceConfidence, { label: string; color: string }> = {
  HIGH:   { label: 'Alta',  color: 'success' },
  MEDIUM: { label: 'Média', color: 'warning' },
  LOW:    { label: 'Baixa', color: 'muted' },
}

// short badge labels — NO_DEMAND never shows (the unit goes to its own section)
const ALERT_LABEL: Record<GoalLineAlert, string> = {
  NO_DEMAND:  'Sem demanda',
  NO_KM:      'Sem km',
  NO_CYCLE:   'Sem ciclo',
  ONE_WAY:    'Sentido único',
  ASYMMETRIC: 'Assimétrica',
  IRREGULAR:  'Frota divergente',
  LOCKED:     'Bloco travado',
  BUNDLED:    'Grupos de viagens',
  DRIFTED:    'Diverge da OSO',
}

// the words that change with the mode: supply above the need (cut) or below it (reinforced)
const MODE_TEXT: Record<AdherenceMode, {
  tab: string; measure: string; measureHint: string; vehicles: string; vehiclesHint: string; km: string; kmHint: string
  change: string; changeHint: string; column: string; columnHint: string; none: string; empty: string; low: string
}> = {
  EXCESS: {
    tab:          'Excesso',
    measure:      'veíc·h de sobra',
    measureHint:  'Soma, faixa a faixa, dos carros acima da frota necessária (e do piso de serviço) × as horas da faixa',
    vehicles:     'Carros liberáveis',
    vehiclesHint: 'Quanto a frequência de pico da linha cai com os cortes propostos, em carros',
    km:           'Km/dia liberável',
    kmHint:       'Km das viagens que deixam de rodar com os cortes propostos',
    change:       'Corte',
    changeHint:   'Quanto a frequência cai, em carros: frota atual − proposta',
    column:       'Sobra (veíc·h)',
    columnHint:   'Carros acima da necessária (e do piso de serviço) × as horas da faixa',
    none:         'nenhum corte possível',
    empty:        'Nenhuma linha com sobra e confiança média ou alta.',
    low:          'Confiança baixa ou sem sobra',
  },
  SHORTAGE: {
    tab:          'Falta',
    measure:      'veíc·h de falta',
    measureHint:  'Soma, faixa a faixa, dos carros que faltam para a frota necessária × as horas da faixa',
    vehicles:     'Carros a acrescentar',
    vehiclesHint: 'Quanto a frequência de pico da linha sobe com os reforços propostos, em carros',
    km:           'Km/dia a acrescentar',
    kmHint:       'Km das viagens que passam a rodar com os reforços propostos',
    change:       'Reforço',
    changeHint:   'Quanto a frequência sobe, em carros: proposta − frota atual',
    column:       'Falta (veíc·h)',
    columnHint:   'Carros que faltam para a necessária × as horas da faixa',
    none:         'nenhum reforço possível',
    empty:        'Nenhuma sugestão com os filtros aplicados, oferta aderente a demanda.',
    low:          'Confiança baixa ou sem falta',
  },
}

const INTENSITY_LABEL: Record<AdherenceIntensity, string> = {
  LIGHT:    'Leve',
  MODERATE: 'Moderada',
  INTENSE:  'Intensa',
}

// the most a band may lose, as the select shows it
const shareLabel = (share: number | null) => (share == null ? 'sem limite por faixa' : `até ${share < 0.4 ? '⅓' : 'metade'} por faixa`)

const fmt1   = (v: number) => v.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })
const fmtInt = (v: number) => Math.round(v).toLocaleString('pt-BR')
const fmtMin = (v: number) => (Number.isFinite(v) ? `${Math.round(v)}′` : '—')

export default function VehiclePlanAdherencePage() {
  const { id }  = useParams<{ id: string }>()
  const router  = useRouter()
  const [branchIds, setBranchIds] = useState<string[]>([])
  const [families, setFamilies]   = useState(true)
  const [intensity, setIntensity] = useState<AdherenceIntensity>('MODERATE')
  const [mode, setMode]           = useState<AdherenceMode>('EXCESS')
  const [open, setOpen]           = useState<Set<string>>(new Set())
  const [selected, setSelected]   = useState<Set<string>>(new Set())
  const [showLow, setShowLow]     = useState(false)
  const [peaksOpen, setPeaksOpen] = useState(false)
  // peaks applied in this visit, by day type — over the ones this browser keeps
  const [applied, setApplied]     = useState<Record<string, [number, number][]>>({})

  const { data: planInfo } = useQuery<{ plan: { dayTypeCode: string; dayTypeName: string } }>({
    queryKey: ['transit', 'vehicle-plan', id, 'goal-options'],
    queryFn:  async () => {
      const res = await apiFetch(`/transit/vehicle-plan/${id}/goal/options`)
      if (!res.ok) throw new Error('Erro ao carregar o plano')
      return res.json()
    },
  })
  const dayTypeCode = planInfo?.plan.dayTypeCode
  // null until the plan's day type is known; memoized: the topbar and the query key depend on it
  const peaks = useMemo(() => (dayTypeCode ? applied[dayTypeCode] ?? storedPeaks(dayTypeCode) : null), [dayTypeCode, applied])

  const { data, error, isFetching } = useQuery<AdherenceResult>({
    queryKey: ['transit', 'vehicle-plan', id, 'adherence', branchIds, families, intensity, peaks, mode],
    enabled:  peaks != null,
    queryFn:  async () => {
      const params = new URLSearchParams()
      if (branchIds.length > 0) params.set('branches', branchIds.join(','))
      if (!families) params.set('families', 'false')
      params.set('intensity', intensity)
      params.set('mode', mode)
      params.set('peaks', peaksParam(peaks ?? []))
      const res  = await apiFetch(`/transit/vehicle-plan/${id}/adherence?${params}`)
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(extractError(json, 'Erro ao analisar a aderência'))
      return json
    },
    // keep the list on screen while a filter change reloads it
    placeholderData: prev => prev,
  })

  const measured  = data?.units.filter(u => u.hasDemand) ?? []
  const noDemand  = data?.units.filter(u => !u.hasDemand) ?? []
  const picked    = measured.filter(u => selected.has(unitKey(u)))
  const isDraft   = data?.options.plan.status === 'DRAFT'

  // low confidence or nothing to suggest: folded away by default
  const isLow     = (u: AdherenceUnit) => u.confidence == null || u.confidence === 'LOW'
  const main      = measured.filter(u => !isLow(u))
  const low       = measured.filter(isLow)

  // the selected lines to the goal with their cuts, band by band (sessionStorage — too long for the
  // URL); the goal applies them as its levers and makes its kind and amount what they reach
  function adjust() {
    if (!data || picked.length === 0) return
    sessionStorage.setItem(adherenceCutsStorageKey(id), JSON.stringify(adherenceCuts(picked)))
    // kind and amount are placeholders the goal replaces (a valid km amount: the form's 0.5 step)
    const params = new URLSearchParams({ kind: 'KM_REDUCE', amount: '0.5', cuts: 'adherence' })
    params.set('lines', picked.flatMap(u => u.lineIds).join(','))
    // the goal cuts its bands where these are cut, so the cuts land on the same bands
    params.set('splits', adherenceSplits(picked).join(','))
    if (data.branchIds.length > 0) params.set('branches', data.branchIds.join(','))
    params.set('maxHeadway', String(data.reference.maxHeadway))
    router.push(`/transit/vehicle-plan/${id}/goal?${params}`)
  }

  const backToPlan = () => router.push(`/transit/vehicle-plan/${id}`)
  useTopbarActions(
    [
      { label: 'Voltar ao plano', icon: Icons.ArrowLeft, onClick: backToPlan, variant: 'ghost' as const, keybind: 'ALT+V' },
      { label: 'Picos', icon: Icons.Settings2, onClick: () => setPeaksOpen(true), disabled: !dayTypeCode || peaks == null },
      {
        label:    picked.length > 0 ? `Ajustar (${picked.length})` : 'Ajustar',
        icon:     Icons.Target,
        onClick:  adjust,
        disabled: !isDraft || picked.length === 0,
        primary:  true,
      },
    ],
    [data, selected, dayTypeCode, peaks],
  )
  useShortcut('alt+v', backToPlan, { desc: 'Voltar ao plano', icon: Icons.ArrowLeft, origin: 'vehicle-plan/adherence' })

  const lineOf     = (lineId: string) => data?.options.lines.find(l => l.lineId === lineId)
  const branchAbbr = (unit: AdherenceUnit) => {
    const ids = new Set(unit.lineIds.flatMap(l => lineOf(l)?.branchIds ?? []))
    return (data?.options.branches ?? []).filter(b => ids.has(b.id)).map(b => b.abbr).join(', ')
  }
  // a filter change remakes the units (a family can split), so the selection starts over
  const changeBranches = (ids: string[]) => { setBranchIds(ids); setSelected(new Set()) }
  const toggleFamilies = () => { setFamilies(v => !v); setSelected(new Set()) }
  const changeIntensity = (v: AdherenceIntensity) => { setIntensity(v); setSelected(new Set()) }
  const changeMode      = (v: AdherenceMode) => { setMode(v); setSelected(new Set()) }
  const text = MODE_TEXT[data?.mode ?? mode]
  // kept per day type in this browser; null: back to the default
  function applyPeaks(next: [number, number][] | null) {
    if (!dayTypeCode) return
    if (next) localStorage.setItem(adherencePeaksKey(dayTypeCode), JSON.stringify(next))
    else localStorage.removeItem(adherencePeaksKey(dayTypeCode))
    setApplied(prev => ({ ...prev, [dayTypeCode]: next ?? storedPeaks(dayTypeCode) }))
    setSelected(new Set())
    setPeaksOpen(false)
  }
  const peaksLabel = (list: [number, number][]) =>
    list.length === 0 ? 'sem pico' : list.map(([a, b]) => `${hourToLabel(a)}–${hourToLabel(b)}`).join(', ')
  const branchOptions = (data?.options.branches ?? []).map(b => ({ id: b.id, label: b.name, secondary: b.abbr }))

  const renderUnit = (unit: AdherenceUnit) => {
    const key = unitKey(unit)
    return (
      <UnitRow
        key={key}
        unit={unit}
        name={lineOf(unit.lineIds[0])?.name ?? ''}
        branches={branchAbbr(unit)}
        demandFrom={unit.demandFrom ? data?.dayTypeNames[unit.demandFrom] ?? unit.demandFrom : null}
        peakHours={data?.reference.peakHours ?? []}
        mode={data?.mode ?? mode}
        isOpen={open.has(key)}
        onToggle={() => setOpen(prev => toggled(prev, key))}
        isSelected={selected.has(key)}
        onSelect={isDraft && hasGain(unit) ? () => setSelected(prev => toggled(prev, key)) : null}
      />
    )
  }

  return (
    <div className="p-6 flex flex-col gap-4">
      <Breadcrumb segments={[
        { label: 'Início', href: '/' },
        { label: 'Operação', href: '/transit' },
        { label: 'Planejamentos', href: '/transit/vehicle-plan' },
        { label: data?.options.plan.description ?? '…', href: `/transit/vehicle-plan/${id}` },
        { label: 'Aderência' },
      ]} />

      <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
        <div className="flex flex-col gap-0.5">
          <h2 className="text-lg font-semibold">Aderência à demanda</h2>
          <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
            {data ? (
              <>
                <DayTypeBadge name={data.options.plan.dayTypeName} color={data.options.plan.dayTypeColor} />
                {`• picos ${peaksLabel(data.reference.peakHours)} • ${measured.length} ${measured.length === 1 ? 'linha' : 'linhas'} com demanda`}
              </>
            ) : '…'}
          </span>
        </div>
        <div className="flex flex-col gap-1">
          <span className="text-xs text-muted-foreground">Oferta</span>
          <div className="inline-flex rounded-md border border-border p-0.5">
            {(['EXCESS', 'SHORTAGE'] as const).map(m => (
              <button
                key={m} type="button" onClick={() => changeMode(m)}
                className={cn('px-3 py-1 text-sm rounded-sm', mode === m ? 'bg-primary/15 text-primary font-medium' : 'text-muted-foreground hover:text-foreground')}
              >
                {MODE_TEXT[m].tab}
              </button>
            ))}
          </div>
        </div>
        <div className="flex flex-col gap-1 w-72">
          <span className="text-xs text-muted-foreground">Empresas</span>
          <MultiSelect value={branchIds} options={branchOptions} onChange={changeBranches} placeholder="Todas" size="sm" />
        </div>
        <div className="flex flex-col gap-1 w-80" title="Quão cheia a faixa pode ficar (nos picos / fora deles) e quanto da frequência de uma faixa um corte pode tirar">
          <span className="text-xs text-muted-foreground">Intensidade</span>
          <Select size="sm" value={intensity} onChange={e => changeIntensity(e.target.value as AdherenceIntensity)}>
            {ADHERENCE_INTENSITIES.map(k => (
              <option key={k} value={k}>
                {INTENSITY_LABEL[k]} ({ADHERENCE_REFERENCES[k].peak}% / {ADHERENCE_REFERENCES[k].offPeak}%)
              </option>
            ))}
          </Select>
        </div>
        <label className="flex items-center gap-2 text-sm pb-1.5">
          <Switch checked={families} onToggle={toggleFamilies} />
          Analisar linha base e variantes em conjunto
        </label>
        {isFetching && <Icons.Loader2 className="w-4 h-4 mb-2 animate-spin text-muted-foreground" />}
      </div>

      {data && !isDraft && (
        <div className="flex items-center gap-2 rounded-sm px-4 py-3 text-sm bg-yellow-500/15 text-yellow-700 dark:text-yellow-300">
          <Icons.Info className="w-4 h-4 shrink-0" />
          <span>Plano não é rascunho: a análise funciona, mas para ajustar as linhas é preciso criar uma cópia rascunho do plano.</span>
        </div>
      )}

      {error && (
        <div className="rounded-sm px-4 py-3 text-sm bg-destructive/15 text-destructive">{(error as Error).message}</div>
      )}

      {data && (
        <>
          <div className="rounded-lg border border-border divide-y divide-border">
            {main.length === 0 && <p className="px-4 py-6 text-sm text-muted-foreground">{text.empty}</p>}
            {main.map(renderUnit)}
          </div>

          {low.length > 0 && (
            <div className="flex flex-col gap-2">
              <button type="button" onClick={() => setShowLow(v => !v)} className="flex items-center gap-1.5 self-start text-xs font-semibold uppercase tracking-wide text-muted-foreground hover:text-foreground">
                {showLow ? <Icons.ChevronDown className="w-3.5 h-3.5" /> : <Icons.ChevronRight className="w-3.5 h-3.5" />}
                {text.low} ({low.length})
              </button>
              {showLow && <div className="rounded-lg border border-border divide-y divide-border">{low.map(renderUnit)}</div>}
            </div>
          )}

          {noDemand.length > 0 && (
            <div className="flex flex-col gap-1.5">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Sem dados de demanda</h3>
              <div className="flex flex-wrap gap-1.5">
                {noDemand.map(u => (
                  <span key={u.lineIds.join('+')} title={lineOf(u.lineIds[0])?.name} className="rounded-sm bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                    {u.codes.join(' + ')}
                  </span>
                ))}
              </div>
            </div>
          )}

          <p className="text-xs text-muted-foreground">
            Oferta necessária a {data.reference.peak}% de ocupação nos picos ({peaksLabel(data.reference.peakHours)})
            e {data.reference.offPeak}% fora deles; um corte não deixa intervalo acima de {data.reference.maxHeadway}′
            ({shareLabel(data.reference.maxCutShare)}), e a oferta até esse intervalo (e 1 carro) é serviço, não sobra.
            {data.mode === 'SHORTAGE' && 'O reforço não tem limite por faixa. '}
            Confiança: porte da linha e qualidade do dado. Ordem: {data.mode === 'SHORTAGE' ? 'falta' : 'sobra'} × confiança (Alta 1,0 • Média 0,7 • Baixa 0,4).
          </p>
        </>
      )}

      {peaksOpen && peaks && planInfo && (
        <PeaksModal dayTypeName={planInfo.plan.dayTypeName} peaks={peaks} onApply={applyPeaks} onClose={() => setPeaksOpen(false)} />
      )}
    </div>
  )
}

const unitKey  = (u: AdherenceUnit) => u.lineIds.join('+')
// a unit the goal could act on: whole cars or km to take
const hasGain  = (u: AdherenceUnit) => u.gainVehHours > 0
const toggled  = (set: Set<string>, key: string) => {
  const next = new Set(set)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  return next
}

function UnitRow({ unit, name, branches, demandFrom, peakHours, mode, isOpen, onToggle, isSelected, onSelect }: {
  unit:       AdherenceUnit
  name:       string
  branches:   string
  demandFrom: string | null
  peakHours:  [number, number][]
  mode:       AdherenceMode
  isOpen:     boolean
  onToggle:   () => void
  isSelected: boolean
  // null: can't be selected (not a draft, or nothing to cut)
  onSelect:   (() => void) | null
}) {
  const Chevron = isOpen ? Icons.ChevronDown : Icons.ChevronRight
  // what the confidence weighed: the size, the alerts it counts, a borrowed demand — or nothing to cut
  const cars    = Math.round(unit.peakFleet)
  const text    = MODE_TEXT[mode]
  const factors = unit.gainVehHours <= 0 ? [text.none] : [
    `${cars} ${cars === 1 ? 'carro' : 'carros'} no pico`,
    ...unit.alerts.filter(a => ADHERENCE_CONFIDENCE_ALERTS.includes(a)).map(a => ALERT_LABEL[a].toLowerCase()),
    ...(demandFrom ? [`demanda ${demandFrom}`] : []),
  ]
  return (
    <div className={cn('px-4 py-3 flex flex-col gap-2', isSelected && 'bg-primary/5')}>
      {/* who, how sure, how much slack */}
      <div className="flex items-center gap-3">
        <input
          type="checkbox" checked={isSelected} onChange={() => onSelect?.()} disabled={!onSelect}
          aria-label={`Selecionar ${unit.codes.join(' + ')}`}
          className="h-4 w-4 accent-current cursor-pointer disabled:cursor-default disabled:opacity-30"
        />
        <button type="button" onClick={onToggle} className="-m-1.5 p-1.5 rounded-md text-muted-foreground hover:text-foreground hover:bg-accent" aria-label={isOpen ? 'Recolher' : 'Expandir'}>
          <Chevron className="w-4 h-4" />
        </button>
        <button type="button" onClick={onToggle} className="font-semibold whitespace-nowrap hover:underline">{unit.codes.join(' + ')}</button>
        <span className="text-xs text-muted-foreground truncate">{name}{branches && ` • ${branches}`}</span>
        {unit.confidence && <span title={factors.join(' • ')}><Badge {...CONFIDENCE[unit.confidence]} /></span>}
        {demandFrom && <Badge label={`Demanda ${demandFrom}`} color="info" />}
        {unit.alerts.filter(a => a !== 'NO_DEMAND').map(a => <Badge key={a} label={ALERT_LABEL[a]} color="warning" />)}
        <span className="ml-auto text-right whitespace-nowrap cursor-help" title={text.measureHint}>
          <span className="text-lg font-semibold tabular-nums">{fmt1(mode === 'SHORTAGE' ? unit.shortVehHours : unit.slackVehHours)}</span>
          <span className="ml-1 text-xs text-muted-foreground">{text.measure}</span>
        </span>
      </div>

      {/* the numbers and the curve */}
      <div className="flex items-end gap-6 pl-14">
        <Stat label="Frota pico" hint="Maior frequência da linha numa faixa, em carros (ciclo × partidas ÷ minutos)" value={fmt1(unit.peakFleet)} />
        <Stat label="Ocup. pico / entrepico" hint="Maior ocupação atual nas faixas de pico / fora do pico" value={<><Occ value={unit.occupancyPeak} /> <span className="text-muted-foreground">/</span> <Occ value={unit.occupancyOffPeak} /></>} />
        <Stat label={text.vehicles} hint={text.vehiclesHint} value={unit.vehiclesChanged >= 0.05 ? fmt1(unit.vehiclesChanged) : '—'} />
        <Stat label={text.km} hint={text.kmHint} value={unit.kmChanged >= 0.5 ? fmtInt(unit.kmChanged) : '—'} />
        <div className="ml-auto flex flex-col gap-1">
          <SparkLegend mode={mode} />
          <Spark bands={unit.bands} peakHours={peakHours} mode={mode} />
        </div>
      </div>

      {isOpen && <BandTable unit={unit} mode={mode} />}
    </div>
  )
}

// what each column means — a header's tooltip
const COLUMN_HINT = {
  fleet:     'Frequência real do plano na faixa, em carros: ciclo × partidas ÷ minutos',
  proposed:  'Carros inteiros propostos para a faixa',
  occupancy: 'Ocupação da hora mais carregada da faixa, no sentido mais carregado: atual → com a proposta / referência da intensidade (pico ou fora dele)',
  headway:   'Intervalo entre partidas: atual → com a proposta',
  needed:    'Frota que leva a hora mais carregada à ocupação de referência, sem arredondar',
}

function Th({ hint, children, left }: { hint?: string; children: React.ReactNode; left?: boolean }) {
  return (
    <th title={hint} className={cn(left && '!text-left', hint && 'cursor-help')}>
      <span className={cn(hint && 'underline decoration-dotted underline-offset-2')}>{children}</span>
    </th>
  )
}

/** The proposed change band by band — and, in a family, line by line within the band. */
function BandTable({ unit, mode }: { unit: AdherenceUnit; mode: AdherenceMode }) {
  const text   = MODE_TEXT[mode]
  const family = unit.lineIds.length > 1
  const codeOf = (lineId: string) => unit.codes[unit.lineIds.indexOf(lineId)] ?? ''
  return (
    <div className="ml-14 mt-1 rounded-md border border-border overflow-hidden">
      <table className="w-full text-xs tabular-nums">
        <thead className="bg-muted/40 text-muted-foreground">
          <tr className="[&>th]:px-2 [&>th]:py-1.5 [&>th]:font-medium [&>th]:text-right">
            <Th left>Faixa</Th>
            {family && <Th left>Linha</Th>}
            <Th hint={COLUMN_HINT.fleet}>Frota</Th>
            <Th hint={COLUMN_HINT.proposed}>Proposta</Th>
            <Th hint={text.changeHint}>{text.change}</Th>
            <Th hint={COLUMN_HINT.occupancy}>Ocupação</Th>
            <Th hint={COLUMN_HINT.headway}>Intervalo</Th>
            <Th hint={COLUMN_HINT.needed}>Necessária</Th>
            <Th hint={text.columnHint}>{text.column}</Th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {unit.bands.map(band => {
            const changed = band.lines.some(l => l.proposed != null)
            const rows = band.lines.length
            return (
              <Fragment key={band.from}>
                {band.lines.map((l, k) => (
                  <tr key={l.lineId} className={cn('[&>td]:px-2 [&>td]:py-1 [&>td]:text-right', changed && 'bg-yellow-500/5')}>
                    {k === 0 && (
                      <td rowSpan={rows} className="!text-left align-top whitespace-nowrap">
                        {hourToLabel(band.from)}–{hourToLabel(band.to)}
                        {band.isPeak && <span className="ml-1.5 text-muted-foreground">pico</span>}
                      </td>
                    )}
                    {family && <td className="!text-left font-medium">{codeOf(l.lineId)}</td>}
                    <td>{fmt1(l.fleet)}</td>
                    <td>{l.proposed ?? '—'}</td>
                    <td className={cn(l.proposed != null && 'font-semibold text-yellow-600 dark:text-yellow-400')}>{l.proposed == null ? '—' : l.proposed < l.fleet ? `−${fmt1(l.fleet - l.proposed)}` : `+${fmt1(l.proposed - l.fleet)}`}</td>
                    {k === 0 && (
                      <td rowSpan={rows} className="align-top whitespace-nowrap">
                        <Occ value={band.occupancy} />
                        {changed && <> → <Occ value={band.occupancyAfter} bold /></>}
                        <span className="text-muted-foreground"> / {band.reference}%</span>
                      </td>
                    )}
                    <td className="whitespace-nowrap">
                      {fmtMin(l.headway)}
                      {l.proposed != null && <> → <span className="font-semibold">{fmtMin(l.headwayAfter)}</span></>}
                    </td>
                    {k === 0 && (
                      <>
                        <td rowSpan={rows} className="align-top">{band.neededFleet == null ? '—' : fmt1(band.neededFleet)}</td>
                        <td rowSpan={rows} className="align-top">{(mode === 'SHORTAGE' ? band.shortVehHours : band.slackVehHours) > 0.05 ? fmt1(mode === 'SHORTAGE' ? band.shortVehHours : band.slackVehHours) : '—'}</td>
                      </>
                    )}
                  </tr>
                ))}
              </Fragment>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

function Stat({ label, hint, value }: { label: string; hint: string; value: React.ReactNode }) {
  return (
    <div className="flex flex-col cursor-help" title={hint}>
      <span className="text-[11px] text-muted-foreground whitespace-nowrap">{label}</span>
      <span className="text-sm tabular-nums">{value}</span>
    </div>
  )
}

// occupancy at the plan's supply: low is the slack, past 100% a band short of supply
function Occ({ value, bold }: { value: number | null; bold?: boolean }) {
  if (value == null) return <span className="text-muted-foreground">—</span>
  return (
    <span className={cn(value < 50 && 'text-yellow-600 dark:text-yellow-400', value > 100 && 'text-destructive', bold && 'font-semibold')}>
      {Math.round(value)}%
    </span>
  )
}

const SPARK_FROM = 4

function SparkLegend({ mode }: { mode: AdherenceMode }) {
  const item = (swatch: React.ReactNode, label: string) => (
    <span className="flex items-center gap-1">{swatch}{label}</span>
  )
  return (
    <div className="flex items-center justify-end gap-3 text-[10px] text-muted-foreground">
      {item(<span className="inline-block w-3 h-0.5 bg-sky-500" />, 'oferta')}
      {item(<span className="inline-block w-2.5 h-2.5 rounded-[2px] bg-foreground/20" />, 'necessária')}
      {mode === 'SHORTAGE'
        ? item(<span className="inline-block w-2.5 h-2.5 rounded-[2px] bg-destructive/40" />, 'falta')
        : item(<span className="inline-block w-2.5 h-2.5 rounded-[2px] bg-yellow-500/40" />, 'sobra')}
      {item(<span className="inline-block w-2.5 h-2.5 rounded-[2px] bg-primary/15 border-t-2 border-primary/60" />, 'pico')}
    </div>
  )
}

/** Supply (step line) over the need (filled area), band by band; the slack (or, in SHORTAGE, the
 *  shortage) between them, the peaks shaded. */
function Spark({ bands, peakHours, mode }: { bands: AdherenceBand[]; peakHours: [number, number][]; mode: AdherenceMode }) {
  const W = 300, H = 44, AXIS = 10, PH = H - AXIS
  const end = Math.max(24, ...bands.map(b => b.to))
  const max = Math.max(1, ...bands.map(b => Math.max(b.fleet, b.neededFleet ?? 0)))
  const x   = (h: number) => (Math.max(SPARK_FROM, Math.min(end, h)) - SPARK_FROM) / (end - SPARK_FROM) * W
  const y   = (v: number) => PH - v / max * (PH - 2)
  const need = (b: AdherenceBand) => b.neededFleet ?? 0
  const needArea   = `M${x(bands[0]?.from ?? SPARK_FROM)},${PH} `
    + bands.map(b => `L${x(b.from)},${y(need(b))} L${x(b.to)},${y(need(b))}`).join(' ')
    + ` L${x(bands[bands.length - 1]?.to ?? end)},${PH} Z`
  const supplyLine = bands.map((b, i) => `${i === 0 ? 'M' : 'L'}${x(b.from)},${y(b.fleet)} L${x(b.to)},${y(b.fleet)}`).join(' ')
  return (
    <svg width={W} height={H} className="block">
      {peakHours.map(([a, b]) => (
        <g key={a}>
          <rect x={x(a)} y={0} width={x(b) - x(a)} height={PH} className="fill-primary/10" />
          <rect x={x(a)} y={0} width={x(b) - x(a)} height={2} className="fill-primary/60" />
        </g>
      ))}
      {mode === 'EXCESS' && bands.map(b => b.fleet > need(b) && (
        <rect key={b.from} x={x(b.from)} y={y(b.fleet)} width={x(b.to) - x(b.from)} height={y(need(b)) - y(b.fleet)} className="fill-yellow-500/25" />
      ))}
      {bands.length > 0 && <path d={needArea} className="fill-foreground/20" />}
      {mode === 'SHORTAGE' && bands.map(b => need(b) > b.fleet && (
        <rect key={b.from} x={x(b.from)} y={y(need(b))} width={x(b.to) - x(b.from)} height={y(b.fleet) - y(need(b))} className="fill-destructive/40" />
      ))}
      <path d={supplyLine} className="fill-none stroke-sky-500" strokeWidth={1.5} />
      {[6, 9, 12, 15, 18, 21].map(h => (
        <text key={h} x={x(h)} y={H - 1} textAnchor="middle" className="fill-muted-foreground text-[9px]">{h}h</text>
      ))}
    </svg>
  )
}
