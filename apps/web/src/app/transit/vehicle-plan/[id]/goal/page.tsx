'use client'

// Goal planning (docs/architecture/transit/goal-planning.md): the goal (step 1), the suggestion (step 2)
// and the generation (step 3). The API builds the context and the suggested levers; every edit of a
// lever is re-evaluated here with the same pure functions (evaluateGoal). Generating rewrites the
// lines with cuts in the plan (a draft); optimizing afterwards is optional.

import { useEffect, useMemo, useRef, useState } from 'react'
import { useParams, useRouter, useSearchParams } from 'next/navigation'
import { useQuery } from '@tanstack/react-query'
import {
  evaluateGoal, suggestGoalLevers, hourToLabel, GOAL_NO_BRANCH, GOAL_KINDS, mapAdherenceCuts, adherenceCutsStorageKey, FLEET_TOLERANCE,
  type AdherenceCut, isFleetGoal, isReduceGoal, trunkRoles, alignerStretch,
  type VehiclePlanGoal, type VehiclePlanGoalInput, type GoalContext, type GoalLever, type GoalEvaluation,
  type GoalLeverDetail, type GoalLine, type GoalLineAlert, type GoalWindowChange, type GoalKind, type GoalKmWindow, type GoalTrunk,
} from '@nyx/schemas'
import { Breadcrumb } from '@/components/ui/breadcrumb'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Stepper } from '@/components/ui/stepper'
import { Badge } from '@/components/ui/badge'
import { MultiSelect } from '@/components/ui/multi-select'
import { useTopbarActions } from '@/components/layout/topbar-actions-context'
import { useShortcut, useFieldKeybinds } from '@/lib/keywatch'
import { KeyHint } from '@/core/FieldRenderer'
import { useToast } from '@/lib/toast-context'
import { useConfirm } from '@/lib/confirm-context'
import { apiFetch, getToken } from '@/lib/auth'
import { Icons } from '@/lib/icons'
import { extractError, cn } from '@/lib/utils'

const FORM_ID = 'vehicle-plan-goal-form'

interface GoalOptions {
  plan:     { id: string; description: string | null; status: string; dayTypeCode: string; dayTypeName: string; dayTypeColor: string | null }
  lines:    { lineId: string; code: string; name: string; branchIds: string[] }[]
  branches: { id: string; name: string; abbr: string; isControlled: boolean }[]
}

interface GoalAnalysis {
  goal:       VehiclePlanGoal
  context:    GoalContext
  levers:     GoalLever[]
  evaluation: GoalEvaluation
  trunks:     GoalTrunk[]
}

interface GoalGenerationResult {
  kind:      GoalKind
  reference: number
  ceiling:   number
  after:     number
  kmBefore:  number
  kmAfter:   number
  kmTarget:  number | null
  reached:   boolean
  lines:     { lineId: string; code: string; trips: number; blocks: number; changes: GoalWindowChange[]; warnings: string[]; interleaved: { partnerCode: string; moved: number }[] }[]
  skipped:   { lineId: string; code: string; reason: string }[]
  keptAfterMidnight: number
  fragments: number
  warnings:  string[]
}

type GenerationLine = GoalGenerationResult['lines'][number]
type GenerationSkip = GoalGenerationResult['skipped'][number]
type GenerationStage = 'load' | 'lines' | 'fragments' | 'write' | 'verify'

// what the generation job streams (VehiclePlanGoalJobsService)
type GenerationEvent =
  | { type: 'stage'; stage: GenerationStage; label: string }
  | { type: 'line'; index: number; total: number; line?: GenerationLine; skipped?: GenerationSkip }
  | { type: 'write'; label: string; done: number; total: number }
  | { type: 'done'; result: GoalGenerationResult }
  | { type: 'error'; message: string }

interface GenerationProgress {
  stage:   GenerationStage
  index:   number
  total:   number
  lines:   GenerationLine[]
  skipped: GenerationSkip[]
  // where the write is (applyDiff) — the longest stage
  write:   { label: string; done: number; total: number } | null
  error:   string | null
}

const STAGES: { stage: GenerationStage; label: string }[] = [
  { stage: 'load',      label: 'Carregando o plano' },
  { stage: 'lines',     label: 'Gerando as linhas' },
  { stage: 'fragments', label: 'Ajustando os carros de outras linhas' },
  { stage: 'write',     label: 'Gravando no plano' },
  { stage: 'verify',    label: 'Verificando a meta' },
]

interface FormState {
  kind:                  GoalKind
  amount:                number
  kmMode:                GoalKmWindow['mode']
  kmFrom:                number
  kmTo:                  number
  branchIds:             string[]
  lineIds:               string[]
  lockedLineIds:         string[]
  maxCutPerBand:         string
  maxHeadwayMinutes:     string
  useLinesWithoutDemand: boolean
  fewestLines:           boolean
  // band limits from the adherence (not on the form)
  splits:                number[]
}

const EMPTY_FORM: FormState = {
  kind: 'FLEET_REDUCE', amount: 5, kmMode: 'OFF_PEAK', kmFrom: 9, kmTo: 15,
  branchIds: [], lineIds: [], lockedLineIds: [],
  maxCutPerBand: '', maxHeadwayMinutes: '', useLinesWithoutDemand: true, fewestLines: true, splits: [],
}

/** A goal prefilled by the adherence's "Ajustar" — ?kind=&amount=&lines=&branches=&maxHeadway=&splits= (and
 *  &cuts=adherence: its cuts wait in sessionStorage); without a known kind, the empty form. The window
 *  is the whole day: the adherence measures every band. */
function formFromParams(params: { get(name: string): string | null }): FormState {
  const kind = params.get('kind')
  if (!kind || !(GOAL_KINDS as readonly string[]).includes(kind)) return EMPTY_FORM
  const list   = (name: string) => (params.get(name) ?? '').split(',').filter(Boolean)
  const amount = Number(params.get('amount'))
  return {
    ...EMPTY_FORM,
    kind:              kind as GoalKind,
    amount:            amount > 0 ? amount : EMPTY_FORM.amount,
    kmMode:            'ALL',
    branchIds:         list('branches'),
    lineIds:           list('lines'),
    maxHeadwayMinutes: params.get('maxHeadway') ?? '',
    splits:            list('splits').map(Number).filter(Number.isFinite),
  }
}

const GOAL_KIND_LABEL: Record<GoalKind, string> = {
  FLEET_REDUCE:   'Reduzir frota',
  FLEET_INCREASE: 'Aumentar frota',
  KM_REDUCE:      'Reduzir km produtiva',
  KM_INCREASE:    'Aumentar km produtiva',
}

// half-hour steps for the km window limits
const HALF_HOURS = Array.from({ length: 49 }, (_, i) => i / 2)

const LINE_ALERT: Record<GoalLineAlert, string> = {
  NO_DEMAND: 'Sem demanda: impacto na ocupação não avaliado',
  NO_KM:     'Sem km cadastrada: a linha não entra em metas de km',
  NO_CYCLE:  'Sem ciclo cadastrado em parte do dia: essas faixas não entram na sugestão',
  ONE_WAY:   'Sentido único em parte do dia (só ida ou só volta por horas seguidas): a geração em ida e volta não reproduz a linha, ela fica fora da sugestão e da geração',
  ASYMMETRIC: 'Fluxo assimétrico: a linha tem bem mais idas que voltas (ou o contrário) — a geração recria ida e volta pareadas',
  IRREGULAR: 'Frota divergente: no plano atual, a frota medida pela frequência (ciclo ÷ intervalo) difere em mais de 1 carro da frota em serviço nos blocos — vem do plano, não do corte',
  LOCKED:    'Tem viagens em bloco travado: gerar a linha tira essas viagens do bloco',
  BUNDLED:   'Tem grupos de viagens: gerar a linha desfaz os grupos',
  DRIFTED:   'Já diverge da OSO: reforços e viagens editadas à mão saem ao gerar',
}

const fmtMin    = (v: number) => (Number.isFinite(v) ? `${Math.round(v)}'` : '—')
const fmtKm     = (v: number) => `${Math.round(v).toLocaleString('pt-BR')} km`
// the goal's peaks are fractional (vehicles on the road on average per half hour) — one decimal
const fmtCars   = (v: number) => `${v.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} carros`
const fmtPct    = (v: number | null) => (v == null ? '—' : `${Math.round(v)}%`)

