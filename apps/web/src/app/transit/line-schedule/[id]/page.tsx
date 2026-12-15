'use client'

// Single editor for a Schedule (LineSchedule + LineDeparture) — replaces the
// generic form + breadcrumb-linked departure list. Header edits LineSchedule;
// grid + side panel edit LineDeparture, with a local buffer (dirty-tracking)
// and a single commit to `/departures-batch`.

import { useEffect, useMemo, useRef, useState } from 'react'
import { useRouter, useSearchParams, useParams } from 'next/navigation'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type {
  LineSchedule, LineDeparture, Route, DayType,
  CreateLineDepartureDto, UpdateLineDepartureDto,
  TripMarking, TripMarkingFontStyle, TripMarkingBgColor,
} from '@nyx/schemas'
import { Icons } from '@/lib/icons'
import { Button } from '@/components/ui/button'
import { Input, inputBaseCls } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { TagInput } from '@/components/ui/tag-input'
import { ColorPicker } from '@/components/ui/color-picker'
import { AutoBreadcrumb } from '@/core/AutoBreadcrumb'
import { KeyHint } from '@/core/FieldRenderer'
import { MarkingSuffixInput } from '../../marking-suffix-input'
import { usePageGuard } from '@/core/usePageGuard'
import { useRecordQuery } from '@/core/useRecordQuery'
import { useTopbarActions, type TopbarStatus } from '@/components/layout/topbar-actions-context'
import { useShortcut, useFieldKeybinds } from '@/lib/keywatch'
import { useConfirm } from '@/lib/confirm-context'
import { useToast } from '@/lib/toast-context'
import { apiFetch } from '@/lib/auth'
import { msgs } from '@/lib/messages'
import { cn, extractError } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { vigenceBadge } from '@/lib/plan-vigence'
import { ActivationModal } from '../../activation-modal'
import { useScheduleRequirements } from './use-schedule-requirements'
import { ROUTE_DIRECTION_LABEL, VEHICLE_TYPE_LABELS, serviceRequirementWindowText } from '@nyx/schemas'

const DOMAIN   = 'transit'
const RESOURCE = 'line-schedule'

type VehicleType = NonNullable<LineDeparture['requiredVehicleType']>

type StopPattern = LineDeparture['stopPattern']

interface DraftDeparture {
  id:                   string
  routeId:              string
  departureMinutes:     number
  requiredVehicleType?: VehicleType
  stopPattern:          StopPattern
  notes?:               string
  markings?:            TripMarking[]
}

interface HeaderDraft {
  dayTypeId:   string
  approvalRef: string
  notes:       string
}

interface PendingNew {
  routeId:              string
  requiredVehicleType?: VehicleType
  stopPattern:          StopPattern
  notes?:               string
  markings?:            TripMarking[]
  times:                string[]
  // typed in the times field but not committed as a chip yet (no Enter/separator) —
  // still counts, so alt+g or a tab switch doesn't drop it
  text?:                string
}

const DIRECTION_LABELS: Record<Route['direction'], string>       = { OUTBOUND: 'Ida', INBOUND: 'Volta', CIRCULAR: 'Circular' }
const VEHICLE_LABELS:   Record<VehicleType, string>               = VEHICLE_TYPE_LABELS
const UNSET_VEHICLE_TYPE = '__unset__' // sentinel option value for the bulk-edit "Não especificado" choice
const STATUS_LABELS:    Record<LineSchedule['status'], string>    = { DRAFT: 'Rascunho', APPROVED: 'Aprovada', SUPERSEDED: 'Substituída', ARCHIVED: 'Arquivada' }

// same closed palette as TripDetailsModal.tsx (docs/proposal/plan_trip_markings_v1.md)
const BG_COLOR_OPTIONS: { value: TripMarkingBgColor; hex: string }[] = [
  { value: 'AZUL',     hex: '#BDD7EE' },
  { value: 'VERDE',    hex: '#C6E0B4' },
  { value: 'ROSA',     hex: '#F4B6C2' },
  { value: 'ROXO',     hex: '#D9C2EC' },
  { value: 'CINZA',    hex: '#D9D9D9' },
  { value: 'VERMELHO', hex: '#F2A5A0' },
]
const FONT_STYLE_OPTIONS: { value: TripMarkingFontStyle; label: string }[] = [
  { value: 'BOLD',          label: 'Negrito' },
  { value: 'ITALIC',        label: 'Itálico' },
  { value: 'BOLD_ITALIC',   label: 'Negrito + itálico' },
  { value: 'BOLD_UNDERLINE', label: 'Negrito + sublinhado' },
  { value: 'ITALIC_UNDERLINE', label: 'Itálico + sublinhado' },
  { value: 'UNDERLINE',     label: 'Sublinhado' },
  { value: 'STRIKETHROUGH', label: 'Tachado' },
]
// same options as TripDetailsModal.tsx (vehicle-plan)
const STOP_PATTERN_OPTIONS: { value: StopPattern; label: string }[] = [
  { value: 'LOCAL',   label: 'Paradora' },
  { value: 'LIMITED', label: 'Semiexpressa' },
  { value: 'EXPRESS', label: 'Expressa' },
]

function minutesToHHMM(m: number): string {
  const h  = Math.floor(m / 60)
  const mm = m % 60
  return `${String(h).padStart(2, '0')}:${String(mm).padStart(2, '0')}`
}

function hhmmToMinutes(s: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(s.trim())
  if (!match) return null
  const h = Number(match[1]), mm = Number(match[2])
  if (mm > 59 || h < 0) return null
  return h * 60 + mm
}

function newId(): string {
  return `new-${typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2)}`
}

function parseTime(token: string): number | { error: string } {
  const m = hhmmToMinutes(token)
  return m != null ? m : { error: 'Horário inválido' }
}

// Digits-only shorthand ("422", "0422") -> "HH:MM", last 2 digits are minutes.
// Anything else (already has ":", wrong length, non-digits) passes through
// unchanged and is left for parseTime to accept or flag.
function normalizeTime(raw: string): string {
  if (!/^\d{3,4}$/.test(raw)) return raw
  const mm = raw.slice(-2)
  const hh = raw.slice(0, -2).padStart(2, '0')
  return `${hh}:${mm}`
}

// Mirrors the TagInput's own validity check (parse + allowDuplicates=false) so the
// materialized departures match what the chips show — a duplicate stays excluded
// here exactly like its chip renders invalid, instead of silently slipping through.
function splitValidTimes(times: string[]): { valid: string[]; invalid: string[] } {
  const valid: string[] = [], invalid: string[] = []
  const seen = new Set<string>()
  for (const t of times) {
    const key = t.trim().toLowerCase()
    const duplicate = seen.has(key)
    seen.add(key)
    ;(!duplicate && hhmmToMinutes(t) != null ? valid : invalid).push(t)
  }
  return { valid, invalid }
}

function pendingTimes(p: PendingNew): string[] {
  const text = p.text?.trim()
  return text ? [...p.times, normalizeTime(text)] : p.times
}

function toDraft(d: LineDeparture): DraftDeparture {
  return {
    id:                   d.id,
    routeId:              d.routeId,
    departureMinutes:     d.departureMinutes,
    requiredVehicleType:  d.requiredVehicleType,
    stopPattern:          d.stopPattern,
    notes:                d.notes,
    markings:             d.markings,
  }
}

function toPayload(d: DraftDeparture) {
  return {
    routeId:             d.routeId,
    departureMinutes:    d.departureMinutes,
    requiredVehicleType: d.requiredVehicleType,
    stopPattern:         d.stopPattern,
    notes:               d.notes,
    markings:            d.markings,
  }
}

// ── subcomponents ──────────────────────────────────────────────────────────

function DepartureChip({ dep, focused, selected, dirty, deleted, marcos, onClick }: {
  dep:      DraftDeparture
  focused:  boolean
  selected: boolean
  dirty:    boolean
  deleted:  boolean
  // Marcos (LineServiceRequirement) this departure covers — same top border as the vehicle plan
  marcos?:  string[]
  onClick:  (e: React.MouseEvent) => void
}) {
  const dotHex = dep.markings?.[0] ? BG_COLOR_OPTIONS.find(o => o.value === dep.markings![0].bgColor)?.hex : undefined

  return (
    <button
      type="button"
      onClick={onClick}
      title={marcos?.length ? marcos.map(m => `Marco: ${m}`).join('\n') : undefined}
      className={cn(
        'relative h-9 flex items-center justify-center rounded-md border text-xs font-semibold tabular-nums transition-colors',
        marcos?.length && 'border-t-4 border-t-neutral-900 dark:border-t-neutral-400',
        'border-border bg-card hover:bg-muted',
        focused  && 'ring-2 ring-ring',
        selected && 'bg-accent/60 border-accent',
        dirty && !deleted && 'border-l-2 border-l-foreground/30',
        deleted && 'opacity-40 line-through border-dashed border-destructive/60',
      )}
    >
      {dotHex && (
        <span className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full" style={{ background: dotHex }} />
      )}
      {dep.requiredVehicleType && (
        <span className="absolute bottom-1 left-1 w-2 h-0.5 rounded-full bg-muted-foreground" />
      )}
      {minutesToHHMM(dep.departureMinutes)}
    </button>
  )
}

