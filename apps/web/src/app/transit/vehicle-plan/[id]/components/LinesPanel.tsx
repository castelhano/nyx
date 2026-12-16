'use client'

import { useState, useRef, useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import { apiFetch } from '@/lib/auth'
import { extractError } from '@/lib/utils'
import { useToast } from '@/lib/toast-context'
import { useConfirm } from '@/lib/confirm-context'
import { Icons }    from '@/lib/icons'

interface PlanLine {
  lineId:         string
  line:           { id: string; code: string; name: string }
  inPlan?:         boolean
  lineScheduleId?: string | null
  isDrifted?:      boolean
  hasAttributeDrift?: boolean
  // pins an OSO of the base day type — see VehiclePlanGanttData
  isBorrowed?:     boolean
}

interface LineGroup {
  id:      string
  name:    string
  lineIds: string[]
}

interface Props {
  planId:            string
  planLines:         PlanLine[]
  // special plans only (Férias, Especial): tells the lines on an OSO of the plan's own day type
  // from the ones on the base's
  specialDayType?:   { code: string; name: string; color: string | null } | null
  baseDayTypeName?:  string
  selectedLineIds:   Set<string>
  onSelectionChange: (ids: Set<string>) => void
  onClose:           () => void
  onLineCleared?:    () => void
  canClear?:         boolean
  onOpenComparison?: (lineId: string) => void
  onInspectDrift?:   (lineId: string) => void
}

// the group select's entries that aren't a LineGroup
const SPECIAL_LINES = 'schedule:special'
const BASE_LINES    = 'schedule:base'

export function LinesPanel({ planId, planLines, specialDayType, baseDayTypeName, selectedLineIds, onSelectionChange, onClose, onLineCleared, canClear, onOpenComparison, onInspectDrift }: Props) {
  const [search,   setSearch]   = useState('')
  const [groupId,  setGroupId]  = useState('')
  const [bulkOpen, setBulkOpen] = useState(false)
  const [clearingId, setClearingId] = useState<string | null>(null)
  const bulkRef        = useRef<HTMLDivElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const { toast }  = useToast()
  const confirm    = useConfirm()

  // Panel only mounts while open, so this fires exactly on open — covers both
  // the topbar toggle and the F6 shortcut without page.tsx needing a ref into
  // this component.
  useEffect(() => {
    searchInputRef.current?.focus()
  }, [])

  async function handleClearLine(lineId: string, lineCode: string) {
    const ok = await confirm({
      title:        'Limpar linha do plano',
      description:  `As viagens e blocos de "${lineCode}" materializados neste plano serão removidos. A linha continua disponível no escopo para carregar de novo depois.`,
      confirmLabel: 'Limpar',
      variant:      'destructive',
    })
    if (!ok) return
    setClearingId(lineId)
    try {
      const res = await apiFetch(`/transit/vehicle-plan/${planId}/lines/${lineId}`, { method: 'DELETE' })
      if (!res.ok) {
        const json = await res.json().catch(() => ({}))
        throw new Error(extractError(json, 'Erro ao limpar linha'))
      }
      toast.success('Linha removida do plano')
      onLineCleared?.()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Erro ao limpar linha')
    } finally {
      setClearingId(null)
    }
  }

  useEffect(() => {
    if (!bulkOpen) return
    function onOutside(e: MouseEvent) {
      if (bulkRef.current && !bulkRef.current.contains(e.target as Node)) setBulkOpen(false)
    }
    document.addEventListener('mousedown', onOutside)
    return () => document.removeEventListener('mousedown', onOutside)
  }, [bulkOpen])

  const { data: groups = [] } = useQuery<LineGroup[]>({
    queryKey: ['transit', 'line-group', 'list'],
    queryFn:  async () => {
      const res = await apiFetch('/transit/line-group?pageSize=999')
      if (!res.ok) return []
      const json = await res.json()
      return json.data ?? []
    },
    staleTime: 60_000,
  })

  // ';' splits the search into several terms ("206;a15") — a line is visible
  // when it matches any of them, so Enter can select multiple lines at once.
  const terms        = search.toLowerCase().split(';').map(t => t.trim()).filter(Boolean)
  const visibleLines = terms.length
    ? planLines.filter(l => {
        const code = l.line.code.toLowerCase()
        const name = l.line.name.toLowerCase()
        return terms.some(t => code.includes(t) || name.includes(t))
      })
    : planLines

  const allChecked  = planLines.length > 0 && planLines.every(l => selectedLineIds.has(l.lineId))
  const someChecked = !allChecked && planLines.some(l => selectedLineIds.has(l.lineId))

  // Enter selects every line currently visible (the filtered set, or all of
  // them when there's no filter) instead of making the user reach for each
  // checkbox — the common case for F6 is "find these lines and go".
  function handleSearchKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key !== 'Enter' || visibleLines.length === 0) return
    const next = new Set(selectedLineIds)
    for (const l of visibleLines) next.add(l.lineId)
    onSelectionChange(next)
    onClose()
  }

  function toggleLine(lineId: string) {
    const next = new Set(selectedLineIds)
    if (next.has(lineId)) next.delete(lineId)
    else next.add(lineId)
    onSelectionChange(next)
  }

  function markAll() {
    onSelectionChange(new Set(planLines.map(l => l.lineId)))
    setBulkOpen(false)
  }

  function unmarkAll() {
    onSelectionChange(new Set())
    setBulkOpen(false)
    setGroupId('')
  }

  const specialLineIds = specialDayType ? planLines.filter(l => l.lineScheduleId && !l.isBorrowed).map(l => l.lineId) : []
  const baseLineIds    = specialDayType ? planLines.filter(l => l.lineScheduleId && l.isBorrowed).map(l => l.lineId)  : []

  function applyGroup(gid: string) {
    setGroupId(gid)
    if (!gid) return
    if (gid === SPECIAL_LINES) { onSelectionChange(new Set(specialLineIds)); return }
    if (gid === BASE_LINES)    { onSelectionChange(new Set(baseLineIds));    return }
    const group = groups.find(g => g.id === gid)
    if (!group) return
    const groupSet = new Set(group.lineIds)
    const next = new Set(planLines.filter(l => groupSet.has(l.lineId)).map(l => l.lineId))
    onSelectionChange(next)
  }

  const checkboxIcon = allChecked
    ? <Icons.CheckSquare className="w-3.5 h-3.5 text-primary" />
    : someChecked
      ? <Icons.MinusSquare className="w-3.5 h-3.5 text-primary" />
      : <Icons.Square      className="w-3.5 h-3.5 text-muted-foreground" />

  return (
    <div className="w-64 shrink-0 border-l border-border flex flex-col bg-background">
      {/* header */}
      <div className="flex items-center justify-between px-3 py-2.5 border-b border-border">
        <span className="text-sm font-medium">Linhas</span>
        <button
          onClick={onClose}
          className="p-1 rounded hover:bg-accent text-muted-foreground hover:text-accent-foreground"
        >
          <Icons.X className="w-4 h-4" />
        </button>
      </div>

      {/* search */}
      <div className="px-2 pt-2 pb-0 border-b border-border">
        <input
          ref={searchInputRef}
          type="text"
          value={search}
          onChange={e => setSearch(e.target.value)}
          onKeyDown={handleSearchKeyDown}
          placeholder="Buscar linha… (ex: 206;a15)"
          className="w-full text-xs rounded-sm border border-input bg-input-bg px-2 py-1 focus:outline-none focus:ring-1 focus:ring-ring mb-2"
        />

        {/* bulk select + group row */}
        <div className="flex items-center gap-1.5 pb-2">
          {/* checkbox with dropdown */}
          <div className="relative" ref={bulkRef}>
            <div className="flex items-center rounded border border-input bg-input-bg">
              <button
                type="button"
                onClick={() => allChecked ? unmarkAll() : markAll()}
                className="p-1 hover:bg-muted transition-colors rounded-l"
                title={allChecked ? 'Desmarcar todos' : 'Marcar todos'}
              >
                {checkboxIcon}
              </button>
              <button
                type="button"
                onClick={() => setBulkOpen(v => !v)}
                className="p-1 hover:bg-muted transition-colors border-l border-input rounded-r"
              >
                <Icons.ChevronDown className="w-3 h-3 text-muted-foreground" />
              </button>
            </div>
            {bulkOpen && (
              <div className="absolute top-full left-0 mt-0.5 w-36 bg-background border border-border rounded shadow-md z-10 text-xs">
                <button
                  type="button"
                  onClick={markAll}
                  className="w-full text-left px-3 py-1.5 hover:bg-accent hover:text-accent-foreground transition-colors"
                >
                  Marcar todos
                </button>
                <button
                  type="button"
                  onClick={unmarkAll}
                  className="w-full text-left px-3 py-1.5 hover:bg-accent hover:text-accent-foreground transition-colors"
                >
                  Desmarcar todos
                </button>
              </div>
            )}
          </div>

          {/* group select */}
          <div className="relative flex-1">
            <select
              value={groupId}
              onChange={e => applyGroup(e.target.value)}
              className="w-full appearance-none text-xs rounded-sm border border-input bg-input-bg px-2 py-1 pe-5 focus:outline-none focus:ring-1 focus:ring-ring"
            >
              <option value="">Grupo de linhas</option>
              {groups.map(g => (
                <option key={g.id} value={g.id}>{g.name}</option>
              ))}
              {specialDayType && (
                <>
                  <hr />
                  <option value={SPECIAL_LINES}>Escala {specialDayType.name} ({specialLineIds.length})</option>
                  <option value={BASE_LINES}>Escala {baseDayTypeName} ({baseLineIds.length})</option>
                </>
              )}
            </select>
            <Icons.ChevronDown className="pointer-events-none absolute right-1.5 top-1/2 -translate-y-1/2 w-3 h-3 text-muted-foreground" />
          </div>
        </div>
      </div>

      {/* line list */}
      <div className="flex-1 overflow-y-auto p-2 space-y-0.5">
        {planLines.length === 0 && (
          <p className="text-xs text-muted-foreground px-2 py-4 text-center">
            Nenhuma linha no escopo
          </p>
        )}
        {visibleLines.length === 0 && planLines.length > 0 && (
          <p className="text-xs text-muted-foreground px-2 py-4 text-center">
            Nenhum resultado
          </p>
        )}
        {visibleLines.map(({ lineId, line, inPlan, lineScheduleId, isDrifted, hasAttributeDrift, isBorrowed }) => {
          const checked = selectedLineIds.has(lineId)
          // apagado: linha nunca tocada neste plano · laranja: no plano mas sem
          // LineSchedule pinada (viagem avulsa) ou com viagens divergentes (isDrifted)
          // · azul: partidas conferem, mas veículo/embarque/marcações divergem da OSO
          // (hasAttributeDrift) · verde: no plano e corretamente associada a uma LineSchedule
          const dotStatus: 'off' | 'orange' | 'blue' | 'green' = !inPlan
            ? 'off'
            : (lineScheduleId == null || isDrifted) ? 'orange' : hasAttributeDrift ? 'blue' : 'green'
          const dotClass = dotStatus === 'green' ? 'bg-emerald-500'
            : dotStatus === 'orange' ? 'bg-amber-500'
            : dotStatus === 'blue'   ? 'bg-sky-500'
            : 'bg-muted-foreground/30'
          const dotTitle = dotStatus === 'green'
            ? 'No plano — associada a um quadro de horários aprovado'
            : dotStatus === 'orange'
              ? 'No plano — sem quadro de horários associado (ou viagens divergentes)'
              : dotStatus === 'blue'
                ? 'No plano — partidas conferem com a OSO, mas veículo, embarque ou marcações divergem'
                : 'Ainda não carregada neste plano'
          return (
            <div
              key={lineId}
              className="relative flex items-center gap-2 rounded hover:bg-muted select-none group"
            >
              {/* takes the place of the row's actions, which only show on hover */}
              {specialDayType && lineScheduleId && !isBorrowed && (
                <span
                  className="pointer-events-none absolute right-2 rounded-sm px-1.5 py-0.5 text-[10px] leading-none font-medium bg-muted text-muted-foreground transition-opacity group-hover:opacity-0"
                  style={specialDayType.color ? { background: `${specialDayType.color}26`, color: specialDayType.color } : undefined}
                >
                  {specialDayType.code}
                </span>
              )}
              <label className="flex items-center gap-2 flex-1 min-w-0 cursor-pointer px-2 py-1.5">
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggleLine(lineId)}
                  className="w-3.5 h-3.5 accent-primary shrink-0"
                />
                {isDrifted && onInspectDrift ? (
                  <button
                    type="button"
                    onClick={e => { e.preventDefault(); onInspectDrift(lineId) }}
                    title={`${dotTitle} — clique para ver divergências`}
                    className={`w-1.5 h-1.5 rounded-full shrink-0 ${dotClass} ring-2 ring-transparent hover:ring-amber-500/40`}
                  />
                ) : (
                  <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${dotClass}`} title={dotTitle} />
                )}
                <span className="text-xs font-mono font-medium">{line.code}</span>
                <span className="text-xs text-muted-foreground truncate flex-1">{line.name}</span>
              </label>
              {inPlan && onOpenComparison && (
                <button
                  type="button"
                  onClick={() => onOpenComparison(lineId)}
                  title="Comparativo de indicadores"
                  className="p-0.5 rounded opacity-0 group-hover:opacity-100 hover:bg-accent text-muted-foreground hover:text-accent-foreground transition-opacity shrink-0"
                >
                  <Icons.BarChart2 className="w-3.5 h-3.5" />
                </button>
              )}
              {canClear && inPlan && (
                <button
                  type="button"
                  onClick={() => handleClearLine(lineId, line.code)}
                  disabled={clearingId === lineId}
                  title="Limpar linha do plano"
                  className="p-0.5 rounded opacity-0 group-hover:opacity-100 hover:bg-destructive/10 text-muted-foreground hover:text-destructive transition-opacity shrink-0 disabled:opacity-50 me-2"
                >
                  <Icons.Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          )
        })}
      </div>

      {/* footer */}
      <div className="px-3 py-2 border-t border-border text-xs text-muted-foreground">
        {selectedLineIds.size} / {planLines.length} selecionada{planLines.length !== 1 ? 's' : ''}
      </div>
    </div>
  )
}