function toGoalInput(f: FormState): VehiclePlanGoalInput {
  return {
    kind:                  f.kind,
    amount:                f.amount,
    kmWindow:              { mode: f.kmMode, from: f.kmMode === 'RANGE' ? f.kmFrom : null, to: f.kmMode === 'RANGE' ? f.kmTo : null },
    branchIds:             f.branchIds,
    lineIds:               f.lineIds,
    lockedLineIds:         f.lockedLineIds,
    maxCutPerBand:         f.maxCutPerBand ? Number(f.maxCutPerBand) : null,
    maxHeadwayMinutes:     f.maxHeadwayMinutes ? Number(f.maxHeadwayMinutes) : null,
    useLinesWithoutDemand: f.useLinesWithoutDemand,
    strategy:              f.fewestLines ? 'FEWEST_LINES' : 'LEAST_IMPACT',
    splits:                f.splits,
  }
}

/** The analysis with the adherence's cuts (or reinforcements, negative cuts) as its levers, and the
 *  goal made what they reach: the cars off (or onto) the plan's peak when they move it, else the km they
 *  take off (or add) — rounded down to the form's 0.5 step, so the goal reads reached. */
function withAdherenceCuts(result: GoalAnalysis, cuts: AdherenceCut[]): GoalAnalysis {
  const levers  = mapAdherenceCuts(result.context, cuts)
  const ev      = evaluateGoal(result.context, result.goal, levers)
  const adds    = levers.some(l => l.cut < 0)
  const kmShare = Math.max(0.5, Math.floor(Math.abs(ev.kmAfter / Math.max(ev.kmBefore, 1) - 1) * 200) / 2)
  // whole cars the peak moved (the goal's tolerance and half-car rule, so it reads reached)
  const carsOff = Math.floor(ev.reference - ev.maxAfter + FLEET_TOLERANCE)
  const carsOn  = Math.round(ev.maxAfter - ev.reference)
  const goal: VehiclePlanGoal = adds
    ? carsOn >= 1
      ? { ...result.goal, kind: 'FLEET_INCREASE', amount: carsOn }
      : { ...result.goal, kind: 'KM_INCREASE', amount: kmShare }
    : carsOff >= 1
      ? { ...result.goal, kind: 'FLEET_REDUCE', amount: carsOff }
      : { ...result.goal, kind: 'KM_REDUCE', amount: kmShare }
  return { ...result, goal, levers }
}

