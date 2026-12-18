'use client'

import { useState, useRef, useCallback, useEffect } from 'react'
import { createPortal }                  from 'react-dom'
import { useRouter }                     from 'next/navigation'
import { Icons }                         from '@/lib/icons'
import { cn }                            from '@/lib/utils'
import { Button }                        from '@/components/ui/button'
import { Switch }                        from '@/components/ui/switch'
import { Select }                        from '@/components/ui/select'
import { MultiSelect }                   from '@/components/ui/multi-select'
import { Breadcrumb }                    from '@/components/ui/breadcrumb'
import { Input }                         from '@/components/ui/input'
import { useTopbarActions }              from '@/components/layout/topbar-actions-context'
import { useShortcut }                   from '@/lib/keywatch'
import { apiFetch }                      from '@/lib/auth'
import { useToast }                      from '@/lib/toast-context'
import { parseCsv }                      from './csv-parser'
import { cittatiData, type CittatiTrip } from './trip-data'
import { buildHourClusters, suggestCuts, computeWindows, suggestDayTypeCode, daysForDayTypes, keepLiveOverrides } from './cycle-utils'
import type { Window, Methodology, WindowOverrides } from './cycle-utils'
import { CycleMapCanvas }                from './CycleMapCanvas'
import { DayFilter }                     from './DayFilter'
import { LineMatchModal }                from './LineMatchModal'
import { matchLines }                    from './line-match'
import type { CsvData, Direction, DotCluster, RawTrip } from './types'

const DIRECTIONS: Direction[] = ['OUTBOUND', 'INBOUND', 'CIRCULAR']

const DEFAULT_INTERVAL: Record<Direction, number> = {
  OUTBOUND: 1,
  INBOUND:  10,
  CIRCULAR: 5,
}

interface DirState {
  hourClusters:    Map<number, DotCluster[]>
  cuts:            number[]
  subCuts:         number[]
  intervalMinutes: number
  // cycle typed over a window's calculated value (see WindowOverrides)
  overrides:       WindowOverrides
}

type Source = 'cittati' | 'file'

interface LineRecord {
  id:      string
  code:    string
  name?:   string
  metrics: {
    extensionKm?: Record<string, number>
    // keyed by dayTypeCode first (see LineService.applyWindows), then by direction
    windows?:     Record<string, Record<Direction, Window[]>>
  } | null
}

interface SaveAllResult {
  saved:  string[]
  errors: Array<{ code: string; message: string }>
}

interface DayType {
  id:      string
  code:    string
  name:    string
  pattern: unknown
  color?:  string | null
}

const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

// two whole weeks up to yesterday (the BI has no trips of today): every weekday the same number of times
function defaultPeriod(): { from: string; to: string } {
  const to   = new Date(); to.setDate(to.getDate() - 1)
  const from = new Date(to); from.setDate(from.getDate() - 13)
  return { from: isoDay(from), to: isoDay(to) }
}

// only the trips run on the days picked in the day filter
function tripsOn(trips: RawTrip[] | undefined, days: Set<string>): RawTrip[] {
  return trips ? trips.filter(t => days.has(t.day)) : []
}

// the CSV days matching the chosen day types; day types without a weekday pattern
// (Férias, Especial) add nothing, and when nothing matches the current days stay
function daysFor(data: CsvData, codes: string[], dayTypes: DayType[], current: Set<string>): Set<string> {
  const matched = daysForDayTypes(data.days, codes, dayTypes)
  return matched.length > 0 ? new Set(matched) : current
}