const SEC_GERAL = { label: 'Geral' }
const SEC_NAV   = { label: 'Navegação' }
const SEC_ED    = { label: 'Edição' }
const SHORTCUT_ORIGIN = 'apps/web/src/app/transit/line-schedule/[id]/page'

// ── page ────────────────────────────────────────────────────────────────

export default function LineScheduleDetailPage() {
  const { id }        = useParams<{ id: string }>()
  const router         = useRouter()
  const searchParams   = useSearchParams()
  const queryClient    = useQueryClient()
  const confirm        = useConfirm()
  const { toast }      = useToast()
  const isNew          = id === 'new'

  const contextParams: Record<string, string> = {}
  for (const [key, value] of searchParams.entries()) contextParams[key] = value
  const lineIdParam = contextParams.lineId

  // ── creation (isNew) ───────────────────────────────────────────────────
  const [newDayTypeId,   setNewDayTypeId]   = useState('')
  const [newApprovalRef, setNewApprovalRef] = useState('')
  const [newNotes,       setNewNotes]       = useState('')
  const [creating,       setCreating]       = useState(false)
  const [deleting,       setDeleting]       = useState(false)
  const [approveOpen,    setApproveOpen]    = useState(false)

  // ── data ──────────────────────────────────────────────────────────────
  const { data: schedule, error: scheduleError } = useRecordQuery<LineSchedule>(
    [DOMAIN, RESOURCE, id], `/${DOMAIN}/${RESOURCE}/${id}`, { enabled: !isNew },
  )

  const { guardNode, canCreate, canUpdate, canDelete } = usePageGuard(DOMAIN, RESOURCE, isNew, scheduleError ?? undefined)

  const lineId = isNew ? lineIdParam : schedule?.lineId

  const { data: line } = useRecordQuery<{ id: string; code: string; name: string }>(
    ['transit', 'transit-line', lineId], `/transit/transit-line/${lineId}`, { enabled: !!lineId },
  )

  const { data: routesPage } = useQuery({
    queryKey: ['transit', 'transit-route', lineId],
    queryFn:  async () => {
      const res = await apiFetch(`/transit/transit-route?lineId=${lineId}&pageSize=100&sortField=direction&sortOrder=desc`)
      if (!res.ok) throw new Error('Failed to fetch routes')
      return res.json() as Promise<{ data: Route[] }>
    },
    enabled: !!lineId,
  })
  // One route per direction: tabs read Ida → Volta → Circular. Several routes sharing a
  // direction keep the API order.
  const routes = useMemo(() => {
    const data = routesPage?.data ?? []
    const directions = new Set(data.map(r => r.direction))
    if (directions.size < data.length) return data
    const order: Record<Route['direction'], number> = { OUTBOUND: 0, INBOUND: 1, CIRCULAR: 2 }
    return [...data].sort((a, b) => order[a.direction] - order[b.direction])
  }, [routesPage])

  const { data: dayTypesPage } = useQuery({
    queryKey: ['transit', 'day-type', 'all'],
    queryFn:  async () => {
      const res = await apiFetch('/transit/day-type?pageSize=100')
      if (!res.ok) throw new Error('Failed to fetch day types')
      return res.json() as Promise<{ data: DayType[] }>
    },
  })
  const dayTypes = dayTypesPage?.data ?? []

  const { data: departuresPage } = useQuery({
    queryKey: ['transit', 'line-departure', id],
    queryFn:  async () => {
      const res = await apiFetch(`/transit/line-departure?lineScheduleId=${id}&pageSize=1000`)
      if (!res.ok) throw new Error('Failed to fetch departures')
      return res.json() as Promise<{ data: LineDeparture[] }>
    },
    enabled: !isNew,
  })

  // ── local buffers (dirty-tracking) ───────────────────────────────────
  const [header,         setHeader]         = useState<HeaderDraft | null>(null)
  const [baselineHeader, setBaselineHeader] = useState<HeaderDraft | null>(null)
  const [draft,          setDraft]          = useState<DraftDeparture[] | null>(null)
  const [baseline,       setBaseline]       = useState<DraftDeparture[] | null>(null)
  const [deletedIds,     setDeletedIds]     = useState<Set<string>>(new Set())
  const [focusedId,      setFocusedId]      = useState<string | null>(null)
  const [selectedIds,    setSelectedIds]    = useState<Set<string>>(new Set())
  const [markingDraft,   setMarkingDraft]   = useState('')
  // legendText of the focused departure's marking being renamed, captured on focus — the
  // rename is replicated on blur (see replicateMarking), never mid-typing
  const [renameOrigin,   setRenameOrigin]   = useState<{ idx: number; text: string } | null>(null)
  const [bulkShiftMin,   setBulkShiftMin]   = useState('')
  const [viewRouteId,    setViewRouteId]    = useState<string | null>(null)
  const [pendingNew,     setPendingNew]     = useState<PendingNew | null>(null)

  const shiftAnchorRef = useRef<string | null>(null)
  const lastEscapeAtRef = useRef(0)
  const gridRef         = useRef<HTMLDivElement>(null)
  const [gridCols, setGridCols] = useState(10)

  // Grid is responsive (auto-fill columns) — measure the actually rendered column
  // count instead of assuming a fixed value, so ctrl+↑/↓ lands on the right chip
  // at any screen width.
  useEffect(() => {
    const el = gridRef.current
    if (!el) return
    const measure = () => {
      const cols = getComputedStyle(el).gridTemplateColumns.split(' ').filter(Boolean).length
      if (cols > 0) setGridCols(cols)
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // Both effects below seed an editable draft once its query result loads —
  // legitimate async-query dependency, not computable during render.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (schedule && !header) {
      const seed: HeaderDraft = { dayTypeId: schedule.dayTypeId, approvalRef: schedule.approvalRef, notes: schedule.notes ?? '' }
      setHeader(seed)
      setBaselineHeader(seed)
    }
  }, [schedule, header])

  useEffect(() => {
    if (departuresPage && !baseline) {
      const seeded = departuresPage.data.map(toDraft)
      // departures added before the query resolved (right after creating the OSO) are kept
      setDraft(prev => [...seeded, ...(prev ?? []).filter(d => d.id.startsWith('new-'))])
      setBaseline(seeded)
    }
  }, [departuresPage, baseline])
  /* eslint-enable react-hooks/set-state-in-effect */

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (!viewRouteId && routes.length > 0) setViewRouteId(routes[0].id)
  }, [routes, viewRouteId])

  useEffect(() => {
    if (isNew) document.getElementById('ls-approvalRef')?.focus()
  }, [isNew])

  // Jump straight into the times field when the bulk-add panel opens, so the
  // user can start typing/pasting without an extra click.
  useEffect(() => {
    if (pendingNew) document.getElementById('ld-departureMinutes')?.focus()
    // only re-focus when a *new* bulk-add session opens, not on every keystroke
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingNew?.routeId])

  const departuresDirty = useMemo(
    () => !!draft && !!baseline && (JSON.stringify(draft) !== JSON.stringify(baseline) || deletedIds.size > 0),
    [draft, baseline, deletedIds],
  )
  const headerDirty = useMemo(
    () => !!header && !!baselineHeader && JSON.stringify(header) !== JSON.stringify(baselineHeader),
    [header, baselineHeader],
  )
  const isDirty = departuresDirty || headerDirty
  // Typed-but-unconfirmed bulk-add input isn't part of `draft` yet, so it doesn't
  // make handleSave do anything — but it's still local work the user would lose,
  // so alt+l/"Limpar" and the exit-without-saving guard must also react to it.
  const pendingNewDirty = !!pendingNew && (
    pendingNew.times.length > 0 ||
    !!pendingNew.text?.trim() ||
    !!pendingNew.requiredVehicleType ||
    !!pendingNew.notes?.trim() ||
    pendingNew.stopPattern !== 'LOCAL' ||
    (pendingNew.markings?.length ?? 0) > 0
  )
  const hasUnsavedWork  = isDirty || pendingNewDirty
  const pendingValidCount = pendingNew ? splitValidTimes(pendingTimes(pendingNew)).valid.length : 0

  function departuresFor(routeId: string | null): DraftDeparture[] {
    if (!draft || !routeId) return []
    return draft.filter(d => d.routeId === routeId).sort((a, b) => a.departureMinutes - b.departureMinutes)
  }

  const focused = draft?.find(d => d.id === focusedId) ?? null

  // O(1) lookup for the dirty check below, instead of scanning + JSON.stringify-ing
  // the whole baseline array for every rendered chip.
  const baselineById = useMemo(
    () => new Map((baseline ?? []).map(d => [d.id, d])),
    [baseline],
  )

  const markingQuickPicks = useMemo(() => {
    const byText = new Map<string, TripMarking>()
    for (const d of draft ?? []) {
      for (const m of d.markings ?? []) if (!byText.has(m.legendText)) byText.set(m.legendText, m)
    }
    return [...byText.values()]
  }, [draft])

  // the direction alone can't tell apart several routes running the same way (F01 has 17 "Ida")
  function routeLabel(routeId: string): string {
    const route = routes.find(r => r.id === routeId)
    if (!route) return ''
    const shared = routes.filter(r => r.direction === route.direction).length > 1
    return shared ? route.name : DIRECTION_LABELS[route.direction]
  }

  function switchTab(routeId: string) {
    setViewRouteId(routeId)
    if (focused && focused.routeId !== routeId) {
      setFocusedId(null)
      setSelectedIds(new Set())
      shiftAnchorRef.current = null
    }
    if (pendingNew && pendingNew.routeId !== routeId) flushPendingNew()
  }

  function cycleTab(delta: number) {
    if (routes.length < 2) return
    const idx  = routes.findIndex(r => r.id === viewRouteId)
    const next = routes[(idx + delta + routes.length) % routes.length]
    if (next) switchTab(next.id)
  }

  function patchDeparture(depId: string, patch: Partial<DraftDeparture>) {
    setDraft(prev => prev ? prev.map(d => (d.id === depId ? { ...d, ...patch } : d)) : prev)
  }

  function selectRange(routeId: string, anchorId: string, targetId: string): Set<string> {
    const list = departuresFor(routeId)
    const ai = list.findIndex(d => d.id === anchorId)
    const ti = list.findIndex(d => d.id === targetId)
    if (ai === -1 || ti === -1) return new Set([targetId])
    const [lo, hi] = ai < ti ? [ai, ti] : [ti, ai]
    return new Set(list.slice(lo, hi + 1).map(d => d.id))
  }

  function moveFocus(delta: number, extend: boolean) {
    // Ctrl(+Shift)+arrow is also the browser's native shortcut (jump word /
    // select word) inside a text field — while actually editing one (notes,
    // approvalRef...), let that native behavior happen untouched instead of
    // blurring the field and hijacking the keystroke for grid navigation.
    const active  = document.activeElement as HTMLElement | null
    const tagName = active?.nodeName.toLowerCase() ?? ''
    if (active?.isContentEditable || ['input', 'textarea', 'select'].includes(tagName)) return

    if (!focused) {
      const first = departuresFor(viewRouteId)[0]
      if (first) setFocusedId(first.id)
      return
    }
    const list = departuresFor(focused.routeId)
    const idx  = list.findIndex(d => d.id === focused.id)
    const next = list[Math.min(list.length - 1, Math.max(0, idx + delta))]
    if (!next) return
    if (extend) {
      if (!shiftAnchorRef.current) shiftAnchorRef.current = focused.id
      setSelectedIds(selectRange(focused.routeId, shiftAnchorRef.current, next.id))
    } else {
      shiftAnchorRef.current = null
      setSelectedIds(new Set())
    }
    setFocusedId(next.id)
  }

  function handleChipClick(dep: DraftDeparture, e: React.MouseEvent) {
    if (pendingNew) setPendingNew(null)
    if (e.shiftKey && focused && focused.routeId === dep.routeId) {
      if (!shiftAnchorRef.current) shiftAnchorRef.current = focused.id
      setSelectedIds(selectRange(dep.routeId, shiftAnchorRef.current, dep.id))
    } else {
      shiftAnchorRef.current = dep.id
      setSelectedIds(new Set())
    }
    setFocusedId(dep.id)
  }

  function closeFocused() {
    setFocusedId(null)
    setSelectedIds(new Set())
    shiftAnchorRef.current = null
  }

  function toggleDeleteSelected() {
    const ids = selectedIds.size > 0 ? selectedIds : (focusedId ? new Set([focusedId]) : new Set<string>())
    if (ids.size === 0) return
    setDeletedIds(prev => {
      const next = new Set(prev)
      const allDeleted = [...ids].every(depId => next.has(depId))
      for (const depId of ids) { if (allDeleted) next.delete(depId); else next.add(depId) }
      return next
    })
  }

  function openPendingNew(routeId: string) {
    if (pendingNew?.routeId === routeId) return // already open for this route — don't wipe typed-but-unconfirmed times
    if (pendingNew) flushPendingNew()
    setPendingNew({ routeId, stopPattern: 'LOCAL', times: [] })
    setFocusedId(null)
    setSelectedIds(new Set())
    shiftAnchorRef.current = null
  }

  function patchPendingNew(patch: Partial<PendingNew>) {
    setPendingNew(prev => (prev ? { ...prev, ...patch } : prev))
  }

  function cancelPendingNew() {
    setPendingNew(null)
  }

  // Leaving the bulk-add panel for another direction (tab switch, alt+n there) adds what's
  // valid in it instead of silently dropping it — times typed for one direction would
  // otherwise vanish unnoticed. Invalid leftovers are dropped, with a warning.
  function flushPendingNew() {
    if (!pendingNew) return
    const { invalid } = splitValidTimes(pendingTimes(pendingNew))
    addPendingNewToDraft(pendingNew)
    setPendingNew(null)
    if (invalid.length > 0) toast.error(`Horário(s) inválido(s) descartado(s): ${invalid.join(', ')}`)
  }

  function confirmPendingNew() {
    if (!pendingNew) return
    const { invalid } = splitValidTimes(pendingTimes(pendingNew))
    if (!addPendingNewToDraft(pendingNew)) return
    // leftover invalid tokens stay in the panel so the user can fix/remove them
    setPendingNew(invalid.length > 0 ? { ...pendingNew, times: invalid, text: '' } : null)
    setFocusedId(null)
    setSelectedIds(new Set())
  }

  // Returns whether anything was added.
  function addPendingNewToDraft(pendingNew: PendingNew): boolean {
    const { valid } = splitValidTimes(pendingTimes(pendingNew))
    if (valid.length === 0) return false
    const items: DraftDeparture[] = valid.map(t => ({
      id:                   newId(),
      routeId:              pendingNew.routeId,
      departureMinutes:     hhmmToMinutes(t)!,
      requiredVehicleType:  pendingNew.requiredVehicleType,
      stopPattern:          pendingNew.stopPattern,
      notes:                pendingNew.notes,
      markings:             pendingNew.markings,
    }))
    setDraft(prev => (prev ? [...prev, ...items] : items))
    return true
  }

  function applyVehicleTypeToSelected(type: VehicleType | undefined) {
    setDraft(prev => prev ? prev.map(d => (selectedIds.has(d.id) ? { ...d, requiredVehicleType: type } : d)) : prev)
  }

  function shiftSelectedMinutes(delta: number) {
    if (!delta) return
    setDraft(prev => prev ? prev.map(d => (selectedIds.has(d.id) ? { ...d, departureMinutes: Math.max(0, d.departureMinutes + delta) } : d)) : prev)
  }

  // Returns whether the marking was actually added — callers use this to decide
  // whether to clear the input (previously cleared unconditionally, which made a
  // no-op — no focused departure, or a duplicate legendText — look like the typed
  // text had silently vanished).
  function addMarkingToFocused(marking: TripMarking): boolean {
    if (!focused) return false
    if ((focused.markings ?? []).some(m => m.legendText === marking.legendText)) return false
    patchDeparture(focused.id, { markings: [...(focused.markings ?? []), marking] })
    return true
  }

  // A marking is identified by its legendText (the OSO export merges legends by it, and the
  // Gantt's TripDetailsModal sweeps by it too) — so a style or suffix change or a rename applies to
  // every departure of the draft carrying `fromText`, whatever its route. Removing one
  // stays local to the focused departure.
  function replicateMarking(fromText: string, next: TripMarking) {
    setDraft(prev => prev ? withMarkingReplaced(prev, fromText, next) : prev)
  }

  // The rename still being typed (focus never left the field, e.g. alt+g straight from
  // it) — replicated here so a save doesn't miss it. Returns `departures` itself when
  // there's nothing pending.
  function withPendingRename(departures: DraftDeparture[]): DraftDeparture[] {
    const m = renameOrigin && focused?.markings?.[renameOrigin.idx]
    const text = m?.legendText.trim()
    if (!renameOrigin || !m || !renameOrigin.text || !text || text === renameOrigin.text) return departures
    setRenameOrigin({ idx: renameOrigin.idx, text })
    return withMarkingReplaced(departures, renameOrigin.text, { ...m, legendText: text })
  }

  function withMarkingReplaced(departures: DraftDeparture[], fromText: string, next: TripMarking): DraftDeparture[] {
    return departures.map(d => {
      if (!(d.markings ?? []).some(m => m.legendText === fromText)) return d
      const replaced = d.markings!.map(m => m.legendText === fromText ? next : m)
      // a departure already carrying the new text keeps a single entry for it
      return { ...d, markings: replaced.filter((m, i) => replaced.findIndex(o => o.legendText === m.legendText) === i) }
    })
  }

  function countOtherDeparturesWith(legendText: string): number {
    return (draft ?? []).filter(d => d.id !== focusedId && (d.markings ?? []).some(m => m.legendText === legendText)).length
  }

  // Same shape as addMarkingToFocused, but for the bulk-add panel — markings
  // typed here apply uniformly to every departure created from the batch.
  function addMarkingToPendingNew(marking: TripMarking): boolean {
    if (!pendingNew) return false
    if ((pendingNew.markings ?? []).some(m => m.legendText === marking.legendText)) return false
    patchPendingNew({ markings: [...(pendingNew.markings ?? []), marking] })
    return true
  }

  // ── top-level actions ──────────────────────────────────────────────────

  async function handleCreate() {
    if (!newDayTypeId || !newApprovalRef.trim()) { toast.error('Preencha o tipo de dia e a OSO'); return }
    if (!lineIdParam) { toast.error('Linha não informada'); return }
    setCreating(true)
    try {
      const res = await apiFetch(`/${DOMAIN}/${RESOURCE}`, {
        method: 'POST',
        body:   JSON.stringify({
          lineId:      lineIdParam,
          dayTypeId:   newDayTypeId,
          approvalRef: newApprovalRef.trim(),
          notes:       newNotes.trim() || undefined,
        }),
      })
      if (!res.ok) { const json = await res.json().catch(() => ({})); throw json }
      const created = await res.json()
      toast.success(msgs.created('Quadro de horários'))
      router.replace(`/${DOMAIN}/${RESOURCE}/${created.id}`)
    } catch (err) {
      toast.error(extractError(err as Record<string, unknown>, msgs.error.save()))
      setCreating(false)
    }
  }

  async function handleSave() {
    if (!draft || !baseline || !header || !baselineHeader || !schedule) return
    if (!isDirty) return

    if (schedule.status !== 'DRAFT') {
      const ok = await confirm({
        title:        'Salvar alterações no quadro de horários',
        description:  'Esta OSO não está mais em rascunho. As alterações valem imediatamente para este quadro.',
        badge:        'OSO ATIVA',
        confirmLabel: 'Salvar mesmo assim',
        cancelLabel:  'Cancelar',
        variant:      'default',
      })
      if (!ok) return
    }

    const departures = withPendingRename(draft)
    if (departures !== draft) setDraft(departures)

    const create: Omit<CreateLineDepartureDto, 'lineScheduleId'>[] = []
    const update: { id: string; data: UpdateLineDepartureDto }[]  = []
    const deleteIds = [...deletedIds].filter(depId => !depId.startsWith('new-'))

    for (const d of departures) {
      if (deletedIds.has(d.id)) continue
      if (d.id.startsWith('new-')) {
        create.push(toPayload(d))
      } else {
        const base = baselineById.get(d.id)
        const dirty = !base || JSON.stringify(base) !== JSON.stringify(d)
        if (dirty) update.push({ id: d.id, data: toPayload(d) })
      }
    }

    const payload = {
      header: headerDirty ? { dayTypeId: header.dayTypeId, approvalRef: header.approvalRef, notes: header.notes } : undefined,
      create, update, deleteIds,
    }

    try {
      const res = await apiFetch(`/${DOMAIN}/${RESOURCE}/${id}/departures-batch`, {
        method: 'PATCH',
        body:   JSON.stringify(payload),
      })
      if (!res.ok) { const json = await res.json().catch(() => ({})); throw json }
      const result: { schedule: LineSchedule; departures: LineDeparture[] } = await res.json()

      // Seed local buffers straight from the mutation response instead of
      // nulling them and relying on invalidateQueries + the seed effects below:
      // that path raced the still-cached (pre-save) query data — clearing
      // draft/header triggered the seed effect immediately, before the
      // refetch resolved, so it re-seeded from stale data and the fresh
      // response was silently discarded (fixed only by a manual F5).
      const seedHeader: HeaderDraft = { dayTypeId: result.schedule.dayTypeId, approvalRef: result.schedule.approvalRef, notes: result.schedule.notes ?? '' }
      const seedDraft = result.departures.map(toDraft)

      queryClient.setQueryData([DOMAIN, RESOURCE, id], result.schedule)
      queryClient.setQueryData(['transit', 'line-departure', id], { data: result.departures })
      // the save recomputed the drift flags of every plan pinning this schedule
      queryClient.invalidateQueries({ queryKey: ['transit', 'vehicle-plan'] })
      queryClient.invalidateQueries({ queryKey: ['transit', 'line-departure', 'by-schedule', id] })

      setHeader(seedHeader); setBaselineHeader(seedHeader)
      setDraft(seedDraft); setBaseline(seedDraft)
      setDeletedIds(new Set()); setFocusedId(null); setSelectedIds(new Set())
      toast.success(msgs.saved('Quadro de horários'))
    } catch (err) {
      toast.error(extractError(err as Record<string, unknown>, msgs.error.save()))
    }
  }

  async function handleDiscard() {
    if (!hasUnsavedWork || !baseline || !baselineHeader) return
    // Only ask for confirmation when there's actually-saved-shape data to lose
    // (draft/header vs. baseline) — an open bulk-add panel with unconfirmed
    // chips is scratch input, closing it doesn't need a destructive prompt.
    if (isDirty) {
      const ok = await confirm({
        title:        'Reverter alterações',
        description:  'Volta ao último estado salvo. As alterações pendentes serão perdidas.',
        confirmLabel: 'Reverter',
        cancelLabel:  'Cancelar',
        variant:      'destructive',
      })
      if (!ok) return
      setDraft(baseline)
      setHeader(baselineHeader)
      setDeletedIds(new Set())
      setSelectedIds(new Set())
      setFocusedId(null)
    }
    setPendingNew(null)
  }

  async function handleBack() {
    if (hasUnsavedWork) {
      const ok = await confirm({
        title:        'Sair sem salvar',
        description:  'Existem alterações pendentes que serão descartadas.',
        confirmLabel: 'Sair e descartar',
        cancelLabel:  'Cancelar',
        variant:      'destructive',
      })
      if (!ok) return
    }
    router.push(lineId ? `/${DOMAIN}/${RESOURCE}?lineId=${lineId}` : `/${DOMAIN}/${RESOURCE}`)
  }

  async function handleDuplicate() {
    try {
      const res = await apiFetch(`/${DOMAIN}/${RESOURCE}/${id}/duplicate`, { method: 'POST' })
      if (!res.ok) { const json = await res.json().catch(() => ({})); throw json }
      const created = await res.json()
      toast.success('Novo rascunho criado a partir desta OSO')
      router.push(`/${DOMAIN}/${RESOURCE}/${created.id}`)
    } catch (err) {
      toast.error(extractError(err as Record<string, unknown>, msgs.error.save()))
    }
  }

  async function handleDelete() {
    const ok = await confirm({
      title:        'Excluir quadro de horários',
      description:  'Esta ação não pode ser desfeita. Todas as partidas deste quadro serão removidas.',
      confirmLabel: 'Excluir',
      cancelLabel:  'Cancelar',
      variant:      'destructive',
    })
    if (!ok) return
    setDeleting(true)
    try {
      const res = await apiFetch(`/${DOMAIN}/${RESOURCE}/${id}`, { method: 'DELETE' })
      if (!res.ok) throw new Error(msgs.error.delete())
      toast.success(msgs.deleted('Quadro de horários'))
      router.push(lineId ? `/${DOMAIN}/${RESOURCE}?lineId=${lineId}` : `/${DOMAIN}/${RESOURCE}`)
    } catch {
      toast.error(msgs.error.delete())
      setDeleting(false)
    }
  }

  // ── Marcos (LineServiceRequirement) — notification only, never blocks saving/approving ──

  const liveDepartures = useMemo(() => (draft ?? []).filter(d => !deletedIds.has(d.id)), [draft, deletedIds])
  const requirementCoverage = useScheduleRequirements(
    lineId, header?.dayTypeId ?? schedule?.dayTypeId, liveDepartures, routes,
  )

  // takes the grid to the uncovered Marco: its direction's tab, focused on the departure
  // closest to the window
  function revealRequirement(direction: string, from: number, to: number) {
    const route = routes.find(r => r.direction === direction)
    if (!route) { toast.error(`A linha não tem rota de ${ROUTE_DIRECTION_LABEL[direction] ?? direction}`); return }
    switchTab(route.id)
    const list    = departuresFor(route.id).filter(d => !deletedIds.has(d.id))
    const dist    = (m: number) => (m < from ? from - m : m > to ? m - to : 0)
    const nearest = list.reduce<DraftDeparture | null>((best, d) => (!best || dist(d.departureMinutes) < dist(best.departureMinutes) ? d : best), null)
    if (pendingNew) setPendingNew(null)
    setSelectedIds(new Set())
    shiftAnchorRef.current = nearest?.id ?? null
    setFocusedId(nearest?.id ?? null)
  }

  const requirementStatus: TopbarStatus = {
    loading: requirementCoverage.isLoading,
    groups:  [{
      label: 'Marcos sem partida na janela',
      items: requirementCoverage.uncovered.map(r => ({
        label:    r.label,
        detail:   `${ROUTE_DIRECTION_LABEL[r.direction] ?? r.direction} · ${r.kind === 'BOARDING' ? 'embarque' : 'desembarque'}`
          + `${r.locality ? ` em ${r.locality.name}` : ''} ${serviceRequirementWindowText(r)}`,
        severity: 'warning' as const,
        onClick:  () => revealRequirement(r.direction, r.earliestMinutes, r.latestMinutes),
      })),
    }],
  }

  // ── topbar ─────────────────────────────────────────────────────────────

  useTopbarActions(
    isNew
      ? [
          { label: creating ? 'Criando…' : 'Criar', icon: Icons.Save, onClick: () => { void handleCreate() }, primary: true, disabled: creating || !canCreate },
        ]
      : [
          { label: 'Pendências', status: requirementStatus, position: 'start' as const },
          ...(canCreate ? [{ label: 'Duplicar', icon: Icons.Copy, overflow: true, onClick: () => { void handleDuplicate() }, variant: 'outline' as const }] : []),
          ...(schedule?.status === 'DRAFT' && canUpdate ? [{ label: 'Aprovar', icon: Icons.Check, onClick: () => setApproveOpen(true) }] : []),
          ...(canDelete ? [{ label: deleting ? 'Excluindo…' : 'Excluir', icon: Icons.Trash2, overflow: true, onClick: () => { void handleDelete() }, variant: 'destructive' as const, disabled: deleting }] : []),
          { label: 'Limpar', icon: Icons.Undo2, onClick: () => { void handleDiscard() }, variant: 'outline', disabled: !hasUnsavedWork },
          { label: 'Salvar', icon: Icons.Save, onClick: () => { void handleSave() }, primary: true, disabled: !isDirty || !canUpdate },
        ],
    [isNew, creating, deleting, schedule?.status, isDirty, hasUnsavedWork, canCreate, canUpdate, canDelete, header, draft, deletedIds, requirementCoverage, routes],
  )

  // ── shortcuts ────────────────────────────────────────────────────────────

  const origin = SHORTCUT_ORIGIN

  // Navigating between departures uses ctrl+arrows — plain arrows stay free for
  // editing text in the side panel fields, which is always mounted next to the
  // grid (no "modal closed" moment to isolate the two contexts, unlike vehicle-plan).
  // preventDefault:false — when focus is in a text field, moveFocus() bails out and
  // the browser's own ctrl(+shift)+arrow behavior (jump/select word) must go through.
  useShortcut('ctrl+→', () => moveFocus(1, false),     { desc: 'Próxima partida',  icon: Icons.ArrowRight, origin, enabled: !isNew, section: SEC_NAV, preventDefault: false })
  useShortcut('ctrl+←', () => moveFocus(-1, false),    { desc: 'Partida anterior', icon: Icons.ArrowLeft,  origin, enabled: !isNew, section: SEC_NAV, preventDefault: false })
  useShortcut('ctrl+↓', () => moveFocus(gridCols, false),  { desc: 'Uma linha abaixo', icon: Icons.ArrowDown,  origin, enabled: !isNew, section: SEC_NAV, preventDefault: false })
  useShortcut('ctrl+↑', () => moveFocus(-gridCols, false), { desc: 'Uma linha acima',  icon: Icons.ArrowUp,    origin, enabled: !isNew, section: SEC_NAV, preventDefault: false })
  useShortcut('ctrl+shift+→', () => moveFocus(1, true),     { desc: 'Estender seleção →', origin, enabled: !isNew, section: SEC_NAV, preventDefault: false })
  useShortcut('ctrl+shift+←', () => moveFocus(-1, true),    { desc: 'Estender seleção ←', origin, enabled: !isNew, section: SEC_NAV, preventDefault: false })
  useShortcut('ctrl+shift+↓', () => moveFocus(gridCols, true),  { desc: 'Estender seleção ↓', origin, enabled: !isNew, section: SEC_NAV, preventDefault: false })
  useShortcut('ctrl+shift+↑', () => moveFocus(-gridCols, true), { desc: 'Estender seleção ↑', origin, enabled: !isNew, section: SEC_NAV, preventDefault: false })

  useShortcut('delete', () => toggleDeleteSelected(), {
    desc: 'Excluir/restaurar partida(s) selecionada(s)', icon: Icons.Trash2, origin,
    enabled: !isNew && (!!focusedId || selectedIds.size > 0), section: SEC_ED,
  })
  useShortcut('escape', () => { setSelectedIds(new Set()); shiftAnchorRef.current = null }, {
    desc: 'Limpar seleção', icon: Icons.X, origin, enabled: !isNew && selectedIds.size > 0, section: SEC_ED,
  })
  // Double-tap: a lone Escape is easy to hit by accident while typing in the
  // side panel, so closing only happens on a second press within 500ms — the
  // first press just arms it.
  useShortcut('escape', () => {
    const now = Date.now()
    if (now - lastEscapeAtRef.current < 500) {
      lastEscapeAtRef.current = 0
      if (pendingNew) cancelPendingNew(); else closeFocused()
    } else {
      lastEscapeAtRef.current = now
    }
  }, {
    desc: 'Fechar painel (esc duplo)', icon: Icons.X, origin,
    enabled: !isNew && selectedIds.size === 0 && (!!pendingNew || !!focusedId), section: SEC_ED,
  })
  useShortcut('alt+n', () => { if (viewRouteId) openPendingNew(viewRouteId) }, {
    desc: 'Nova partida no sentido ativo', icon: Icons.Plus, origin, enabled: !isNew && !!viewRouteId, section: SEC_ED,
  })

  useShortcut('alt+[', () => cycleTab(-1), {
    desc: 'Aba anterior', icon: Icons.ChevronLeft, origin, order: 9, enabled: !isNew && routes.length > 1, section: SEC_NAV,
  })
  useShortcut('alt+]', () => cycleTab(1), {
    desc: 'Próxima aba', icon: Icons.ChevronRight, origin, order: 9, enabled: !isNew && routes.length > 1, section: SEC_NAV,
  })

  // Ctrl+Shift+[key] — focuses the field via the keybind already declared in the
  // schema, where one exists (docs/architecture/keyboard-shortcuts.md)
  useFieldKeybinds([
    { key: 'o', fieldId: 'ls-approvalRef' },         // LineSchedule.approvalRef
    { key: 'd', fieldId: 'ls-dayTypeId' },           // LineSchedule.dayTypeId
    { key: 'e', fieldId: 'ls-notes' },                // LineSchedule.notes
    { key: 'l', fieldId: 'ld-departureMinutes' },    // LineDeparture.departureMinutes
    { key: 'x', fieldId: 'ld-requiredVehicleType' }, // LineDeparture.requiredVehicleType
    { key: 's', fieldId: 'ld-stopPattern' },          // LineDeparture.stopPattern
    { key: 'a', fieldId: 'ld-notes' },                // LineDeparture.notes
    { key: 'k', fieldId: 'ld-markingInput' },         // new marking field
  ], origin)

  // While the bulk-add panel has confirmable times, alt+g submits that inline
  // form first (same as clicking "Adicionar") — matching its usual "submit the
  // form in focus" job — and only saves to the server on a second press, once
  // there's nothing left pending in the panel.
  const pendingNewSubmittable = !isNew && !!pendingNew && pendingValidCount > 0
  useShortcut('alt+g', () => {
    if (pendingNewSubmittable) { confirmPendingNew(); return }
    void (isNew ? handleCreate() : handleSave())
  }, {
    desc: pendingNewSubmittable ? 'Adicionar partidas pendentes' : 'Salvar',
    icon: Icons.Save, origin,
    enabled: isNew ? !creating : (isDirty || pendingNewSubmittable),
    section: SEC_GERAL,
  })
  useShortcut('alt+l', () => { void handleDiscard() }, {
    desc: 'Reverter alterações', icon: Icons.Undo2, origin, enabled: !isNew && hasUnsavedWork, section: SEC_GERAL,
  })
  useShortcut('alt+v', () => { void handleBack() }, {
    desc: 'Voltar', icon: Icons.ArrowLeft, origin, section: SEC_GERAL,
  })

  if (guardNode) return guardNode

  // ── render: creation ───────────────────────────────────────────────────

  if (isNew) {
    return (
      <div className="min-h-full bg-background text-foreground flex flex-col">
        <div className="px-6 pt-4">
          <AutoBreadcrumb domain={DOMAIN} resource={RESOURCE} contextParams={contextParams} />
        </div>

        <div className="border-b border-border px-6 py-4 space-y-3">
          <div className="flex flex-wrap items-center gap-4">
            <div>
              <div className="text-[10px] text-muted-foreground uppercase tracking-wide">Linha</div>
              <div className="text-sm font-semibold">{line ? `${line.code} — ${line.name}` : '…'}</div>
            </div>

            <div className="flex items-center gap-2">
              <span className="text-[10px] font-semibold uppercase tracking-wide px-2 py-1 rounded-full border bg-muted text-muted-foreground border-border">
                Novo
              </span>
            </div>
          </div>

          <form onSubmit={e => e.preventDefault()} className="flex items-center gap-2">
            <div className="relative w-40">
              <Input
                id="ls-approvalRef"
                size="sm"
                className="w-full md:pr-10"
                placeholder="No do processo"
                value={newApprovalRef}
                onChange={e => setNewApprovalRef(e.target.value)}
              />
              <KeyHint k="o" />
            </div>
            <Select
              id="ls-dayTypeId"
              size="sm"
              className="w-36"
              keybind="d"
              value={newDayTypeId}
              onChange={e => setNewDayTypeId(e.target.value)}
            >
              <option value="">Selecione…</option>
              {dayTypes.map(dt => <option key={dt.id} value={dt.id}>{dt.name}</option>)}
            </Select>
            <div className="relative flex-1">
              <Input
                id="ls-notes"
                size="sm"
                className="w-full md:pr-10"
                placeholder="Observações"
                value={newNotes}
                onChange={e => setNewNotes(e.target.value)}
              />
              <KeyHint k="e" />
            </div>
          </form>
        </div>
      </div>
    )
  }

  // ── render: edit ───────────────────────────────────────────────────────

  const isReady = !!schedule && !!header && !!draft
  const isBulk  = selectedIds.size > 1
  const currentRouteDepartures = departuresFor(viewRouteId)

  return (
    <div className="min-h-full bg-background text-foreground flex flex-col">
      {approveOpen && (
        <ActivationModal
          title="Aprovar OSO"
          endpoint={`/${DOMAIN}/${RESOURCE}/${id}/approve`}
          confirmLabel="Aprovar"
          onClose={() => setApproveOpen(false)}
          onDone={() => {
            setApproveOpen(false)
            toast.success('OSO aprovada')
            void queryClient.invalidateQueries({ queryKey: [DOMAIN, RESOURCE, id] })
          }}
        />
      )}
      <div className="px-6 pt-4">
        <AutoBreadcrumb domain={DOMAIN} resource={RESOURCE} id={id} recordName={schedule?.approvalRef} contextParams={contextParams} />
      </div>

      {!isReady ? (
        <div className="p-6 text-sm text-muted-foreground">Carregando…</div>
      ) : (
        <>
          <div className="border-b border-border px-6 py-4 space-y-3">
            <div className="flex flex-wrap items-center gap-4">
              <div>
                <div className="text-[10px] text-muted-foreground uppercase tracking-wide">Linha</div>
                <div className="text-sm font-semibold">{line ? `${line.code} — ${line.name}` : '…'}</div>
              </div>

              <div className="flex items-center gap-2">
                {(schedule!.status === 'APPROVED' || schedule!.status === 'SUPERSEDED') ? (
                  <Badge {...vigenceBadge(schedule!.status, schedule!.validFrom as string | null, schedule!.validTo as string | null, 'APROVADA')} />
                ) : (
                  <span className="text-[10px] font-semibold uppercase tracking-wide px-2 py-1 rounded-full border bg-muted text-muted-foreground border-border">
                    {STATUS_LABELS[schedule!.status]}
                  </span>
                )}
              </div>
            </div>

            <form onSubmit={e => e.preventDefault()} className="flex items-center gap-2">
              <div className="relative w-40">
                <Input
                  id="ls-approvalRef"
                  size="sm"
                  className="w-full md:pr-10"
                  value={header!.approvalRef}
                  onChange={e => setHeader(h => (h ? { ...h, approvalRef: e.target.value } : h))}
                />
                <KeyHint k="o" />
              </div>
              <Select
                id="ls-dayTypeId"
                size="sm"
                className="w-36"
                keybind="d"
                value={header!.dayTypeId}
                onChange={e => setHeader(h => (h ? { ...h, dayTypeId: e.target.value } : h))}
              >
                {dayTypes.map(dt => <option key={dt.id} value={dt.id}>{dt.name}</option>)}
              </Select>
              <div className="relative flex-1">
                <Input
                  id="ls-notes"
                  size="sm"
                  className="w-full md:pr-10"
                  placeholder="Observações"
                  value={header!.notes}
                  onChange={e => setHeader(h => (h ? { ...h, notes: e.target.value } : h))}
                />
                <KeyHint k="e" />
              </div>
            </form>
          </div>

          <div className="flex-1 flex overflow-hidden">
            <div className="flex-1 overflow-y-auto p-6 flex flex-col">
              <div className="flex flex-wrap border-b border-border mb-4">
                {routes.map(route => (
                  <button
                    key={route.id}
                    type="button"
                    onClick={() => switchTab(route.id)}
                    className={cn(
                      'flex items-center gap-1.5 px-4 py-2 text-sm font-medium whitespace-nowrap border-b-2 -mb-px transition-colors',
                      route.id === viewRouteId
                        ? 'border-ring text-ring'
                        : 'border-transparent text-muted-foreground hover:text-foreground',
                    )}
                  >
                    <Icons.Route className="w-3.5 h-3.5" />
                    {routeLabel(route.id)}
                    <span className="text-xs font-normal text-muted-foreground">({departuresFor(route.id).length})</span>
                  </button>
                ))}
                <Button
                  variant="ghost" size="sm" className="ml-auto self-center"
                  onClick={() => viewRouteId && openPendingNew(viewRouteId)}
                  disabled={!viewRouteId}
                >
                  <Icons.Plus className="w-3.5 h-3.5" /> Partida
                </Button>
              </div>

              <div ref={gridRef} className="grid grid-cols-[repeat(auto-fill,minmax(4.25rem,1fr))] gap-1.5">
                {currentRouteDepartures.map(dep => (
                  <DepartureChip
                    key={dep.id}
                    dep={dep}
                    focused={dep.id === focusedId}
                    selected={selectedIds.has(dep.id)}
                    dirty={JSON.stringify(baselineById.get(dep.id)) !== JSON.stringify(dep)}
                    deleted={deletedIds.has(dep.id)}
                    marcos={requirementCoverage.departureLabels.get(dep.id)}
                    onClick={e => handleChipClick(dep, e)}
                  />
                ))}
                {currentRouteDepartures.length === 0 && (
                  <p className="col-span-full text-xs text-muted-foreground">Nenhuma partida neste sentido.</p>
                )}
              </div>
            </div>

            <div className="w-80 shrink-0 border-l border-border p-4 overflow-y-auto space-y-4">
              {isBulk ? (
                <>
                  <h3 className="text-sm font-semibold">{selectedIds.size} partidas selecionadas</h3>

                  <div className="space-y-1.5">
                    <label className="text-[10px] text-muted-foreground uppercase tracking-wide">Deslocar horário (min)</label>
                    <div className="flex gap-2">
                      <Input size="sm" className="flex-1" type="number" value={bulkShiftMin} onChange={e => setBulkShiftMin(e.target.value)} placeholder="ex: 5 ou -5" />
                      <Button size="sm" variant="outline" onClick={() => { shiftSelectedMinutes(Number(bulkShiftMin) || 0); setBulkShiftMin('') }}>
                        Aplicar
                      </Button>
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-[10px] text-muted-foreground uppercase tracking-wide">Veículo requerido</label>
                    <Select
                      size="sm"
                      defaultValue=""
                      onChange={e => {
                        if (e.target.value === '') return // "Manter atual" — no-op
                        applyVehicleTypeToSelected(e.target.value === UNSET_VEHICLE_TYPE ? undefined : e.target.value as VehicleType)
                      }}
                    >
                      <option value="">Manter atual</option>
                      <option value={UNSET_VEHICLE_TYPE}>Não especificado</option>
                      {(Object.keys(VEHICLE_LABELS) as VehicleType[]).map(v => <option key={v} value={v}>{VEHICLE_LABELS[v]}</option>)}
                    </Select>
                  </div>

                  <Button variant="destructive" size="sm" onClick={toggleDeleteSelected} className="w-full">
                    <Icons.Trash2 className="w-3.5 h-3.5" /> Excluir/restaurar selecionadas
                  </Button>
                </>
              ) : pendingNew ? (
                <>
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-semibold flex items-center gap-1.5">
                      <Icons.Timer className="w-3.5 h-3.5 text-muted-foreground" />
                      Nova(s) partida(s) — {routeLabel(pendingNew.routeId)}
                    </h3>
                    <button
                      type="button"
                      title="Cancelar"
                      onClick={cancelPendingNew}
                      className="p-1 rounded hover:bg-destructive/10 text-muted-foreground hover:text-destructive"
                    >
                      <Icons.X className="w-4 h-4" />
                    </button>
                  </div>

                  <form onSubmit={e => { e.preventDefault(); confirmPendingNew() }} className="space-y-4">
                    <div className="space-y-1.5">
                      <label className="text-[10px] text-muted-foreground uppercase tracking-wide">Partida(s)</label>
                      <div className="relative">
                        <TagInput
                          id="ld-departureMinutes"
                          size="sm"
                          containerClassName="w-full md:pr-10"
                          placeholder="HH:MM | cole uma lista ou digite"
                          value={pendingNew.times}
                          onChange={times => patchPendingNew({ times })}
                          text={pendingNew.text ?? ''}
                          onTextChange={text => patchPendingNew({ text })}
                          parse={parseTime}
                          normalize={normalizeTime}
                          allowDuplicates={false}
                        />
                        <KeyHint k="l" />
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-[10px] text-muted-foreground uppercase tracking-wide">Veículo requerido</label>
                      <Select
                        id="ld-requiredVehicleType"
                        size="sm"
                        keybind="x"
                        value={pendingNew.requiredVehicleType ?? ''}
                        onChange={e => patchPendingNew({ requiredVehicleType: (e.target.value || undefined) as VehicleType | undefined })}
                      >
                        <option value="">Padrão da linha</option>
                        {(Object.keys(VEHICLE_LABELS) as VehicleType[]).map(v => <option key={v} value={v}>{VEHICLE_LABELS[v]}</option>)}
                      </Select>
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-[10px] text-muted-foreground uppercase tracking-wide">Perfil de embarque</label>
                      <Select
                        id="ld-stopPattern"
                        size="sm"
                        keybind="s"
                        value={pendingNew.stopPattern}
                        onChange={e => patchPendingNew({ stopPattern: e.target.value as StopPattern })}
                      >
                        {STOP_PATTERN_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                      </Select>
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-[10px] text-muted-foreground uppercase tracking-wide">Observações</label>
                      <div className="relative">
                        <textarea
                          id="ld-notes"
                          rows={2}
                          value={pendingNew.notes ?? ''}
                          onChange={e => patchPendingNew({ notes: e.target.value })}
                          className={cn(inputBaseCls, 'w-full resize-none md:pr-10')}
                        />
                        <KeyHint k="a" className="top-3 -translate-y-0" />
                      </div>
                    </div>

                    <Button type="submit" size="sm" className="w-full" disabled={pendingValidCount === 0}>
                      <Icons.Plus className="w-3.5 h-3.5" />
                      {pendingValidCount > 0 ? ` Adicionar ${pendingValidCount} partida${pendingValidCount === 1 ? '' : 's'}` : ' Adicionar partidas'}
                    </Button>
                  </form>

                  <div className="space-y-1.5">
                    <label className="text-[10px] text-muted-foreground uppercase tracking-wide">Marcações</label>
                    <p className="text-[10px] text-muted-foreground">Aplicadas a todas as partidas deste lote.</p>
                    <div className="space-y-1.5">
                      {(pendingNew.markings ?? []).map((m, idx) => (
                        <div key={idx} className="border border-border rounded-md p-1.5 space-y-1.5">
                          <div className="flex items-start gap-1.5">
                            <textarea
                              rows={2}
                              value={m.legendText}
                              onChange={e => patchPendingNew({ markings: (pendingNew.markings ?? []).map((mm, i) => i === idx ? { ...mm, legendText: e.target.value } : mm) })}
                              className="flex-1 text-xs rounded px-1.5 py-1 resize-none border border-input bg-input-bg focus:outline-none focus:ring-1 focus:ring-ring"
                            />
                            <button
                              type="button"
                              onClick={() => patchPendingNew({ markings: (pendingNew.markings ?? []).filter((_, i) => i !== idx) })}
                              className="p-1 rounded hover:bg-destructive/10 text-muted-foreground hover:text-destructive"
                            >
                              <Icons.X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                          <div className="flex flex-wrap items-center gap-2 mt-2 mb-1">
                            <Select
                              size="sm"
                              className="text-[11px] w-30"
                              value={m.fontStyle ?? ''}
                              onChange={e => {
                                const style = (e.target.value || undefined) as TripMarkingFontStyle | undefined
                                patchPendingNew({ markings: (pendingNew.markings ?? []).map((mm, i) => i === idx ? { ...mm, fontStyle: style } : mm) })
                              }}
                            >
                              <option value="">Estilo</option>
                              {FONT_STYLE_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                            </Select>
                            <MarkingSuffixInput className="flex-1 min-w-0 self-stretch text-[11px]" value={m.suffix} onChange={suffix => patchPendingNew({ markings: (pendingNew.markings ?? []).map((mm, i) => i === idx ? { ...mm, suffix } : mm) })} />
                            <ColorPicker
                              className="w-full"
                              value={m.bgColor ? BG_COLOR_OPTIONS.find(o => o.value === m.bgColor)!.hex : null}
                              onChange={hex => {
                                const bgColor = hex ? BG_COLOR_OPTIONS.find(o => o.hex === hex)!.value : undefined
                                patchPendingNew({ markings: (pendingNew.markings ?? []).map((mm, i) => i === idx ? { ...mm, bgColor } : mm) })
                              }}
                              palette={BG_COLOR_OPTIONS.map(o => o.hex)}
                              autoColor="#e5e7eb"
                              autoLabel="Sem cor"
                            />
                          </div>
                        </div>
                      ))}
                      <div className="flex gap-1.5">
                        <div className="relative flex-1">
                          <Input
                            id="ld-markingInput"
                            size="sm"
                            className="w-full md:pr-10"
                            placeholder="Nova marcação…"
                            value={markingDraft}
                            onChange={e => setMarkingDraft(e.target.value)}
                            onKeyDown={e => {
                              if (e.key !== 'Enter' || !markingDraft.trim()) return
                              if (addMarkingToPendingNew({ legendText: markingDraft.trim() })) setMarkingDraft('')
                            }}
                          />
                          <KeyHint k="k" />
                        </div>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            if (!markingDraft.trim()) return
                            if (addMarkingToPendingNew({ legendText: markingDraft.trim() })) setMarkingDraft('')
                          }}
                        >
                          <Icons.Plus className="w-3.5 h-3.5" />
                        </Button>
                      </div>
                      {markingQuickPicks.filter(q => !(pendingNew.markings ?? []).some(m => m.legendText === q.legendText)).length > 0 && (
                        <div className="space-y-1">
                          <p className="text-[10px] text-muted-foreground">Já usadas neste quadro:</p>
                          <div className="flex flex-col gap-1.5">
                            {markingQuickPicks
                              .filter(q => !(pendingNew.markings ?? []).some(m => m.legendText === q.legendText))
                              .map(q => (
                                <button
                                  key={q.legendText}
                                  type="button"
                                  title={q.legendText}
                                  onClick={() => addMarkingToPendingNew(q)}
                                  className="w-full truncate text-left text-xs px-3 py-2 rounded-md border border-border bg-accent text-accent-foreground hover:bg-accent/70 transition-colors"
                                >
                                  {q.legendText}
                                </button>
                              ))}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                </>
              ) : focused ? (
                <>
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-semibold flex items-center gap-1.5">
                      <Icons.Timer className="w-3.5 h-3.5 text-muted-foreground" />
                      {routeLabel(focused.routeId)}
                    </h3>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        title={deletedIds.has(focused.id) ? 'Restaurar' : 'Excluir'}
                        onClick={toggleDeleteSelected}
                        className="p-1 rounded hover:bg-destructive/10 text-muted-foreground hover:text-destructive"
                      >
                        {deletedIds.has(focused.id) ? <Icons.Undo2 className="w-4 h-4" /> : <Icons.Trash2 className="w-4 h-4" />}
                      </button>
                      <button
                        type="button"
                        title="Fechar"
                        onClick={closeFocused}
                        className="p-1 rounded hover:bg-accent text-muted-foreground hover:text-accent-foreground"
                      >
                        <Icons.X className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  <form onSubmit={e => e.preventDefault()} className="space-y-4">
                    <div className="space-y-1.5">
                      <label className="text-[10px] text-muted-foreground uppercase tracking-wide">Partida</label>
                      <div className="relative">
                        <Input
                          key={focused.id}
                          id="ld-departureMinutes"
                          size="sm"
                          className="w-full md:pr-10"
                          defaultValue={minutesToHHMM(focused.departureMinutes)}
                          onBlur={e => {
                            const m = hhmmToMinutes(e.target.value)
                            if (m != null) patchDeparture(focused.id, { departureMinutes: m })
                            else e.target.value = minutesToHHMM(focused.departureMinutes)
                          }}
                        />
                        <KeyHint k="l" />
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-[10px] text-muted-foreground uppercase tracking-wide">Veículo requerido</label>
                      <Select
                        id="ld-requiredVehicleType"
                        size="sm"
                        keybind="x"
                        value={focused.requiredVehicleType ?? ''}
                        onChange={e => patchDeparture(focused.id, { requiredVehicleType: (e.target.value || undefined) as VehicleType | undefined })}
                      >
                        <option value="">Padrão da linha</option>
                        {(Object.keys(VEHICLE_LABELS) as VehicleType[]).map(v => <option key={v} value={v}>{VEHICLE_LABELS[v]}</option>)}
                      </Select>
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-[10px] text-muted-foreground uppercase tracking-wide">Perfil de embarque</label>
                      <Select
                        id="ld-stopPattern"
                        size="sm"
                        keybind="s"
                        value={focused.stopPattern}
                        onChange={e => patchDeparture(focused.id, { stopPattern: e.target.value as StopPattern })}
                      >
                        {STOP_PATTERN_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                      </Select>
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-[10px] text-muted-foreground uppercase tracking-wide">Observações</label>
                      <div className="relative">
                        <textarea
                          id="ld-notes"
                          rows={2}
                          value={focused.notes ?? ''}
                          onChange={e => patchDeparture(focused.id, { notes: e.target.value })}
                          className={cn(inputBaseCls, 'w-full resize-none md:pr-10')}
                        />
                        <KeyHint k="a" className="top-3 -translate-y-0" />
                      </div>
                    </div>
                  </form>

                  <div className="space-y-1.5">
                    <label className="text-[10px] text-muted-foreground uppercase tracking-wide">Marcações</label>
                    <div className="space-y-1.5">
                      {(focused.markings ?? []).map((m, idx) => {
                        const others = countOtherDeparturesWith(renameOrigin?.idx === idx ? renameOrigin.text : m.legendText)
                        return (
                        <div key={idx} className="border border-border rounded-md p-1.5 space-y-1.5">
                          <div className="flex items-start gap-1.5">
                            <textarea
                              rows={2}
                              value={m.legendText}
                              onFocus={() => setRenameOrigin({ idx, text: m.legendText })}
                              onBlur={() => {
                                const text = m.legendText.trim()
                                if (renameOrigin?.idx === idx && renameOrigin.text && text && text !== renameOrigin.text) {
                                  replicateMarking(renameOrigin.text, { ...m, legendText: text })
                                }
                                setRenameOrigin(null)
                              }}
                              onChange={e => patchDeparture(focused.id, { markings: (focused.markings ?? []).map((mm, i) => i === idx ? { ...mm, legendText: e.target.value } : mm) })}
                              className="flex-1 text-xs rounded px-1.5 py-1 resize-none border border-input bg-input-bg focus:outline-none focus:ring-1 focus:ring-ring"
                            />
                            <button
                              type="button"
                              onClick={() => patchDeparture(focused.id, { markings: (focused.markings ?? []).filter((_, i) => i !== idx) })}
                              className="p-1 rounded hover:bg-destructive/10 text-muted-foreground hover:text-destructive"
                            >
                              <Icons.X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                          <div className="flex flex-wrap items-center gap-2 mt-2 mb-1">
                            <Select
                              size="sm"
                              className="text-[11px] w-30"
                              value={m.fontStyle ?? ''}
                              onChange={e => {
                                const style = (e.target.value || undefined) as TripMarkingFontStyle | undefined
                                replicateMarking(m.legendText, { ...m, fontStyle: style })
                              }}
                            >
                              <option value="">Estilo</option>
                              {FONT_STYLE_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                            </Select>
                            <MarkingSuffixInput className="flex-1 min-w-0 self-stretch text-[11px]" value={m.suffix} onChange={suffix => replicateMarking(m.legendText, { ...m, suffix })} />
                            <ColorPicker
                              className="w-full"
                              value={m.bgColor ? BG_COLOR_OPTIONS.find(o => o.value === m.bgColor)!.hex : null}
                              onChange={hex => {
                                const bgColor = hex ? BG_COLOR_OPTIONS.find(o => o.hex === hex)!.value : undefined
                                replicateMarking(m.legendText, { ...m, bgColor })
                              }}
                              palette={BG_COLOR_OPTIONS.map(o => o.hex)}
                              autoColor="#e5e7eb"
                              autoLabel="Sem cor"
                            />
                          </div>
                          {others > 0 && (
                            <p className="text-[10px] text-muted-foreground" title="Estilo, sufixo e texto são replicados em todas as partidas com esta marcação">
                              também em {others} partida{others === 1 ? '' : 's'}
                            </p>
                          )}
                        </div>
                        )
                      })}
                      <div className="flex gap-1.5">
                        <div className="relative flex-1">
                          <Input
                            id="ld-markingInput"
                            size="sm"
                            className="w-full md:pr-10"
                            placeholder="Nova marcação…"
                            value={markingDraft}
                            onChange={e => setMarkingDraft(e.target.value)}
                            onKeyDown={e => {
                              if (e.key !== 'Enter' || !markingDraft.trim()) return
                              if (addMarkingToFocused({ legendText: markingDraft.trim() })) setMarkingDraft('')
                            }}
                          />
                          <KeyHint k="k" />
                        </div>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            if (!markingDraft.trim()) return
                            if (addMarkingToFocused({ legendText: markingDraft.trim() })) setMarkingDraft('')
                          }}
                        >
                          <Icons.Plus className="w-3.5 h-3.5" />
                        </Button>
                      </div>
                      {markingQuickPicks.filter(q => !(focused.markings ?? []).some(m => m.legendText === q.legendText)).length > 0 && (
                        <div className="space-y-1">
                          <p className="text-[10px] text-muted-foreground">Já usadas neste quadro:</p>
                          <div className="flex flex-col gap-1.5">
                            {markingQuickPicks
                              .filter(q => !(focused.markings ?? []).some(m => m.legendText === q.legendText))
                              .map(q => (
                                <button
                                  key={q.legendText}
                                  type="button"
                                  title={q.legendText}
                                  onClick={() => addMarkingToFocused(q)}
                                  className="w-full truncate text-left text-xs px-3 py-2 rounded-md border border-border bg-accent text-accent-foreground hover:bg-accent/70 transition-colors"
                                >
                                  {q.legendText}
                                </button>
                              ))}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                </>
              ) : (
                <p className="text-xs text-muted-foreground">
                  Selecione uma partida na grade — clique ou use ctrl+setas.
                </p>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  )
}