export default function VehiclePlanGoalPage() {
  const { id }    = useParams<{ id: string }>()
  const router    = useRouter()
  const { toast } = useToast()
  const confirm   = useConfirm()

  const searchParams = useSearchParams()
  const [form, setForm]           = useState<FormState>(() => formFromParams(searchParams))
  // a prefilled goal is analyzed on arrival, once
  const analyzeOnArrival = useRef(form !== EMPTY_FORM)
  // the adherence's cuts: the first analysis takes them instead of its own suggestion
  const pendingCuts = useRef<AdherenceCut[] | null>(null)
  const [fromAdherence, setFromAdherence] = useState(false)
  const [analysis, setAnalysis]   = useState<GoalAnalysis | null>(null)
  const [levers, setLevers]       = useState<GoalLever[]>([])
  const [extraLines, setExtraLines] = useState<string[]>([])
  // lines the user dropped from the suggestion — their cuts stay (re-checking brings them back)
  // but don't count; lines added by "Completar meta" in their place
  const [excludedLines, setExcludedLines]     = useState<string[]>([])
  const [substituteLines, setSubstituteLines] = useState<string[]>([])
  const [isPending, setIsPending] = useState(false)
  const [optimizeAfter, setOptimizeAfter] = useState(false)
  const [generation, setGeneration]       = useState<GoalGenerationResult | null>(null)
  const [progress, setProgress]           = useState<GenerationProgress | null>(null)
  const streamRef = useRef<EventSource | null>(null)
  useEffect(() => () => streamRef.current?.close(), [])

  const { data: options } = useQuery<GoalOptions>({
    queryKey: ['transit', 'vehicle-plan', id, 'goal-options'],
    queryFn:  async () => {
      const res = await apiFetch(`/transit/vehicle-plan/${id}/goal/options`)
      if (!res.ok) throw new Error('Erro ao carregar o plano')
      return res.json()
    },
  })

  const [acceptedTrunks, setAcceptedTrunks] = useState<string[]>([])
  const activeLevers = useMemo(() => levers.filter(l => !excludedLines.includes(l.lineId)), [levers, excludedLines])
  // trunks start unchecked: one the planner didn't check doesn't relieve the cost either
  const context = useMemo(
    () => (analysis ? { ...analysis.context, trunks: analysis.trunks.filter(t => acceptedTrunks.includes(`${t.lineId}|${t.partnerLineId}`)) } : null),
    [analysis, acceptedTrunks],
  )
  const evaluation = useMemo(
    () => (analysis && context ? evaluateGoal(context, analysis.goal, activeLevers) : null),
    [analysis, context, activeLevers],
  )

  // the trunks touching a line the generation regenerates, with who fits into whom
  const trunkRows = useMemo(() => {
    if (!analysis) return []
    const regenerated = new Set(activeLevers.map(l => l.lineId).filter(id => {
      const line = analysis.context.lines.find(l => l.lineId === id)
      return line && !line.alerts.includes('NO_CYCLE') && !line.alerts.includes('ONE_WAY')
    }))
    const departures = (id: string) => analysis.context.lines.find(l => l.lineId === id)?.bands.reduce((s, b) => s + b.departures, 0) ?? 0
    return analysis.trunks.flatMap(trunk => {
      const roles = trunkRoles(trunk, regenerated, departures)
      if (!roles) return []
      const code = (id: string) => (id === trunk.lineId ? trunk.code : trunk.partnerCode)
      return [{
        key:          `${trunk.lineId}|${trunk.partnerLineId}`,
        trunk,
        aligner:      code(roles.aligner),
        base:         code(roles.base),
        baseRegenerated: regenerated.has(roles.base),
        stretch:      alignerStretch(trunk, roles.aligner),
      }]
    })
  }, [analysis, activeLevers])
  const confirmedTrunks = trunkRows.filter(r => acceptedTrunks.includes(r.key))

  const branchAbbr = (key: string) =>
    key === GOAL_NO_BRANCH ? 'Sem empresa' : options?.branches.find(b => b.id === key)?.abbr ?? key.slice(0, 6)

  // the uncontrolled companies with vehicles on the line: generating it remakes their trips too
  const sharedWith = (lineId: string) => {
    const ids = options?.lines.find(l => l.lineId === lineId)?.branchIds ?? []
    return (options?.branches ?? []).filter(b => !b.isControlled && ids.includes(b.id)).map(b => b.abbr)
  }

  async function analyze(e?: React.FormEvent) {
    e?.preventDefault()
    if (isPending) return
    setIsPending(true)
    try {
      const res  = await apiFetch(`/transit/vehicle-plan/${id}/goal/analyze`, { method: 'POST', body: JSON.stringify(toGoalInput(form)) })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) { toast.error(extractError(json, 'Erro ao analisar')); return }
      let result = json as GoalAnalysis
      setFromAdherence(false)
      if (pendingCuts.current) {
        result = withAdherenceCuts(result, pendingCuts.current)
        pendingCuts.current = null
        setForm(f => ({ ...f, kind: result.goal.kind, amount: result.goal.amount }))
        setFromAdherence(true)
      }
      setAnalysis(result)
      setLevers(result.levers)
      setExtraLines([])
      setExcludedLines([])
      setSubstituteLines([])
      setGeneration(null)
      setProgress(null)
      setAcceptedTrunks([])
    } finally {
      setIsPending(false)
    }
  }

  function reset() {
    // a goal prefilled from the URL would come back on reload
    if (searchParams.toString()) router.replace(`/transit/vehicle-plan/${id}/goal`)
    setForm(EMPTY_FORM)
    setFromAdherence(false)
    setAnalysis(null)
    setLevers([])
    setExtraLines([])
    setExcludedLines([])
    setSubstituteLines([])
    setGeneration(null)
    setProgress(null)
    setAcceptedTrunks([])
  }

  // step 3 — rewrites the lines with cuts in the plan; the analysis is stale afterwards
  async function generate() {
    if (!analysis || activeLevers.length === 0 || isPending) return
    const lineIds = [...new Set(activeLevers.map(l => l.lineId))]
    const lines   = analysis.context.lines.filter(l => lineIds.includes(l.lineId))
    const flagged = lines.filter(l => l.alerts.some(a => ['LOCKED', 'BUNDLED', 'DRIFTED', 'ASYMMETRIC'].includes(a)))
    const ok = await confirm({
      title:        `Gerar tabelas de ${lines.length} linha(s)?`,
      description:  `${lines.map(l => l.code).join(', ')} serão regeneradas inteiras neste plano e ficarão divergentes da OSO para revisão.`
        + (flagged.length > 0 ? ` Com alerta: ${flagged.map(l => l.code).join(', ')} (blocos travados, grupos, viagens fora do gerador ou fluxo assimétrico).` : '')
        + (confirmedTrunks.length > 0 ? ` Intercalação: ${confirmedTrunks.map(r => `${r.aligner} no ${r.base}`).join(', ')}.` : '')
        + (optimizeAfter ? ' Depois, o solver será iniciado neste plano.' : ''),
      confirmLabel: 'Gerar',
      variant:      'safeConfirm',
    })
    if (!ok) return

    setIsPending(true)
    setGeneration(null)
    setProgress({ stage: 'load', index: 0, total: lineIds.length, lines: [], skipped: [], write: null, error: null })
    try {
      const jobId = crypto.randomUUID()
      const res   = await apiFetch(`/transit/vehicle-plan/${id}/goal/generate/start`, {
        method: 'POST',
        body:   JSON.stringify({
          jobId, goal: analysis.goal, levers: activeLevers,
          // not the ones "Completar meta" or the user added
          adherenceLineIds: fromAdherence ? [...new Set(analysis.levers.map(l => l.lineId))] : [],
          interleave: confirmedTrunks.map(r => ({ lineId: r.trunk.lineId, partnerLineId: r.trunk.partnerLineId })),
        }),
      })
      if (!res.ok) {
        toast.error(extractError(await res.json().catch(() => ({})), 'Erro ao gerar'))
        setProgress(null)
        return
      }
      const result = await followGeneration(jobId)
      if (!result) return
      setGeneration(result)
      setAnalysis(null)
      setLevers([])
      setExtraLines([])
      setExcludedLines([])
      setSubstituteLines([])
      if (result.reached) toast.success('Tabelas geradas: meta atingida')
      else {
        toast.warning('Tabelas geradas, mas a meta não foi atingida por completo — analise de novo para completar')
        // the next analysis starts from the generated plan: what's left of the goal
        setForm(f => ({ ...f, amount: remainingAmount(result) }))
      }

      if (optimizeAfter) {
        const start = await apiFetch(`/transit/vehicle-plan/${id}/solver/start`, {
          method: 'POST', body: JSON.stringify({ jobId: crypto.randomUUID(), params: { start: 'current', direction: 'fleet' } }),
        })
        if (!start.ok) { toast.error(extractError(await start.json().catch(() => ({})), 'Erro ao iniciar o solver')); return }
        router.push(`/transit/vehicle-plan/${id}?optimize=1`)
      }
    } finally {
      setIsPending(false)
    }
  }

  // the job's progress until it ends — the result, or null when it failed (the error stays shown)
  function followGeneration(jobId: string): Promise<GoalGenerationResult | null> {
    return new Promise(resolve => {
      streamRef.current?.close()
      const es = new EventSource(`/api/transit/vehicle-plan/${id}/goal/generate/stream?jobId=${jobId}&token=${encodeURIComponent(getToken())}`)
      streamRef.current = es
      const fail = (message: string) => {
        es.close()
        setProgress(p => (p ? { ...p, error: message } : p))
        toast.error(message)
        resolve(null)
      }
      es.onmessage = ev => {
        const msg = JSON.parse(ev.data) as GenerationEvent
        if (msg.type === 'stage') setProgress(p => (p ? { ...p, stage: msg.stage } : p))
        if (msg.type === 'line') {
          setProgress(p => p && {
            ...p, index: msg.index, total: msg.total,
            lines:   msg.line    ? [...p.lines, msg.line]       : p.lines,
            skipped: msg.skipped ? [...p.skipped, msg.skipped]  : p.skipped,
          })
        }
        if (msg.type === 'write') setProgress(p => (p ? { ...p, write: { label: msg.label, done: msg.done, total: msg.total } } : p))
        if (msg.type === 'done') { es.close(); setProgress(null); resolve(msg.result) }
        if (msg.type === 'error') fail(msg.message)
      }
      es.onerror = () => fail('Conexão com a geração perdida — confira o plano antes de gerar de novo')
    })
  }

  function toggleLine(lineId: string) {
    setExcludedLines(prev => (prev.includes(lineId) ? prev.filter(x => x !== lineId) : [...prev, lineId]))
  }

  // fills what the dropped lines left of the goal with other lines, keeping the cuts in place
  function completeGoal() {
    if (!analysis || !context) return
    const goal  = { ...analysis.goal, lockedLineIds: [...analysis.goal.lockedLineIds, ...excludedLines] }
    const next  = suggestGoalLevers(context, goal, activeLevers)
    const added = [...new Set(next.map(l => l.lineId))].filter(lineId => !activeLevers.some(l => l.lineId === lineId))
    if (next.length === activeLevers.length && next.every(n => activeLevers.some(a => a.lineId === n.lineId && a.bandIndex === n.bandIndex && a.cut === n.cut))) {
      toast.error('Nenhuma outra linha consegue completar a meta dentro das restrições')
      return
    }
    setLevers([...next, ...levers.filter(l => excludedLines.includes(l.lineId))])
    setSubstituteLines(prev => [...new Set([...prev, ...added])])
  }

  // empresas filter → only lines run by one of them; selections outside it are dropped
  const linesForBranches = (branchIds: string[]) => (options?.lines ?? [])
    .filter(l => branchIds.length === 0 || l.branchIds.some(b => branchIds.includes(b)))
  function changeForm(next: FormState) {
    if (next.branchIds !== form.branchIds) {
      const allowed = new Set(linesForBranches(next.branchIds).map(l => l.lineId))
      next = { ...next, lineIds: next.lineIds.filter(x => allowed.has(x)), lockedLineIds: next.lockedLineIds.filter(x => allowed.has(x)) }
    }
    setForm(next)
  }

  function setCut(lineId: string, bandIndex: number, cut: number) {
    setLevers(prev => {
      const rest = prev.filter(l => !(l.lineId === lineId && l.bandIndex === bandIndex))
      return cut !== 0 ? [...rest, { lineId, bandIndex, cut }] : rest
    })
  }

  const backToPlan = () => router.push(`/transit/vehicle-plan/${id}`)

  useTopbarActions(
    [
      { label: 'Voltar ao plano', icon: Icons.ArrowLeft, onClick: backToPlan, variant: 'ghost' as const, keybind: 'ALT+V' },
      { label: 'Limpar', icon: Icons.Undo2, onClick: reset, disabled: !analysis && form === EMPTY_FORM, keybind: 'ALT+L' },
      { label: isPending ? 'Analisando…' : 'Analisar', icon: isPending ? Icons.Loader2 : Icons.Search, type: 'submit' as const, form: FORM_ID, disabled: isPending, primary: true, keybind: 'ALT+G' },
    ],
    [isPending, analysis, form],
  )

  useShortcut('alt+g', () => {
    (document.getElementById(FORM_ID) as HTMLFormElement | null)?.requestSubmit()
  }, { desc: 'Analisar meta', icon: Icons.Search, origin: 'vehicle-plan/goal' })
  useShortcut('alt+v', backToPlan, { desc: 'Voltar ao plano', icon: Icons.ArrowLeft, origin: 'vehicle-plan/goal' })
  useShortcut('alt+l', reset, { desc: 'Limpar meta', icon: Icons.Undo2, display: false, origin: 'vehicle-plan/goal' })

  useEffect(() => {
    if (!analyzeOnArrival.current) return
    analyzeOnArrival.current = false
    if (searchParams.get('cuts') === 'adherence') {
      const key = adherenceCutsStorageKey(id)
      try { pendingCuts.current = JSON.parse(sessionStorage.getItem(key) ?? 'null') } catch { pendingCuts.current = null }
      sessionStorage.removeItem(key)
    }
    ;(document.getElementById(FORM_ID) as HTMLFormElement | null)?.requestSubmit()
  }, [id, searchParams])

  const lineOptions   = linesForBranches(form.branchIds).map(l => ({ id: l.lineId, label: l.code, secondary: l.name }))
  const branchOptions = (options?.branches ?? []).map(b => ({ id: b.id, label: b.name, secondary: b.abbr }))

  return (
    <div className="p-6 flex flex-col gap-6">
      <Breadcrumb segments={[
        { label: 'Início', href: '/' },
        { label: 'Operação', href: '/transit' },
        { label: 'Planejamentos', href: '/transit/vehicle-plan' },
        { label: options?.plan.description ?? '…', href: `/transit/vehicle-plan/${id}` },
        { label: 'Planejar por meta' },
      ]} />

      {options && options.plan.status !== 'DRAFT' && (
        <div className="flex items-center gap-2 rounded-sm px-4 py-3 text-sm bg-yellow-500/15 text-yellow-700 dark:text-yellow-300">
          <Icons.Info className="w-4 h-4 shrink-0" />
          <span>Plano não é rascunho: a análise funciona, mas para gerar as tabelas é preciso criar uma cópia rascunho do plano.</span>
        </div>
      )}

      {fromAdherence && (
        <div className="flex items-center gap-2 rounded-sm px-4 py-3 text-sm bg-sky-500/15 text-sky-700 dark:text-sky-300">
          <Icons.Info className="w-4 h-4 shrink-0" />
          <span>Ajustes trazidos da Aderência (cortes ou reforços), faixa a faixa; a meta mostra o que eles alcançam. Analisar de novo troca pela sugestão da meta.</span>
        </div>
      )}

      <GoalForm
        form={form} onChange={changeForm} onSubmit={analyze}
        lineOptions={lineOptions} branchOptions={branchOptions}
      />

      {progress && <GenerationProgressPanel progress={progress} onClose={() => setProgress(null)} />}
      {generation && <GenerationResult result={generation} onOpenPlan={backToPlan} />}

      {analysis && evaluation && (
        <>
          <GenerationBar
            canGenerate={options?.plan.status === 'DRAFT' && activeLevers.length > 0 && !isPending}
            isDraft={options?.plan.status === 'DRAFT'}
            optimizeAfter={optimizeAfter}
            onToggleOptimize={() => setOptimizeAfter(v => !v)}
            onGenerate={generate}
            isPending={isPending}
          />
          {trunkRows.length > 0 && (
            <TrunkPanel
              rows={trunkRows}
              checked={acceptedTrunks}
              onToggle={key => setAcceptedTrunks(prev => (prev.includes(key) ? prev.filter(k => k !== key) : [...prev, key]))}
            />
          )}
          <GoalSummary evaluation={evaluation} goal={analysis.goal} lineCount={new Set(activeLevers.map(l => l.lineId)).size} />
          <LeverList
            context={analysis.context}
            evaluation={evaluation}
            levers={levers}
            extraLines={extraLines}
            excludedLines={excludedLines}
            substituteLines={substituteLines}
            onAddLine={lineId => setExtraLines(prev => [...prev, lineId])}
            onToggleLine={toggleLine}
            onComplete={completeGoal}
            onCut={setCut}
            branchAbbr={branchAbbr}
            sharedWith={sharedWith}
            filteredBranches={analysis.goal.branchIds}
            goal={analysis.goal}
          />
        </>
      )}
    </div>
  )
}