export default function CycleMapPage() {
  const router       = useRouter()
  const { toast }    = useToast()
  const fileInputRef = useRef<HTMLInputElement>(null)

  const [csvData,        setCsvData]        = useState<CsvData | null>(null)
  // CSV line code → system line (see matchLines)
  const [linesMap,       setLinesMap]       = useState<Map<string, LineRecord>>(new Map())
  const [allLines,       setAllLines]       = useState<LineRecord[]>([])
  // CSV lines with no system line, waiting for the user to pick one (or skip them)
  const [unmatched,      setUnmatched]      = useState<Map<string, LineRecord | null> | null>(null)
  const [savedLines,     setSavedLines]     = useState<Set<string>>(new Set())
  const [lineIndex,      setLineIndex]      = useState(0)
  const [includeEdited,  setIncludeEdited]  = useState(true)
  const [methodology,    setMethodology]    = useState<Methodology>('longer')
  const [saving,         setSaving]         = useState(false)
  const [savingAll,      setSavingAll]      = useState(false)
  const [saveAllResult,  setSaveAllResult]  = useState<SaveAllResult | null>(null)
  const [dirStates,      setDirStates]      = useState<Map<Direction, DirState>>(new Map())
  const [dayTypes,       setDayTypes]       = useState<DayType[]>([])
  const [dayTypeCodes,   setDayTypeCodes]   = useState<string[]>([])
  const [selectedDays,   setSelectedDays]   = useState<Set<string>>(new Set())
  const [showSaved,      setShowSaved]      = useState(true)
  // where the trips come from (start panel)
  const [source,         setSource]         = useState<Source>('cittati')
  const [companies,      setCompanies]      = useState<string[] | null>(null)
  const [company,        setCompany]        = useState('')
  const [period,         setPeriod]         = useState(defaultPeriod)
  const [fetching,       setFetching]       = useState(false)

  const poolLines  = csvData ? csvData.lines.filter(code => !savedLines.has(code)) : []

  useEffect(() => {
    apiFetch('/transit/day-type?pageSize=100').then(r => r.json()).then(({ data }: { data: DayType[] }) => {
      setDayTypes(data ?? [])
      if (data?.length && dayTypeCodes.length === 0) setDayTypeCodes([data[0].code])
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (source !== 'cittati' || companies) return
    apiFetch('/transit/transit-line/cittati/companies').then(async r => {
      if (!r.ok) {
        const err = await r.json().catch(() => ({}))
        toast.error(err?.message?.message ?? 'Cittati BI indisponível')
        setCompanies([])
        return
      }
      const list = await r.json() as string[]
      setCompanies(list)
      setCompany(c => c || (list.find(n => /R[AÁ]PIDO/i.test(n)) ?? list[0] ?? ''))
    }).catch(() => setCompanies([]))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, companies])

  // ──────────────── Topbar ──────────────────────────

  useTopbarActions([
    ...(csvData ? [{
      label:    saving ? 'Salvando…' : 'Salvar',
      icon:     Icons.Save,
      onClick:  handleSave,
      primary:  true,
      disabled: saving || savingAll || dayTypeCodes.length === 0 || selectedDays.size === 0,
      keybind:  'ALT+G',
    }, {
      label:    savingAll ? 'Salvando…' : 'Salvar todos',
      icon:     Icons.Layers,
      onClick:  handleSaveAll,
      disabled: saving || savingAll || dayTypeCodes.length === 0 || selectedDays.size === 0,
      overflow: true,
    }, {
      label:   'Remover',
      icon:    Icons.Trash2,
      onClick: handleRemove,
      disabled: saving || savingAll,
      keybind: 'ALT+;',
    }, {
      label:    'Nova consulta',
      icon:     Icons.RotateCcw,
      onClick:  () => { setCsvData(null); setDirStates(new Map()) },
      disabled: saving || savingAll,
      overflow: true,
    }] : []),
    ...(csvData && poolLines.length > 1 ? [{
      label:   'Próxima',
      icon:    Icons.ArrowRight,
      onClick: advanceLine,
      variant: 'ghost' as const,
    }] : []),
  ], [csvData, saving, savingAll, lineIndex, poolLines.length, dayTypeCodes, selectedDays])

  useShortcut('alt+g', handleSave,    { desc: 'Salvar e avançar linha', icon: Icons.Save })
  useShortcut('alt+j', advanceLine,   { desc: 'Próxima linha',           icon: Icons.ArrowRight })
  useShortcut('alt+;', handleRemove,  { desc: 'Remover do pool',         icon: Icons.Trash2 })
  useShortcut('alt+v', () => router.push('/transit/transit-line'), { desc: 'Voltar', icon: Icons.ArrowLeft, order: 2 })
  useShortcut('alt+x', clearCuts,     { desc: 'Limpar janelas da linha', icon: Icons.Scissors })
  // reloads the line in focus as freshly opened: suggested cuts, every dot back, saved interval
  useShortcut('alt+l', () => {
    if (!csvData || !poolLines[lineIndex]) return
    loadLineData(csvData, poolLines[lineIndex], includeEdited, linesMap, dayTypeCodes[0] ?? '', selectedDays)
  }, { display: false })

  // ──────────────── CSV load ──────────────────────────

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return

    const reader = new FileReader()
    reader.onload = async (ev) => {
      const data = parseCsv(ev.target?.result as string)
      if (data.lines.length === 0) {
        toast.error('CSV sem viagens realizadas')
        return
      }
      await loadData(data)
    }
    reader.readAsText(file, 'latin1')
    e.target.value = ''
  }

  async function handleFetchCittati() {
    if (fetching || !company) return
    setFetching(true)
    try {
      const qs  = new URLSearchParams({ company, from: period.from, to: period.to })
      const res = await apiFetch(`/transit/transit-line/cittati/trips?${qs}`)
      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        const msg = err?.message?.message
        toast.error(Array.isArray(msg) ? msg.join(', ') : msg ?? 'Erro ao buscar viagens na Cittati')
        return
      }
      const data = cittatiData(await res.json() as CittatiTrip[])
      if (data.lines.length === 0) {
        toast.error('Nenhuma viagem realizada no período')
        return
      }
      await loadData(data)
    } finally {
      setFetching(false)
    }
  }

  // same flow whatever the source: match lines, suggest the day type, open the first line
  async function loadData(data: CsvData) {
      // fetch all lines once to get IDs and existing metrics
      let lines: LineRecord[] = []
      try {
        const res = await apiFetch('/transit/transit-line?pageSize=9999')
        if (res.ok) lines = (await res.json() as { data: LineRecord[] }).data
      } catch { /* fallback: no pre-fill */ }
      const match = matchLines(data.lines, data.rawCodes, lines)
      const map   = match.matched

      // suggest the dayType most of the data's days fall under (dia útil/sábado/domingo
      // only — "Especial"/"Férias" have no weekday pattern to infer from); falls back to
      // whatever's currently selected when no day matches. New data always narrows the
      // selection back down to that single guess — the N-day multi-select is for choosing
      // extra targets to apply the *current* data's windows to, not something to inherit.
      const suggested = suggestDayTypeCode(data.days, dayTypes) ?? dayTypeCodes[0] ?? ''
      const days      = daysFor(data, suggested ? [suggested] : [], dayTypes, new Set(data.days))

      setCsvData(data)
      setLinesMap(map)
      setAllLines(lines)
      setUnmatched(lines.length > 0 && match.unmatched.size > 0 ? match.unmatched : null)
      setSavedLines(new Set())
      setLineIndex(0)
      setDayTypeCodes(suggested ? [suggested] : [])
      setSelectedDays(days)
      loadLineData(data, data.lines[0], includeEdited, map, suggested, days)
  }

  function loadLineData(
    data:            CsvData,
    lineCode:        string,
    withEdited:      boolean,
    map:             Map<string, LineRecord>,
    forDayTypeCode:  string,
    days:            Set<string>,
  ) {
    const dirMap   = data.byLine.get(lineCode)
    if (!dirMap) return

    const existing = map.get(lineCode)
    const next     = new Map<Direction, DirState>()

    for (const dir of DIRECTIONS) {
      const trips = tripsOn(dirMap.get(dir), days)
      if (trips.length === 0) continue

      const hc              = buildHourClusters(trips, withEdited)
      const cuts            = suggestCuts(trips)
      const existingWindows = existing?.metrics?.windows?.[forDayTypeCode]?.[dir]
      const intervalMinutes = existingWindows?.[0]?.intervalMinutes ?? DEFAULT_INTERVAL[dir]
      // 30min sub-cuts aren't restored from a previous save — the window
      // shape alone can't reliably tell a real sub-cut apart from an
      // ordinary single-hour window, so reprocessing always starts fresh
      const subCuts: number[] = []

      next.set(dir, { hourClusters: hc, cuts, subCuts, intervalMinutes, overrides: {} })
    }
    setDirStates(next)
  }

  // ──────────────── dayType change ──────────────────────────

  // the first selected day type is the "reference" whose previously saved windows
  // prefill the editing canvas — the rest are just extra save targets
  // it also re-picks the analysed days, dropping any manual tweak made to them
  function handleDayTypesChange(codes: string[]) {
    setDayTypeCodes(codes)
    if (!csvData) return
    const days = daysFor(csvData, codes, dayTypes, selectedDays)
    setSelectedDays(days)
    loadLineData(csvData, poolLines[lineIndex], includeEdited, linesMap, codes[0] ?? '', days)
  }

  // ──────────────── day filter change ──────────────────────────

  function handleDaysChange(days: Set<string>) {
    setSelectedDays(days)
    if (!csvData) return
    loadLineData(csvData, poolLines[lineIndex], includeEdited, linesMap, dayTypeCodes[0] ?? '', days)
  }

  // ──────────────── unmatched lines ──────────────────────────

  // a picked line is used for that CSV line from now on; a skipped one leaves the pool
  function handleLineMatchApply(choices: Map<string, LineRecord | null>) {
    setUnmatched(null)
    if (!csvData) return
    const map     = new Map(linesMap)
    const skipped = [...choices].filter(([, rec]) => !rec).map(([code]) => code)
    for (const [code, rec] of choices) if (rec) map.set(code, rec)
    const saved = new Set([...savedLines, ...skipped])
    const pool  = csvData.lines.filter(c => !saved.has(c))

    setLinesMap(map)
    setSavedLines(saved)
    if (pool.length === 0) {
      router.push('/transit/transit-line')
      return
    }
    setLineIndex(0)
    loadLineData(csvData, pool[0], includeEdited, map, dayTypeCodes[0] ?? '', selectedDays)
  }

  // ──────────────── includeEdited toggle ──────────────────────────

  function toggleIncludeEdited() {
    if (!csvData) return
    const next     = !includeEdited
    const lineCode = poolLines[lineIndex]
    const dirMap   = csvData.byLine.get(lineCode)
    setIncludeEdited(next)
    if (!dirMap) return

    setDirStates(prev => {
      const updated = new Map(prev)
      for (const dir of DIRECTIONS) {
        const trips    = tripsOn(dirMap.get(dir), selectedDays)
        const existing = prev.get(dir)
        if (trips.length === 0 || !existing) continue
        updated.set(dir, { ...existing, hourClusters: buildHourClusters(trips, next) })
      }
      return updated
    })
  }

  // ──────────────── line navigation ──────────────────────────

  function advanceLine() {
    if (!csvData) return
    const next = lineIndex + 1
    if (next >= poolLines.length) {
      toast.success('Todas as linhas foram processadas')
      router.push('/transit/transit-line')
      return
    }
    setLineIndex(next)
    loadLineData(csvData, poolLines[next], includeEdited, linesMap, dayTypeCodes[0] ?? '', selectedDays)
  }

  // ──────────────── remove from pool ──────────────────────────

  function handleRemove() {
    if (!csvData) return
    const lineCode = poolLines[lineIndex]
    const newPool  = poolLines.filter(c => c !== lineCode)
    setSavedLines(prev => new Set([...prev, lineCode]))
    if (newPool.length === 0) {
      router.push('/transit/transit-line')
      return
    }
    const nextIdx = Math.min(lineIndex, newPool.length - 1)
    setLineIndex(nextIdx)
    loadLineData(csvData, newPool[nextIdx], includeEdited, linesMap, dayTypeCodes[0] ?? '', selectedDays)
  }

  // ──────────────── save ──────────────────────────

  async function handleSave() {
    if (!csvData || saving) return
    const lineCode = poolLines[lineIndex]
    const lineRec  = linesMap.get(lineCode)

    if (!lineRec) {
      toast.error(`Linha ${lineCode} não encontrada no sistema`)
      return
    }

    setSaving(true)
    try {
      const windows: Record<string, Window[]> = {}
      for (const [dir, state] of dirStates) {
        const w = computeWindows(state.hourClusters, state.cuts, state.subCuts, state.intervalMinutes, methodology, state.overrides)
        if (w.length > 0) windows[dir] = w
      }
      if (Object.keys(windows).length === 0) {
        toast.error(`Linha ${lineCode} sem viagens nos dias selecionados`)
        return
      }

      for (const code of dayTypeCodes) {
        const res = await apiFetch('/transit/transit-line/windows/apply', {
          method: 'POST',
          body:   JSON.stringify({ dayTypeCode: code, updates: [{ lineId: lineRec.id, windows }] }),
        })

        if (!res.ok) {
          const err = await res.json().catch(() => ({}))
          toast.error(err?.message?.message ?? `Erro ao salvar (${code})`)
          return
        }
      }

      toast.success(`Linha ${lineCode} salva`)

      const newPool = poolLines.filter(c => c !== lineCode)
      setSavedLines(prev => new Set([...prev, lineCode]))

      if (newPool.length === 0) {
        toast.success('Todas as linhas foram processadas')
        router.push('/transit/transit-line')
        return
      }

      const nextIdx = Math.min(lineIndex, newPool.length - 1)
      setLineIndex(nextIdx)
      loadLineData(csvData, newPool[nextIdx], includeEdited, linesMap, dayTypeCodes[0] ?? '', selectedDays)
    } finally {
      setSaving(false)
    }
  }

  // ──────────────── save all ──────────────────────────

  async function handleSaveAll() {
    if (!csvData || saving || savingAll) return
    setSavingAll(true)

    const saved:  string[]                            = []
    const errors: Array<{ code: string; message: string }> = []

    for (let i = 0; i < poolLines.length; i++) {
      const lineCode = poolLines[i]
      const lineRec  = linesMap.get(lineCode)

      if (!lineRec) {
        errors.push({ code: lineCode, message: 'Não encontrada no sistema' })
        continue
      }

      try {
        const windows: Record<string, Window[]> = {}

        if (i === lineIndex) {
          for (const [dir, state] of dirStates) {
            const w = computeWindows(state.hourClusters, state.cuts, state.subCuts, state.intervalMinutes, methodology, state.overrides)
            if (w.length > 0) windows[dir] = w
          }
        } else {
          const dirMap = csvData.byLine.get(lineCode)
          if (dirMap) {
            for (const dir of DIRECTIONS) {
              const trips = tripsOn(dirMap.get(dir), selectedDays)
              if (trips.length === 0) continue
              const hc              = buildHourClusters(trips, includeEdited)
              const cuts            = suggestCuts(trips)
              const existingWindows = lineRec.metrics?.windows?.[dayTypeCodes[0]]?.[dir]
              const intervalMinutes = existingWindows?.[0]?.intervalMinutes ?? DEFAULT_INTERVAL[dir]
              const subCuts: number[] = []   // see loadLineData — not restored from a previous save
              const w = computeWindows(hc, cuts, subCuts, intervalMinutes, methodology)
              if (w.length > 0) windows[dir] = w
            }
          }
        }

        if (Object.keys(windows).length === 0) {
          errors.push({ code: lineCode, message: 'Sem viagens nos dias selecionados' })
          continue
        }

        const lineErrors: string[] = []
        for (const code of dayTypeCodes) {
          const res = await apiFetch('/transit/transit-line/windows/apply', {
            method: 'POST',
            body:   JSON.stringify({ dayTypeCode: code, updates: [{ lineId: lineRec.id, windows }] }),
          })

          if (!res.ok) {
            const err = await res.json().catch(() => ({}))
            lineErrors.push(`${code}: ${err?.message?.message ?? 'Erro ao salvar'}`)
          }
        }

        if (lineErrors.length > 0) {
          errors.push({ code: lineCode, message: lineErrors.join('; ') })
        } else {
          saved.push(lineCode)
        }
      } catch (e: unknown) {
        errors.push({ code: lineCode, message: (e as Error)?.message ?? 'Erro desconhecido' })
      }
    }

    setSavingAll(false)
    setSavedLines(prev => {
      const next = new Set(prev)
      saved.forEach(code => next.add(code))
      return next
    })
    setLineIndex(0)
    setSaveAllResult({ saved, errors })
  }

  // nothing left to review once every line is saved: back to the lines; lines that failed
  // stay in the pool, so the page stays open for them
  function closeSaveAll() {
    setSaveAllResult(null)
    if (poolLines.length === 0) router.push('/transit/transit-line')
  }

  // ──────────────── clear cuts ──────────────────────────

  // one window per direction (cuts and 30min sub-cuts gone); dots and interval untouched
  function clearCuts() {
    setDirStates(prev => {
      const next = new Map(prev)
      for (const [dir, s] of prev) next.set(dir, { ...s, cuts: [], subCuts: [], overrides: {} })
      return next
    })
  }

  // ──────────────── canvas callbacks ──────────────────────────

  const handleCutsChange = useCallback((dir: Direction, cuts: number[]) => {
    setDirStates(prev => {
      const next = new Map(prev)
      const s    = next.get(dir)
      if (s) next.set(dir, { ...s, cuts, overrides: keepLiveOverrides(s.overrides, s.hourClusters, cuts, s.subCuts) })
      return next
    })
  }, [])

  const handleSubCutsChange = useCallback((dir: Direction, subCuts: number[]) => {
    setDirStates(prev => {
      const next = new Map(prev)
      const s    = next.get(dir)
      if (s) next.set(dir, { ...s, subCuts, overrides: keepLiveOverrides(s.overrides, s.hourClusters, s.cuts, subCuts) })
      return next
    })
  }, [])

  const handleOverride = useCallback((dir: Direction, key: string, minutes: number | null) => {
    setDirStates(prev => {
      const next = new Map(prev)
      const s    = next.get(dir)
      if (!s) return prev
      const overrides = { ...s.overrides }
      if (minutes == null) delete overrides[key]; else overrides[key] = minutes
      next.set(dir, { ...s, overrides })
      return next
    })
  }, [])

  const handleHourClustersChange = useCallback((dir: Direction, hc: Map<number, DotCluster[]>) => {
    setDirStates(prev => {
      const next = new Map(prev)
      const s    = next.get(dir)
      if (s) next.set(dir, { ...s, hourClusters: hc })
      return next
    })
  }, [])

  const handleIntervalChange = useCallback((dir: Direction, val: number) => {
    setDirStates(prev => {
      const next = new Map(prev)
      const s    = next.get(dir)
      if (s) next.set(dir, { ...s, intervalMinutes: val })
      return next
    })
  }, [])

  // ──────────────── render ──────────────────────────

  const currentLine = poolLines[lineIndex] ?? null
  const totalLines  = poolLines.length
  // the line's saved windows to compare against: the reference day type's, or dia útil's
  // when it has none — the one plans fall back to as well
  const savedWindows = currentLine ? linesMap.get(currentLine)?.metrics?.windows : undefined
  const savedFor     = (dir: Direction): Window[] | null =>
    showSaved ? (savedWindows?.[dayTypeCodes[0]]?.[dir] ?? savedWindows?.['U']?.[dir] ?? null) : null

  return (
    <div className="flex flex-col h-full overflow-hidden">
      <div className="px-6 pt-4 pb-2 shrink-0">
        <Breadcrumb segments={[
          { label: 'Transit',          href: '/transit' },
          { label: 'Linhas',           href: '/transit/transit-line' },
          { label: 'Atualizar Ciclos' },
        ]} />
      </div>

      <div className="flex-1 overflow-y-auto px-6 pb-6 space-y-6">

        {/* source panel */}
        {!csvData && (
          <div className="max-w-xl mx-auto mt-12 border border-border rounded-lg p-6 space-y-5">
            <div className="flex items-center gap-3">
              <span className="text-sm text-muted-foreground w-20">Fonte</span>
              <Select value={source} onChange={e => setSource(e.target.value as Source)} size="sm" className="w-56">
                <option value="cittati">Cittati BI (GPS)</option>
                <option value="file">Arquivo CSV (Sonda)</option>
              </Select>
            </div>

            {source === 'cittati' ? (
              <>
                <div className="flex items-center gap-3">
                  <span className="text-sm text-muted-foreground w-20">Empresa</span>
                  <Select
                    value={company}
                    onChange={e => setCompany(e.target.value)}
                    size="sm"
                    className="w-56"
                    disabled={!companies?.length}
                  >
                    {!companies && <option value="">Carregando…</option>}
                    {companies?.length === 0 && <option value="">Indisponível</option>}
                    {companies?.map(c => <option key={c} value={c}>{c}</option>)}
                  </Select>
                </div>
                <div className="flex items-center gap-3">
                  <span className="text-sm text-muted-foreground w-20">Período</span>
                  <Input size="sm" type="date" value={period.from} onChange={e => setPeriod(p => ({ ...p, from: e.target.value }))} className="w-40" />
                  <span className="text-sm text-muted-foreground">a</span>
                  <Input size="sm" type="date" value={period.to} onChange={e => setPeriod(p => ({ ...p, to: e.target.value }))} className="w-40" />
                </div>
                <p className="text-xs text-muted-foreground">
                  Até 31 dias. O BI é atualizado de madrugada e traz até o dia anterior.
                  Viagens fora do itinerário mais comum da linha no dia, ou com motivo informado, ficam de fora.
                </p>
                <div className="flex justify-end">
                  <Button onClick={handleFetchCittati} disabled={fetching || !company || !period.from || !period.to}>
                    {fetching ? 'Buscando…' : 'Buscar viagens'}
                  </Button>
                </div>
              </>
            ) : (
              <div className="flex flex-col items-center gap-4 py-8 border-2 border-dashed border-border rounded-lg">
                <Icons.Upload className="w-10 h-10 text-muted-foreground" />
                <p className="text-muted-foreground text-sm">Selecione o arquivo CSV do GPS</p>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="px-4 py-2 bg-accent text-accent-foreground rounded text-sm font-medium hover:opacity-90 transition-opacity"
                >
                  Escolher arquivo
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".csv,.txt"
                  className="hidden"
                  onChange={handleFileChange}
                />
              </div>
            )}
          </div>
        )}

        {/* editing UI */}
        {csvData && currentLine && (
          <>
            {/* controls */}
            <div className="flex flex-wrap items-center gap-4">
              <div className="flex items-center gap-2">
                <span className="text-sm text-muted-foreground">Linha</span>
                <Select
                  value={lineIndex}
                  onChange={e => {
                    const idx = Number(e.target.value)
                    setLineIndex(idx)
                    loadLineData(csvData, poolLines[idx], includeEdited, linesMap, dayTypeCodes[0] ?? '', selectedDays)
                  }}
                  size="sm"
                  className="w-36"
                >
                  {poolLines.map((code, i) => {
                    const rec = linesMap.get(code)
                    return (
                      <option key={code} value={i}>
                        {code}{rec && rec.code !== code ? ` → ${rec.code}` : !rec ? ' (sem linha)' : ''}
                      </option>
                    )
                  })}
                </Select>
                <span className="text-xs text-muted-foreground">
                  {lineIndex + 1} de {totalLines}
                  {savedLines.size > 0 && ` · ${savedLines.size} salva${savedLines.size !== 1 ? 's' : ''}`}
                </span>
              </div>

              <div className="flex items-center gap-2">
                <span className="text-sm text-muted-foreground">Dia tipo</span>
                <MultiSelect
                  value={dayTypeCodes}
                  onChange={handleDayTypesChange}
                  options={dayTypes.map(dt => ({ id: dt.code, label: `${dt.name} (${dt.code})` }))}
                  placeholder="Selecionar…"
                  size="sm"
                  containerClassName="w-48"
                />
                <DayFilter
                  days={csvData.days}
                  selected={selectedDays}
                  dayTypes={dayTypes}
                  onChange={handleDaysChange}
                />
              </div>

              <div className="flex items-center gap-2">
                <span className="text-sm text-muted-foreground">Metodo</span>
                <Select
                  value={methodology}
                  onChange={e => setMethodology(e.target.value as Methodology)}
                  size="sm"
                  className="w-40"
                >
                  <option value="linear">Media</option>
                  <option value="longer">Media alta</option>
                  <option value="shorter">Media baixa</option>
                </Select>
              </div>

              <label className="flex items-center gap-2 text-sm cursor-pointer select-none">
                <Switch checked={includeEdited} onToggle={toggleIncludeEdited} />
                Considerar editadas
              </label>

              <label className="flex items-center gap-2 text-sm cursor-pointer select-none">
                <Switch checked={showSaved} onToggle={() => setShowSaved(v => !v)} />
                Mostrar atual
              </label>

              <div className="flex items-center gap-3 text-xs text-muted-foreground ml-auto">
                <span className="flex items-center gap-1.5">
                  <span className="w-3 h-3 rounded-full bg-blue-500 inline-block" /> Ativo
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="w-3 h-3 rounded-full bg-red-500 inline-block" /> Outlier
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="w-3 h-3 rounded-full bg-gray-400 inline-block" /> Desativado
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="w-3 h-3 rounded-full border-2 border-orange-500 inline-block" /> Editada
                </span>
                {showSaved && (
                  <span className="flex items-center gap-1.5">
                    <span className="w-4 border-t-2 border-dotted border-slate-500 inline-block" /> Cadastro atual
                  </span>
                )}
              </div>
            </div>

            {!!csvData.discarded?.length && (
              <p className="text-xs text-muted-foreground -mt-3">
                Fora da análise: {csvData.discarded.map(d => `${d.count} ${d.count === 1 ? 'viagem' : 'viagens'} ${d.label}`).join(' · ')}
              </p>
            )}

            {dirStates.size === 0 && (
              <p className="text-sm text-muted-foreground py-12 text-center">Linha sem viagens nos dias selecionados</p>
            )}

            {/* direction panels */}
            {DIRECTIONS.map(dir => {
              const state = dirStates.get(dir)
              if (!state) return null
              return (
                <div key={dir} className="space-y-2">
                  <CycleMapCanvas
                    direction={dir}
                    hourClusters={state.hourClusters}
                    cuts={state.cuts}
                    subCuts={state.subCuts}
                    methodology={methodology}
                    saved={savedFor(dir)}
                    overrides={state.overrides}
                    onOverride={(key, m) => handleOverride(dir, key, m)}
                    onCutsChange={cuts => handleCutsChange(dir, cuts)}
                    onSubCutsChange={subCuts => handleSubCutsChange(dir, subCuts)}
                    onHourClustersChange={hc => handleHourClustersChange(dir, hc)}
                  />
                  <div className="flex items-center gap-2 pl-1">
                    <span className="text-xs text-muted-foreground">Intervalo entre viagens</span>
                    <input
                      type="number"
                      min={1}
                      max={120}
                      value={state.intervalMinutes}
                      onChange={e => handleIntervalChange(dir, Math.max(1, Number(e.target.value)))}
                      className="w-16 px-2 py-1 text-sm border border-input rounded-sm bg-input-bg focus:outline-none focus:ring-1 focus:ring-ring"
                    />
                    <span className="text-xs text-muted-foreground">min (aplicado em todas as janelas)</span>
                  </div>
                </div>
              )
            })}
          </>
        )}
      </div>

      {unmatched && csvData && (
        <LineMatchModal
          unmatched={unmatched}
          rawCodes={csvData.rawCodes}
          systemLines={allLines}
          onApply={handleLineMatchApply}
          onClose={() => setUnmatched(null)}
        />
      )}

      {/* save-all result modal */}
      {saveAllResult && typeof window !== 'undefined' && createPortal(
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          onPointerDown={(e) => { if (e.target === e.currentTarget) closeSaveAll() }}
        >
          <div className="absolute inset-0 bg-black/50" />
          <div className="relative bg-background border border-border rounded-lg shadow-xl w-full max-w-md flex flex-col max-h-[90vh]">
            <div className="flex items-center justify-between px-5 py-4 border-b border-border shrink-0">
              <h2 className="font-semibold text-base">Resultado — Salvar todos</h2>
              <button
                type="button"
                onClick={closeSaveAll}
                className="text-muted-foreground hover:text-foreground transition-colors"
              >
                <Icons.X className="w-4 h-4" />
              </button>
            </div>

            <div className="px-5 py-4 space-y-4 overflow-y-auto">
              <div className="grid grid-cols-2 gap-2 text-center">
                <div className="rounded-sm p-3 bg-muted">
                  <div className="text-2xl font-bold">{saveAllResult.saved.length}</div>
                  <div className="text-xs text-muted-foreground">Salvas</div>
                </div>
                <div className={cn('rounded-sm p-3', saveAllResult.errors.length > 0 ? 'bg-destructive/10' : 'bg-muted')}>
                  <div className={cn('text-2xl font-bold', saveAllResult.errors.length > 0 && 'text-destructive')}>
                    {saveAllResult.errors.length}
                  </div>
                  <div className="text-xs text-muted-foreground">Erros</div>
                </div>
              </div>

              {saveAllResult.errors.length > 0 && (
                <div className="space-y-2">
                  <p className="text-xs font-medium text-destructive">
                    {saveAllResult.errors.length} erro{saveAllResult.errors.length !== 1 ? 's' : ''}
                  </p>
                  <div className="max-h-48 overflow-y-auto rounded-sm border border-border text-xs">
                    <table className="w-full">
                      <thead className="sticky top-0 bg-muted">
                        <tr>
                          <th className="text-left px-2 py-1 font-medium text-muted-foreground w-24">Linha</th>
                          <th className="text-left px-2 py-1 font-medium text-muted-foreground">Mensagem</th>
                        </tr>
                      </thead>
                      <tbody>
                        {saveAllResult.errors.map((err, i) => (
                          <tr key={i} className="border-t border-border">
                            <td className="px-2 py-1 font-mono">{err.code}</td>
                            <td className="px-2 py-1 text-destructive">{err.message}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {saveAllResult.saved.length > 0 && (
                <p className="text-xs text-muted-foreground">
                  Linhas salvas: {saveAllResult.saved.join(', ')}
                </p>
              )}
            </div>

            <div className="flex items-center justify-end px-5 py-3 border-t border-border shrink-0">
              <Button onClick={closeSaveAll}>Fechar</Button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  )
}