// ── step 1: goal ─────────────────────────────────────────────────────────────

// Ctrl+Shift+<key> focuses the field, as AutoForm does — only the letters the shortcut
// convention lists as safe (docs/architecture/keyboard-shortcuts.md)
const FIELD_KEYS = {
  kind:                  { key: 'a', id: 'goal-kind' },
  amount:                { key: 'c', id: 'goal-amount' },
  kmMode:                { key: 'f', id: 'goal-km-mode' },
  kmFrom:                { key: 'd', id: 'goal-km-from' },
  kmTo:                  { key: 'e', id: 'goal-km-to' },
  branchIds:             { key: 'o', id: 'goal-branches' },
  lineIds:               { key: 'l', id: 'goal-lines' },
  lockedLineIds:         { key: 'x', id: 'goal-locked-lines' },
  maxCutPerBand:         { key: 'k', id: 'goal-max-per-band' },
  maxHeadwayMinutes:     { key: 'g', id: 'goal-max-headway' },
  useLinesWithoutDemand: { key: 's', id: 'goal-without-demand' },
  fewestLines:           { key: 'y', id: 'goal-fewest-lines' },
} as const

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5 min-w-0">
      <span className="text-sm font-medium">{label}</span>
      {children}
      {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
    </label>
  )
}

// the key's hint inside a control that has no keybind prop of its own — clear of a number
// input's spinner or a combobox's chevron
function WithKeyHint({ k, children }: { k: string; children: React.ReactNode }) {
  return (
    <div className="relative">
      {children}
      <KeyHint k={k} className="right-8" />
    </div>
  )
}

// a switch boxed like the inputs beside it, so a row of fields lines up whatever their kind
function ToggleField({ id, keybind, label, hint, checked, onToggle }: {
  id: string; keybind: string; label: string; hint: string; checked: boolean; onToggle: () => void
}) {
  return (
    <div className="flex flex-col gap-1.5 min-w-0">
      <span className="text-sm font-medium">{label}</span>
      {/* the whole box toggles: the switch's own click (mouse or keyboard) bubbles up to it */}
      <div onClick={onToggle} className="relative flex items-center gap-2.5 px-3 py-2 border border-input rounded-sm bg-input-bg cursor-pointer select-none hover:border-ring/60">
        <Switch id={id} checked={checked} onToggle={() => {}} />
        <span className="text-sm text-muted-foreground">{checked ? 'Sim' : 'Não'}</span>
        <KeyHint k={keybind} />
      </div>
      <span className="text-xs text-muted-foreground">{hint}</span>
    </div>
  )
}

function FormSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</h3>
      <div className="grid gap-x-4 gap-y-4 items-start sm:grid-cols-2 lg:grid-cols-4">{children}</div>
    </section>
  )
}

function GoalForm({ form, onChange, onSubmit, lineOptions, branchOptions }: {
  form:          FormState
  onChange:      (f: FormState) => void
  onSubmit:      (e: React.FormEvent) => void
  lineOptions:   { id: string; label: string; secondary?: string }[]
  branchOptions: { id: string; label: string; secondary?: string }[]
}) {
  const set = <K extends keyof FormState>(key: K, value: FormState[K]) => onChange({ ...form, [key]: value })
  useFieldKeybinds(Object.values(FIELD_KEYS).map(f => ({ key: f.key, fieldId: f.id })), 'apps/web/src/app/transit/vehicle-plan/[id]/goal/page')
  const K = FIELD_KEYS
  return (
    <form id={FORM_ID} onSubmit={onSubmit} className="flex flex-col gap-5 rounded-lg border border-border p-5 divide-y divide-border [&>*:not(:first-child)]:pt-5">
      <FormSection title="Meta">
        <Field label="Meta" hint={kindHint(form.kind)}>
          <Select autoFocus id={K.kind.id} keybind={K.kind.key} value={form.kind} onChange={e => set('kind', e.target.value as GoalKind)}>
            {(Object.keys(GOAL_KIND_LABEL) as GoalKind[]).map(k => <option key={k} value={k}>{GOAL_KIND_LABEL[k]}</option>)}
          </Select>
        </Field>
        {isFleetGoal(form.kind)
          ? (
            <Field label={form.kind === 'FLEET_REDUCE' ? 'Carros a reduzir' : 'Carros a aumentar'} hint="No pico do plano">
              <WithKeyHint k={K.amount.key}>
                <Input id={K.amount.id} type="number" min={1} max={500} step={1} value={form.amount} className="w-full md:pr-16"
                  onChange={e => set('amount', Math.max(1, Math.round(Number(e.target.value) || 1)))} />
              </WithKeyHint>
            </Field>
          ) : (
            <Field label={form.kind === 'KM_REDUCE' ? '% de km a reduzir' : '% de km a aumentar'} hint="Da km produtiva do plano (ou das empresas)">
              <WithKeyHint k={K.amount.key}>
                <Input id={K.amount.id} type="number" min={0.5} max={100} step={0.5} value={form.amount} className="w-full md:pr-16"
                  onChange={e => set('amount', Math.min(100, Math.max(0.5, Number(e.target.value) || 0.5)))} />
              </WithKeyHint>
            </Field>
          )}
        {!isFleetGoal(form.kind) && (
          <Field label="Faixa da meta de km" hint="Onde viagens podem ser tiradas ou acrescentadas — o pico do plano nunca sobe">
            <Select id={K.kmMode.id} keybind={K.kmMode.key} value={form.kmMode} onChange={e => set('kmMode', e.target.value as GoalKmWindow['mode'])}>
              <option value="ALL">Dia todo</option>
              <option value="OFF_PEAK">Fora do pico (antes das 05:30, 08:00–15:30, depois das 18:00)</option>
              <option value="RANGE">Entre horários</option>
            </Select>
          </Field>
        )}
        {!isFleetGoal(form.kind) && form.kmMode === 'RANGE' && (
          <div className="grid grid-cols-2 gap-4">
            <Field label="De">
              <Select id={K.kmFrom.id} keybind={K.kmFrom.key} value={String(form.kmFrom)} onChange={e => set('kmFrom', Number(e.target.value))}>
                {HALF_HOURS.slice(0, -1).map(h => <option key={h} value={h}>{hourToLabel(h)}</option>)}
              </Select>
            </Field>
            <Field label="Até">
              <Select id={K.kmTo.id} keybind={K.kmTo.key} value={String(form.kmTo)} onChange={e => set('kmTo', Number(e.target.value))}>
                {HALF_HOURS.slice(1).map(h => <option key={h} value={h}>{hourToLabel(h)}</option>)}
              </Select>
            </Field>
          </div>
        )}
      </FormSection>

      <FormSection title="Escopo">
        <Field label="Empresas" hint="Vazio: o plano todo">
          <WithKeyHint k={K.branchIds.key}>
            <MultiSelect id={K.branchIds.id} className="md:pr-16" value={form.branchIds} options={branchOptions} onChange={v => set('branchIds', v)} placeholder="Todas" />
          </WithKeyHint>
        </Field>
        <Field label="Linhas analisadas" hint="Vazio: todas as linhas do plano">
          <WithKeyHint k={K.lineIds.key}>
            <MultiSelect id={K.lineIds.id} className="md:pr-16" value={form.lineIds} options={lineOptions} onChange={v => set('lineIds', v)} placeholder="Todas" />
          </WithKeyHint>
        </Field>
        <Field label="Linhas travadas" hint="A sugestão nunca mexe nelas">
          <WithKeyHint k={K.lockedLineIds.key}>
            <MultiSelect id={K.lockedLineIds.id} className="md:pr-16" value={form.lockedLineIds} options={lineOptions} onChange={v => set('lockedLineIds', v)} placeholder="Nenhuma" />
          </WithKeyHint>
        </Field>
      </FormSection>

      <FormSection title="Limites e preferências">
        <Field label="Máximo por faixa" hint="Carros que uma faixa de linha pode perder ou ganhar (vazio: sem limite)">
          <WithKeyHint k={K.maxCutPerBand.key}>
            <Input id={K.maxCutPerBand.id} type="number" min={1} value={form.maxCutPerBand} className="w-full md:pr-16" onChange={e => set('maxCutPerBand', e.target.value)} placeholder="Sem limite" />
          </WithKeyHint>
        </Field>
        <Field label="Intervalo máximo (min)" hint="Para cortes. Vazio: o teto do critério Maior Vão">
          <WithKeyHint k={K.maxHeadwayMinutes.key}>
            <Input id={K.maxHeadwayMinutes.id} type="number" min={1} value={form.maxHeadwayMinutes} className="w-full md:pr-16" onChange={e => set('maxHeadwayMinutes', e.target.value)} placeholder="Maior Vão" />
          </WithKeyHint>
        </Field>
        <ToggleField
          id={K.useLinesWithoutDemand.id}
          keybind={K.useLinesWithoutDemand.key}
          label="Usar linhas sem demanda"
          hint="Só depois das linhas com demanda"
          checked={form.useLinesWithoutDemand}
          onToggle={() => set('useLinesWithoutDemand', !form.useLinesWithoutDemand)}
        />
        <ToggleField
          id={K.fewestLines.id}
          keybind={K.fewestLines.key}
          label="Concentrar em menos linhas"
          hint={form.fewestLines
            ? 'Cortes mais fundos em poucas linhas: menos linhas fora da OSO'
            : 'Menor impacto por linha: cortes rasos espalhados em mais linhas'}
          checked={form.fewestLines}
          onToggle={() => set('fewestLines', !form.fewestLines)}
        />
      </FormSection>
    </form>
  )
}

// ── step 2: suggestion ───────────────────────────────────────────────────────

function kindHint(kind: GoalKind): string {
  switch (kind) {
    case 'FLEET_REDUCE':   return 'Nenhum momento do dia acima do pico atual menos X carros'
    case 'FLEET_INCREASE': return 'Até X carros a mais no pico, onde a oferta está curta'
    case 'KM_REDUCE':      return 'Tira viagens na faixa escolhida, sem subir o pico'
    case 'KM_INCREASE':    return 'Acrescenta viagens na faixa escolhida, sem subir o pico'
  }
}

/** What's left of the goal after a partial generation, in the goal's unit (the next analysis
 *  starts from the generated plan). */
function remainingAmount(r: GoalGenerationResult): number {
  switch (r.kind) {
    case 'FLEET_REDUCE':   return Math.max(1, Math.ceil(r.after - r.ceiling - FLEET_TOLERANCE))
    case 'FLEET_INCREASE': return Math.max(1, Math.round(r.ceiling - r.after))
    case 'KM_REDUCE':      return Math.max(0.5, Math.round((r.kmAfter - r.kmTarget!) / r.kmAfter * 200) / 2)
    case 'KM_INCREASE':    return Math.max(0.5, Math.round((r.kmTarget! - r.kmAfter) / r.kmAfter * 200) / 2)
  }
}

function GoalSummary({ evaluation, goal, lineCount }: { evaluation: GoalEvaluation; goal: VehiclePlanGoal; lineCount: number }) {
  const ev = evaluation
  const fleet = isFleetGoal(ev.kind)
  const missing = ev.kind === 'FLEET_REDUCE' ? `Faltam ${fmtCars(ev.maxAfter - ev.ceiling)}`
    : ev.kind === 'FLEET_INCREASE' ? `${fmtCars(ev.maxAfter - ev.reference)} de ${goal.amount} usados`
    : ev.maxAfter > ev.ceiling + FLEET_TOLERANCE ? `Pico subiu ${fmtCars(ev.maxAfter - ev.reference)}`
    : `Faltam ${fmtKm(Math.abs(ev.kmAfter - ev.kmTarget!))}`
  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-3 md:grid-cols-5">
        {fleet ? (
          <>
            <Stat label="Pico atual" value={fmtCars(ev.reference)} />
            <Stat label={ev.kind === 'FLEET_REDUCE' ? 'Teto da meta' : 'Limite da meta'} value={fmtCars(ev.ceiling)}
              sub={`${ev.kind === 'FLEET_REDUCE' ? '−' : '+'}${goal.amount}`} />
            <Stat label="Pico depois" value={fmtCars(ev.maxAfter)} sub={`km ${fmtKm(ev.kmBefore)} → ${fmtKm(ev.kmAfter)}`} />
          </>
        ) : (
          <>
            <Stat label="Km produtiva atual" value={fmtKm(ev.kmBefore)} />
            <Stat label="Meta de km" value={fmtKm(ev.kmTarget!)} sub={`${ev.kind === 'KM_REDUCE' ? '−' : '+'}${goal.amount}%`} />
            <Stat label="Km depois" value={fmtKm(ev.kmAfter)} sub={`pico ${fmtCars(ev.reference)} → ${fmtCars(ev.maxAfter)}`} />
          </>
        )}
        <Stat label="Meta" value={ev.reached ? 'Atingida' : missing} tone={ev.reached ? 'success' : 'warning'}
          sub={!ev.reached && ev.excessSlots.length > 0 ? `${ev.excessSlots.length} meia(s) hora(s) acima do ${ev.kind === 'FLEET_INCREASE' ? 'limite' : 'teto'}` : undefined} />
        <Stat label="Linhas afetadas" value={String(lineCount)} sub="Cada uma diverge da OSO" />
      </div>
      <CurveTable evaluation={ev} />
    </div>
  )
}

function Stat({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: 'success' | 'warning' }) {
  return (
    <div className="rounded-lg border border-border px-4 py-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className={cn('text-lg font-semibold tabular-nums',
        tone === 'success' && 'text-emerald-600 dark:text-emerald-400',
        tone === 'warning' && 'text-yellow-600 dark:text-yellow-400')}>{value}</p>
      {sub && <p className="text-xs text-muted-foreground">{sub}</p>}
    </div>
  )
}

// carros na rua por hora (a maior das duas meias horas), antes e depois
function CurveTable({ evaluation }: { evaluation: GoalEvaluation }) {
  const hours = Array.from({ length: 24 }, (_, h) => h)
  const at = (curve: number[], h: number) => Math.max(curve[h * 2], curve[h * 2 + 1])
  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <table className="text-xs tabular-nums">
        <thead>
          <tr className="text-muted-foreground">
            <th className="px-2 py-1.5 text-left font-medium">Hora</th>
            {hours.map(h => <th key={h} className="px-1.5 py-1.5 font-medium">{String(h).padStart(2, '0')}</th>)}
          </tr>
        </thead>
        <tbody>
          <tr className="border-t border-border">
            <td className="px-2 py-1.5 text-muted-foreground">Antes</td>
            {hours.map(h => <td key={h} className="px-1.5 py-1.5 text-center">{at(evaluation.curveBefore, h)}</td>)}
          </tr>
          <tr className="border-t border-border">
            <td className="px-2 py-1.5 text-muted-foreground">Depois</td>
            {hours.map(h => {
              const v = at(evaluation.curveAfter, h)
              return (
                <td key={h} className={cn('px-1.5 py-1.5 text-center', (evaluation.excessSlots.includes(h * 2) || evaluation.excessSlots.includes(h * 2 + 1)) && 'text-yellow-600 dark:text-yellow-400 font-semibold')}>
                  {v}
                </td>
              )
            })}
          </tr>
          <tr className="border-t border-border">
            <td className="px-2 py-1.5 text-muted-foreground">Variação</td>
            {hours.map(h => {
              const diff = at(evaluation.curveAfter, h) - at(evaluation.curveBefore, h)
              return (
                <td key={h} className={cn('px-1.5 py-1.5 text-center',
                  diff < 0 ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 font-semibold'
                    : diff > 0 ? 'bg-sky-500/15 text-sky-600 dark:text-sky-400 font-semibold' : 'text-muted-foreground')}>
                  {diff === 0 ? '·' : diff > 0 ? `+${diff}` : diff}
                </td>
              )
            })}
          </tr>
        </tbody>
      </table>
    </div>
  )
}

function LeverList({
  context, evaluation, levers, extraLines, excludedLines, substituteLines,
  onAddLine, onToggleLine, onComplete, onCut, branchAbbr, sharedWith, filteredBranches, goal,
}: {
  goal:             VehiclePlanGoal
  context:          GoalContext
  evaluation:       GoalEvaluation
  levers:           GoalLever[]
  extraLines:       string[]
  excludedLines:    string[]
  substituteLines:  string[]
  onAddLine:        (lineId: string) => void
  onToggleLine:     (lineId: string) => void
  onComplete:       () => void
  onCut:            (lineId: string, bandIndex: number, cut: number) => void
  branchAbbr:       (key: string) => string
  sharedWith:       (lineId: string) => string[]
  filteredBranches: string[]
}) {
  const shownIds = [...new Set([...levers.map(l => l.lineId), ...extraLines])]
  const shown    = context.lines
    .filter(l => shownIds.includes(l.lineId))
    .sort((a, b) => a.code.localeCompare(b.code, 'pt-BR', { numeric: true }))
  const runsFiltered = (l: GoalLine) => filteredBranches.length === 0
    || l.bands.some(b => Object.keys(b.branchTrips).some(k => filteredBranches.includes(k)))
  const addable  = context.lines
    .filter(l => !shownIds.includes(l.lineId) && runsFiltered(l)
      && l.bands.some(b => b.cycleMinutes > 0 && (isReduceGoal(goal.kind) ? b.fleet > 1 : b.fleet > 0)))
    .sort((a, b) => a.code.localeCompare(b.code, 'pt-BR', { numeric: true }))
  const details  = new Map(evaluation.levers.map(d => [`${d.lineId}#${d.bandIndex}`, d]))
  const counted  = shown.filter(l => !excludedLines.includes(l.lineId)).length

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-4">
        <h2 className="text-sm font-semibold">
          Sugestão · {counted} linha(s)
          {excludedLines.length > 0 && <span className="font-normal text-muted-foreground"> · {excludedLines.length} desconsiderada(s)</span>}
        </h2>
        {!evaluation.reached && (
          <Button type="button" size="sm" variant="outline" className="ml-auto" onClick={onComplete}
            title="Procura outras linhas para o que falta da meta, mantendo as alterações atuais e sem as linhas desconsideradas">
            <Icons.Sparkles className="w-3.5 h-3.5 mr-1.5" />Completar meta
          </Button>
        )}
        {addable.length > 0 && (
          <div className="w-64">
            <Select value="" onChange={e => e.target.value && onAddLine(e.target.value)} size="sm">
              <option value="">Adicionar linha…</option>
              {addable.map(l => <option key={l.lineId} value={l.lineId}>{l.code}</option>)}
            </Select>
          </div>
        )}
      </div>

      {shown.length === 0 && (
        <p className="text-sm text-muted-foreground">
          Nenhuma faixa pode ser ajustada dentro das restrições. Afrouxe o intervalo máximo, permita linhas sem demanda ou reduza a meta.
        </p>
      )}

      {shown.map(line => (
        <LineCard
          key={line.lineId}
          line={line}
          levers={levers}
          details={details}
          excluded={excludedLines.includes(line.lineId)}
          substitute={substituteLines.includes(line.lineId)}
          onToggle={() => onToggleLine(line.lineId)}
          onCut={onCut}
          branchAbbr={branchAbbr}
          sharedWith={sharedWith(line.lineId)}
          filteredBranches={filteredBranches}
          reduce={isReduceGoal(goal.kind)}
          maxChange={goal.maxCutPerBand}
        />
      ))}
    </div>
  )
}

function LineCard({ line, levers, details, excluded, substitute, onToggle, onCut, branchAbbr, sharedWith, filteredBranches, reduce, maxChange }: {
  // reduce goals take cars out of a band, increase goals add them (a lever's cut < 0)
  reduce:           boolean
  maxChange:        number | null
  line:             GoalLine
  levers:           GoalLever[]
  details:          Map<string, GoalLeverDetail>
  excluded:         boolean
  substitute:       boolean
  onToggle:         () => void
  onCut:            (lineId: string, bandIndex: number, cut: number) => void
  branchAbbr:       (key: string) => string
  // uncontrolled companies that run part of the line
  sharedWith:       string[]
  filteredBranches: string[]
}) {
  const [showAll, setShowAll]     = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const cutOf = (i: number) => levers.find(l => l.lineId === line.lineId && l.bandIndex === i)?.cut ?? 0
  const rows  = line.bands
    .map((band, i) => ({ band, i }))
    .filter(({ band, i }) => band.fleet > 0 && band.cycleMinutes > 0 && (showAll || cutOf(i) !== 0))
  const adjusted = line.bands.filter((_, i) => cutOf(i) !== 0).length

  return (
    <div className={cn('rounded-lg border border-border', excluded && 'opacity-50')}>
      {/* the header's free space collapses the card too; its own controls keep their click */}
      <div
        onClick={() => setCollapsed(v => !v)}
        className={cn('flex flex-wrap items-center gap-2 px-4 py-2.5 cursor-pointer select-none', !collapsed && 'border-b border-border')}
      >
        <button
          type="button" aria-expanded={!collapsed} title={collapsed ? 'Mostrar faixas' : 'Ocultar faixas'}
          onClick={e => { e.stopPropagation(); setCollapsed(v => !v) }}
          className="-ml-1 p-0.5 rounded-sm text-muted-foreground hover:text-foreground focus:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          <Icons.ChevronDown className={cn('w-4 h-4 transition-transform', collapsed && '-rotate-90')} />
        </button>
        <input
          type="checkbox" checked={!excluded} onChange={onToggle} onClick={e => e.stopPropagation()}
          title={excluded ? 'Considerar esta linha no ajuste' : 'Desconsiderar esta linha (as alterações dela deixam de contar para a meta)'}
          className="h-4 w-4 accent-current cursor-pointer"
        />
        <span className="text-sm font-semibold">{line.code}</span>
        {collapsed && <span className="text-xs text-muted-foreground">{adjusted} {adjusted === 1 ? 'faixa ajustada' : 'faixas ajustadas'}</span>}
        {excluded && <Badge label="Desconsiderada" color="muted" />}
        {substitute && !excluded && <Badge label="Substituta" color="info" />}
        {sharedWith.length > 0 && <Badge label={`Linha compartilhada · ${sharedWith.join(', ')}`} color="info" />}
        {line.alerts.map(a => (
          <span key={a} title={LINE_ALERT[a]} className="inline-flex items-center gap-1 text-xs text-yellow-700 dark:text-yellow-300">
            <Icons.AlertTriangle className="w-3.5 h-3.5" />{LINE_ALERT[a].split(':')[0]}
          </span>
        ))}
        {!collapsed && (
          <button type="button" className="ml-auto text-xs text-muted-foreground hover:text-foreground" onClick={e => { e.stopPropagation(); setShowAll(v => !v) }}>
            {showAll ? 'Só faixas ajustadas' : 'Todas as faixas'}
          </button>
        )}
      </div>
      {!collapsed && sharedWith.length > 0 && (
        <p className="px-4 py-2 text-xs text-muted-foreground border-b border-border">
          As viagens de {sharedWith.join(', ')} também serão refeitas. Após gerar, confira no Gantt a distribuição dos carros entre as empresas.
        </p>
      )}
      {!collapsed && <table className="w-full text-sm tabular-nums">
        <thead>
          <tr className="text-xs text-muted-foreground">
            <th className="px-4 py-1.5 text-left font-medium">Faixa</th>
            <th className="px-2 py-1.5 text-left font-medium" title="Carros na frequência da faixa (ciclo ÷ intervalo). Não se somam entre faixas: o mesmo carro roda em várias">{reduce ? 'Carros a menos' : 'Carros a mais'}</th>
            <th className="px-2 py-1.5 text-left font-medium">Frota</th>
            <th className="px-2 py-1.5 text-left font-medium">Intervalo</th>
            <th className="px-2 py-1.5 text-left font-medium">Ocupação</th>
            <th className="px-2 py-1.5 text-left font-medium">Km</th>
            <th className="px-2 py-1.5 text-left font-medium">Empresas</th>
            <th className="px-2 py-1.5 text-left font-medium">Custo</th>
            <th className="px-2 py-1.5 text-left font-medium">Alertas</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ band, i }) => {
            const cut = cutOf(i)
            const d   = details.get(`${line.lineId}#${i}`)
            return (
              <tr key={i} className="border-t border-border">
                <td className="px-4 py-1.5 whitespace-nowrap">{hourToLabel(band.from)}–{hourToLabel(band.to)}</td>
                <td className="px-2 py-1.5">
                  {reduce
                    ? <Stepper value={cut} min={0} max={Math.min(band.fleet - 1, maxChange ?? Infinity)} onChange={v => onCut(line.lineId, i, v)} />
                    : <Stepper value={-cut} min={0} max={maxChange ?? 20} onChange={v => onCut(line.lineId, i, -v)} />}
                </td>
                <td className="px-2 py-1.5 whitespace-nowrap">{band.fleet} → {band.fleet - cut}</td>
                <td className="px-2 py-1.5 whitespace-nowrap">
                  {fmtMin(band.cycleMinutes / band.fleet)} → {d ? fmtMin(d.after.headway) : fmtMin(band.cycleMinutes / band.fleet)}
                  {d?.after.trunkHeadway != null && (
                    <span className="block text-xs text-muted-foreground" title="Intervalo que o passageiro vê com as linhas do tronco: no trecho comum o combinado, no resto o da linha">
                      tronco {fmtMin(d.trunkHeadwayBefore ?? d.after.trunkHeadway)} → {fmtMin(d.after.trunkHeadway)}
                    </span>
                  )}
                </td>
                <td className="px-2 py-1.5 whitespace-nowrap">{d ? `${fmtPct(d.occBefore)} → ${fmtPct(d.after.occupancy)}` : '—'}</td>
                <td className="px-2 py-1.5 whitespace-nowrap">{d ? `${d.kmDelta > 0 ? '−' : '+'}${fmtKm(Math.abs(d.kmDelta))}` : '—'}</td>
                <td className="px-2 py-1.5 whitespace-nowrap text-xs">
                  {d ? <BranchSplit detail={d} branchAbbr={branchAbbr} /> : '—'}
                </td>
                <td className="px-2 py-1.5">{d ? d.after.cost.toFixed(2) : '—'}</td>
                <td className="px-2 py-1.5 text-xs">{d ? <LeverAlerts detail={d} filteredBranches={filteredBranches} /> : null}</td>
              </tr>
            )
          })}
        </tbody>
      </table>}
    </div>
  )
}

function BranchSplit({ detail, branchAbbr }: { detail: GoalLeverDetail; branchAbbr: (key: string) => string }) {
  const keys = Object.keys(detail.byBranchBefore)
  return (
    <span className="flex flex-col">
      {keys.map(k => (
        <span key={k}>{branchAbbr(k)} {detail.byBranchBefore[k]} → {detail.byBranchAfter[k] ?? 0}</span>
      ))}
    </span>
  )
}

function LeverAlerts({ detail, filteredBranches }: { detail: GoalLeverDetail; filteredBranches: string[] }) {
  const alerts: string[] = []
  if (detail.after.blocked) alerts.push('Fora das restrições (intervalo máximo ou faixa sem carro)')
  if (detail.after.tier === 3) alerts.push('Ocupação acima do teto')
  if (detail.after.tier === 2) alerts.push('Sem demanda')
  const others = Object.keys(detail.byBranchBefore).filter(k => filteredBranches.length > 0 && !filteredBranches.includes(k)
    && detail.byBranchBefore[k] !== (detail.byBranchAfter[k] ?? 0))
  if (others.length > 0) alerts.push('Linha compartilhada: afeta empresa fora do filtro')
  if (detail.requirements.length > 0) alerts.push(`Marco: ${detail.requirements.join(', ')}`)
  if (alerts.length === 0) return null
  return (
    <span className="flex flex-col gap-0.5">
      {alerts.map(a => <Badge key={a} label={a} color="warning" />)}
    </span>
  )
}

// ── step 3: generation ───────────────────────────────────────────────────────

function GenerationBar({ canGenerate, isDraft, optimizeAfter, onToggleOptimize, onGenerate, isPending }: {
  canGenerate:      boolean
  isDraft:          boolean
  optimizeAfter:    boolean
  onToggleOptimize: () => void
  onGenerate:       () => void
  isPending:        boolean
}) {
  return (
    <div className="flex flex-wrap items-center gap-4 rounded-lg border border-border px-4 py-3">
      <div className="flex flex-col">
        <span className="text-sm font-medium">Gerar tabelas</span>
        <span className="text-xs text-muted-foreground">
          {isDraft
            ? 'Regenera as linhas alteradas neste plano. Elas ficam divergentes da OSO para revisão; o encaixe com outras linhas fica para o planejador.'
            : 'Só em plano rascunho: crie uma cópia do plano para gerar.'}
        </span>
      </div>
      <label className="ml-auto flex items-center gap-2 text-sm" title="Inicia o solver no plano depois de gerar (a partir dos blocos atuais, priorizando frota)">
        <Switch checked={optimizeAfter} onToggle={onToggleOptimize} disabled={!isDraft} />
        Otimizar após a geração
      </label>
      <Button type="button" size="sm" onClick={onGenerate} disabled={!canGenerate}>
        {isPending ? <Icons.Loader2 className="w-3.5 h-3.5 mr-1.5 animate-spin" /> : <Icons.Play className="w-3.5 h-3.5 mr-1.5" />}
        Gerar tabelas
      </Button>
    </div>
  )
}

const DIRECTION_LABEL: Record<string, string> = { OUTBOUND: 'ida', INBOUND: 'volta', CIRCULAR: 'circular' }

function TrunkPanel({ rows, checked, onToggle }: {
  rows: { key: string; aligner: string; base: string; baseRegenerated: boolean; stretch: { direction: string; stops: string[] } }[]
  checked: string[]
  onToggle: (key: string) => void
}) {
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border px-4 py-3">
      <div className="flex flex-col">
        <span className="text-sm font-medium">Intercalação</span>
        <span className="text-xs text-muted-foreground">
          Linhas com paradas cadastradas em comum. A geração desloca as partidas de uma para passar entre as da outra no trecho comum. Marque o que deve ser intercalado.
        </span>
      </div>
      <ul className="flex flex-col gap-1 text-sm">
        {rows.map(r => (
          <li key={r.key} className={cn(!checked.includes(r.key) && 'opacity-50')}>
            <label className="flex flex-wrap items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={checked.includes(r.key)} onChange={() => onToggle(r.key)} className="h-4 w-4 accent-current cursor-pointer" />
              <span><span className="font-semibold">{r.aligner}</span> se encaixa no <span className="font-semibold">{r.base}</span></span>
              <span className="text-xs text-muted-foreground">
                {r.stretch.stops.join(' → ')} ({DIRECTION_LABEL[r.stretch.direction] ?? r.stretch.direction} do {r.aligner})
                {' · '}{r.baseRegenerated ? `o ${r.base} é gerado primeiro` : `o ${r.base} mantém os horários atuais`}
              </span>
            </label>
          </li>
        ))}
      </ul>
    </div>
  )
}

function GenerationProgressPanel({ progress, onClose }: { progress: GenerationProgress; onClose: () => void }) {
  const current = STAGES.findIndex(s => s.stage === progress.stage)
  const write   = progress.stage === 'write' ? progress.write : null
  const pct     = progress.stage === 'lines'
    ? (progress.total > 0 ? Math.round(progress.index / progress.total * 100) : 0)
    : write && write.total > 0 ? Math.round(write.done / write.total * 100) : null
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-border p-4">
      <div className="flex items-center gap-3">
        <h2 className="text-sm font-semibold">Gerando tabelas</h2>
        {progress.error && (
          <Button type="button" size="sm" variant="outline" className="ml-auto" onClick={onClose}>Fechar</Button>
        )}
      </div>
      <ol className="flex flex-wrap gap-x-5 gap-y-1 text-xs">
        {STAGES.map((s, i) => {
          const failed = progress.error != null && i === current
          const done   = i < current
          return (
            <li key={s.stage} className={cn('flex items-center gap-1.5', i > current && 'text-muted-foreground', failed && 'text-destructive')}>
              {failed ? <Icons.AlertCircle className="w-3.5 h-3.5" />
                : done ? <Icons.CheckCircle className="w-3.5 h-3.5 text-emerald-500" />
                : i === current ? <Icons.Loader2 className="w-3.5 h-3.5 animate-spin" />
                : <span className="w-3.5 h-3.5 rounded-full border border-border" />}
              {s.label}
              {s.stage === 'lines' && i <= current && <span className="text-muted-foreground tabular-nums">({progress.index} de {progress.total})</span>}
            </li>
          )
        })}
      </ol>
      {write && (
        <p className="text-xs text-muted-foreground tabular-nums">
          {write.label}{write.total > 0 && ` (${write.done} de ${write.total})`}
        </p>
      )}
      {pct != null && !progress.error && (
        <div className="w-full h-1 bg-muted rounded-full overflow-hidden">
          <div className="h-full bg-primary transition-all duration-300" style={{ width: `${pct}%` }} />
        </div>
      )}
      {progress.error && <p className="text-sm text-destructive">{progress.error}</p>}
      {(progress.lines.length > 0 || progress.skipped.length > 0) && (
        <div className="flex flex-wrap gap-1.5 text-xs">
          {progress.lines.map(l => (
            <span key={l.lineId} className="rounded-sm border border-border px-2 py-0.5 tabular-nums"
              title={[`${l.trips} viagens em ${l.blocks} carros`, ...l.warnings].join('\n')}>
              <span className="font-semibold">{l.code}</span>
              <span className="text-muted-foreground"> · {l.trips} viagens · {l.blocks} carros</span>
              {l.warnings.length > 0 && <Icons.AlertTriangle className="inline w-3 h-3 ml-1 text-yellow-600 dark:text-yellow-300" />}
            </span>
          ))}
          {progress.skipped.map(sk => (
            <span key={sk.lineId} className="rounded-sm border border-yellow-500/40 px-2 py-0.5 text-yellow-700 dark:text-yellow-300" title={sk.reason}>
              <span className="font-semibold">{sk.code}</span> · não gerada
            </span>
          ))}
        </div>
      )}
    </div>
  )
}

function GenerationResult({ result, onOpenPlan }: { result: GoalGenerationResult; onOpenPlan: () => void }) {
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-border p-4">
      <div className="flex items-center gap-3">
        <h2 className="text-sm font-semibold">Tabelas geradas</h2>
        <Badge label={result.reached ? 'Meta atingida' : 'Meta não atingida por completo'} color={result.reached ? 'success' : 'warning'} />
        <Button type="button" size="sm" variant="outline" className="ml-auto" onClick={onOpenPlan}>
          <Icons.ArrowLeft className="w-3.5 h-3.5 mr-1.5" />Abrir plano
        </Button>
      </div>
      {isFleetGoal(result.kind) ? (
        <div className="grid gap-3 md:grid-cols-3">
          <Stat label="Pico antes" value={fmtCars(result.reference)} />
          <Stat label={result.kind === 'FLEET_REDUCE' ? 'Teto da meta' : 'Limite da meta'} value={fmtCars(result.ceiling)} />
          <Stat label="Pico depois" value={fmtCars(result.after)} tone={result.reached ? 'success' : 'warning'}
            sub={result.reached ? undefined : 'Analise de novo para completar a meta'} />
        </div>
      ) : (
        <div className="grid gap-3 md:grid-cols-4">
          <Stat label="Km antes" value={fmtKm(result.kmBefore)} />
          <Stat label="Meta de km" value={fmtKm(result.kmTarget!)} />
          <Stat label="Km depois" value={fmtKm(result.kmAfter)} tone={result.reached ? 'success' : 'warning'}
            sub={result.reached ? undefined : 'Analise de novo para completar a meta'} />
          <Stat label="Pico" value={`${fmtCars(result.reference)} → ${fmtCars(result.after)}`} />
        </div>
      )}

      <table className="w-full text-sm tabular-nums">
        <thead>
          <tr className="text-xs text-muted-foreground">
            <th className="py-1.5 text-left font-medium">Linha</th>
            <th className="px-2 py-1.5 text-left font-medium">Viagens</th>
            <th className="px-2 py-1.5 text-left font-medium">Faixas alteradas (frota · ciclo)</th>
            <th className="px-2 py-1.5 text-left font-medium">Avisos</th>
          </tr>
        </thead>
        <tbody>
          {result.lines.map(l => (
            <tr key={l.lineId} className="border-t border-border align-top">
              <td className="py-1.5 font-semibold">{l.code}</td>
              <td className="px-2 py-1.5">{l.trips}</td>
              <td className="px-2 py-1.5 text-xs">
                {l.changes.map(c => (
                  <div key={c.from}>
                    {hourToLabel(c.from)}–{hourToLabel(c.to)}: {c.fleetBefore} → {c.fleetAfter} carros
                    {c.cycleAfter !== c.cycleBefore && <span className="text-muted-foreground"> · ciclo {c.cycleBefore} → {c.cycleAfter} min</span>}
                  </div>
                ))}
              </td>
              <td className="px-2 py-1.5 text-xs">
                {l.interleaved.map(i => (
                  <div key={i.partnerCode} className="text-muted-foreground">Intercalada no {i.partnerCode}: {i.moved} volta(s) deslocada(s)</div>
                ))}
                {l.warnings.map(w => <div key={w} className="text-yellow-700 dark:text-yellow-300">{w}</div>)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {(result.skipped.length > 0 || result.warnings.length > 0 || result.fragments > 0 || result.keptAfterMidnight > 0) && (
        <ul className="flex flex-col gap-1 text-xs text-muted-foreground">
          {result.skipped.map(s => <li key={s.lineId}><span className="font-semibold text-foreground">{s.code}</span> não gerada: {s.reason}</li>)}
          {result.fragments > 0 && <li>{result.fragments} carro(s) de outras linhas perderam viagens das linhas geradas — revise o encaixe no Gantt ou otimize o plano</li>}
          {result.keptAfterMidnight > 0 && <li>{result.keptAfterMidnight} viagem(ns) após a meia-noite mantida(s) como estavam</li>}
          {result.warnings.map(w => <li key={w}>{w}</li>)}
        </ul>
      )}
    </div>
  )
}
