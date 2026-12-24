'use client'

import { useState, useMemo, useCallback, useEffect, useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import { apiFetch } from '@/lib/auth'
import { useConfirm } from '@/lib/confirm-context'
import { useToast } from '@/lib/toast-context'
import { useUndoHistory } from '@/lib/use-undo-history'
import { extractError } from '@/lib/utils'
import { buildLineFreqIndex } from '../views/line-freq.view'
import { useDeltaGroups } from './useDeltaGroups'
import type { PendingAddEntry, PendingAddTrip, PendingAddDeadrun, PendingAddInterval } from '../components/AddTripModal'
import type { IntervalType } from '../components/AddIntervalModal'
import type { VehiclePlanGanttData, TripConstraints, GanttBlock, GanttBlockDeadrun, GanttBlockInterval, VehicleType } from '../views/vehicles.view'
import { findOsoPropagation, type OsoAttributePatch, type OsoPropagationLine } from '../oso-attribute-sync-logic'
import { resolveCycleWindow, standDecision, type StandRule, type TripMarking, type Trip } from '@nyx/schemas'
import { createVehiclesActionSpec, canAddAccess, canAddReturn, nextTripOf } from '../views/vehicles.actions'
import type { Selection, RowHintEntry } from '../engine/gantt.types'
import { getTravelTime } from '../travel-time'
import { loadStandRule } from '../stand-rule'

// minutes between a trip and the deadrun next to it — the import's, the solver's and the editor's
const DEADRUN_GAP = 1

function buildFakeAccessReturn(a: PendingAddTrip): GanttBlockDeadrun[] {
  const result: GanttBlockDeadrun[] = []
  if (a.access) {
    result.push({
      id:                    `${a._tempId}:access`,
      type:                  'ACCESS',
      originLocalityId:      a.access.localityId,
      destinationLocalityId: a.originLocality.id,
      originLocality:        { id: a.access.localityId, name: '' },
      destinationLocality:   a.originLocality,
      departureMinutes:      a.departureMinutes - a.access.travelMinutes - 1,
      arrivalMinutes:        a.departureMinutes - 1,
    })
  }
  if (a.return) {
    result.push({
      id:                    `${a._tempId}:return`,
      type:                  'RETURN',
      originLocalityId:      a.destinationLocality.id,
      destinationLocalityId: a.return.localityId,
      originLocality:        a.destinationLocality,
      destinationLocality:   { id: a.return.localityId, name: '' },
      departureMinutes:      a.arrivalMinutes + 1,
      arrivalMinutes:        a.arrivalMinutes + a.return.travelMinutes + 1,
    })
  }
  return result
}

// A BlockInterval has no FK to the trip it belongs to — the link is positional
// (nearest preceding productive trip in the block's chronological sequence).
// Mirrors apps/api/.../vehicle-plan/block-interval.utils.ts on the backend.
// See docs/proposal/vehicle-plan-block-intervals.md §2.2/§7.1.
export function findAnchoredBreakIds(block: GanttBlock, tripIds: string[]): string[] {
  if (tripIds.length === 0 || block.blockIntervals.length === 0) return []
  const tripIdSet = new Set(tripIds)
  const sortedTrips = [...block.blockTrips].sort((a, b) => a.trip.departureMinutes - b.trip.departureMinutes)

  const anchored: string[] = []
  for (const bi of block.blockIntervals) {
    let anchorTripId: string | null = null
    for (const bt of sortedTrips) {
      if (bt.trip.arrivalMinutes <= bi.departureMinutes) anchorTripId = bt.trip.id
      else break
    }
    if (anchorTripId && tripIdSet.has(anchorTripId)) anchored.push(bi.id)
  }
  return anchored
}

// A BlockDeadrun has no FK to the trip(s) it's anchored to either — like above, but
// the rule differs per type: ACCESS anchors to the block's first trip (by sequence —
// block.blockTrips arrives sequence-ordered from /gantt-data), RETURN to its last,
// DISPLACEMENT to the nearest preceding trip (same rule as breaks). Mirrors
// apps/api/.../vehicle-plan/block-deadrun.utils.ts. See docs/proposal/
// plan_trip_deadrun_conversion_v1.md.
export function findAnchoredDeadrunIds(block: GanttBlock, tripIds: string[]): string[] {
  if (tripIds.length === 0 || block.blockDeadruns.length === 0 || block.blockTrips.length === 0) return []
  const tripIdSet   = new Set(tripIds)
  const firstTripId = block.blockTrips[0].trip.id
  const lastTripId  = block.blockTrips[block.blockTrips.length - 1].trip.id
  const sortedTrips  = [...block.blockTrips].sort((a, b) => a.trip.departureMinutes - b.trip.departureMinutes)

  const anchored: string[] = []
  for (const dr of block.blockDeadruns) {
    if (dr.type === 'ACCESS') {
      if (tripIdSet.has(firstTripId)) anchored.push(dr.id)
      continue
    }
    if (dr.type === 'RETURN') {
      if (tripIdSet.has(lastTripId)) anchored.push(dr.id)
      continue
    }
    let anchorTripId: string | null = null
    for (const bt of sortedTrips) {
      if (bt.trip.arrivalMinutes <= dr.departureMinutes) anchorTripId = bt.trip.id
      else break
    }
    if (anchorTripId && tripIdSet.has(anchorTripId)) anchored.push(dr.id)
  }
  return anchored
}

// docs/proposal/plan_vehicle_plan_block_filter_v1.md — matches on the block's
// own service window: 'start' is its first productive trip's departure, 'end'
// its last productive trip's arrival (deadruns/breaks never enter it). Not
// "does any trip match" — a block runs trips all day, so that reading matched
// almost every block and never actually narrowed anything down.
// minutes null = no time criterion; issuesOnly = only blocks with VehicleBlock.issues
// branchId: only that empresa's blocks (null: any; UNASSIGNED_BRANCH: blocks with no empresa); depotId: same, for the depot
// fit: only blocks with no productive trip overlapping [start, end] — where a selection could be
// slotted in ("Filtrar encaixes"); deadruns/breaks never count
export const UNASSIGNED_BRANCH = 'none'

export type BlockFilter = { field: 'start' | 'end'; relation: 'after' | 'before'; minutes: number | null; issuesOnly: boolean; branchId: string | null; depotId: string | null; fit: { start: number; end: number } | null }

function blockMatchesFilter(block: GanttBlock, filter: BlockFilter): boolean {
  if (filter.issuesOnly && !block.hasIssues) return false
  if (filter.branchId && (block.branchId ?? UNASSIGNED_BRANCH) !== filter.branchId) return false
  if (filter.depotId && block.depotId !== filter.depotId) return false
  if (filter.fit && block.blockTrips.some(bt => bt.trip.departureMinutes < filter.fit!.end && bt.trip.arrivalMinutes > filter.fit!.start)) return false
  if (filter.minutes == null) return true
  const trips = block.blockTrips
  if (trips.length === 0) return false
  const value = filter.field === 'start'
    ? trips.reduce((min, bt) => Math.min(min, bt.trip.departureMinutes), Infinity)
    : trips.reduce((max, bt) => Math.max(max, bt.trip.arrivalMinutes), -Infinity)
  return filter.relation === 'after' ? value > filter.minutes : value < filter.minutes
}

function findBlockForSegId(blocks: GanttBlock[], segId: string): GanttBlock | undefined {
  if (segId.endsWith(':dr')) {
    const drId = segId.slice(0, -3)
    return blocks.find(b => b.blockDeadruns.some(dr => dr.id === drId))
  }
  if (segId.endsWith(':bk')) {
    const bkId = segId.slice(0, -3)
    return blocks.find(b => b.blockIntervals.some(bi => bi.id === bkId))
  }
  return blocks.find(b => b.blockTrips.some(bt => bt.id === segId))
}

export type DepotModal  = { kind: 'access' | 'return'; blockTripId: string; blockId: string }
export type AddIntervalModalState = { afterMinutes: number; blockId: string }
export type StopPattern = Trip['stopPattern']
// requiredVehicleType is only ever staged by "Atualizar da OSO" — the Gantt has no editor for it
export type TripPatch   = { departureMinutes?: number; arrivalMinutes?: number; constraints?: TripConstraints | null; markings?: TripMarking[] | null; notes?: string | null; stopPattern?: StopPattern; requiredVehicleType?: VehicleType | null; bundleId?: string | null }
// origin/destination only via "Modificar depósito" — both the id (sent to apply-diff) and the
// {id, name} ref (rendered) are set together, so spreading the patch onto the deadrun keeps them in sync
export type DeadrunPatch = {
  departureMinutes?: number; arrivalMinutes?: number
  originLocalityId?: string; originLocality?: { id: string; name: string }
  destinationLocalityId?: string; destinationLocality?: { id: string; name: string }
  bundleId?: string | null
}
type BlockPatch = { depotId: string; depot: { id: string; name: string } }

// Replaces a deadrun patch's timing while keeping any locality / group change already staged —
// null when nothing is left to patch.
function withDeadrunTiming(prev: DeadrunPatch | undefined, timing: DeadrunPatch): DeadrunPatch | null {
  const { departureMinutes: _dep, arrivalMinutes: _arr, ...localities } = prev ?? {}
  const patch = { ...localities, ...timing }
  return Object.keys(patch).length ? patch : null
}
type IntervalPatch = { departureMinutes?: number; arrivalMinutes?: number; bundleId?: string | null }

// same as withDeadrunTiming, keeping a staged group change
function withIntervalTiming(prev: IntervalPatch | undefined, timing: IntervalPatch): IntervalPatch | null {
  const { departureMinutes: _dep, arrivalMinutes: _arr, ...rest } = prev ?? {}
  const patch = { ...rest, ...timing }
  return Object.keys(patch).length ? patch : null
}
type PendingMove = { blockTripIds: string[]; breakIds: string[]; deadrunIds: string[]; fromBlockId: string; toBlockId: string }

// Moves are applied against the server snapshot (both in mergedPlottedData and in
// applyDiff), so fromBlockId must be the block each item lives in *on the server*,
// not the block it's currently displayed in. Re-moving items an earlier pending move
// already relocated keeps their original origin and pulls only those items out of
// that move (the rest of it stays). Items returning to their origin need no move.
function rebasePendingMoves(
  prev: PendingMove[], sourceBlockId: string, toBlockId: string,
  tripIds: string[], breakIds: string[], deadrunIds: string[],
): PendingMove[] {
  const originOf = (id: string, key: 'blockTripIds' | 'breakIds' | 'deadrunIds') =>
    prev.find(m => m[key].includes(id))?.fromBlockId ?? sourceBlockId

  const tripSet = new Set(tripIds), breakSet = new Set(breakIds), deadrunSet = new Set(deadrunIds)
  const next = prev
    .map(m => ({
      ...m,
      blockTripIds: m.blockTripIds.filter(id => !tripSet.has(id)),
      breakIds:     m.breakIds.filter(id => !breakSet.has(id)),
      deadrunIds:   m.deadrunIds.filter(id => !deadrunSet.has(id)),
    }))
    .filter(m => m.blockTripIds.length > 0)

  const groups = new Map<string, { trips: string[]; breaks: string[]; deadruns: string[] }>()
  const group  = (from: string) => {
    if (!groups.has(from)) groups.set(from, { trips: [], breaks: [], deadruns: [] })
    return groups.get(from)!
  }
  for (const id of tripIds)    group(originOf(id, 'blockTripIds')).trips.push(id)
  for (const id of breakIds)   group(originOf(id, 'breakIds')).breaks.push(id)
  for (const id of deadrunIds) group(originOf(id, 'deadrunIds')).deadruns.push(id)

  for (const [fromBlockId, g] of groups) {
    if (fromBlockId === toBlockId || g.trips.length === 0) continue
    next.push({ blockTripIds: g.trips, breakIds: g.breaks, deadrunIds: g.deadruns, fromBlockId, toBlockId })
  }
  return next
}
export type PendingLineSchedulePin = { lineId: string; lineScheduleId: string }

interface UseGanttEditorParams {
  id:           string
  // canEditGantt gates punctual Gantt edits (trip/deadrun/interval add-move-delete,
  // markings, constraints, timing, headway distribute, save/discard) — allowed on
  // DRAFT and ACTIVE plans. canEditStructural gates bulk/structural flows (Ajustar
  // Ciclo, Finalizar Plano) — DRAFT-only, mirrors the "Gerar" menu's own gate in
  // page.tsx.
  canEditGantt:      boolean
  canEditStructural: boolean
  // Only used to flag the Salvar confirmation with a "Plano Ativo" badge — punctual
  // edits on an ACTIVE plan take effect immediately on operação corrente, with no
  // DRAFT review step in between.
  isActivePlan: boolean
  // opens BlockFilterBar (its open state lives in page.tsx) — "Filtrar encaixes" sets a filter
  onOpenBlockFilter: () => void
  ganttData:    VehiclePlanGanttData | undefined
  refetchGantt: () => Promise<{ data?: VehiclePlanGanttData }>
  setIsPending: (v: boolean) => void
}

export function useGanttEditor({ id, canEditGantt, canEditStructural, isActivePlan, onOpenBlockFilter, ganttData, refetchGantt, setIsPending }: UseGanttEditorParams) {
  const { toast } = useToast()
  const confirm    = useConfirm()

  const [selection,             setSelection]             = useState<Selection | null>(null)
  const [depotModal,            setDepotModal]            = useState<DepotModal | null>(null)
  const [addIntervalModal,      setAddIntervalModal]      = useState<AddIntervalModalState | null>(null)
  const [tripDetailsModalTripIds, setTripDetailsModalTripIds] = useState<string[] | null>(null)
  // the trip group whose crew members are being edited (BundleCrewModal)
  const [bundleCrewId, setBundleCrewId] = useState<string | null>(null)
  const [moveTargetBlockId,     setMoveTargetBlockId]     = useState<string | null>(null)
  const [pendingMoves,          setPendingMoves]          = useState<PendingMove[]>([])
  const [pendingChanges,        setPendingChanges]        = useState<Map<string, TripPatch>>(new Map())
  const [pendingDeadrunChanges, setPendingDeadrunChanges] = useState<Map<string, DeadrunPatch>>(new Map())
  const [pendingIntervalChanges,setPendingIntervalChanges]= useState<Map<string, IntervalPatch>>(new Map())
  const [pendingAdds,           setPendingAdds]           = useState<PendingAddEntry[]>([])
  const [pendingDeletes,        setPendingDeletes]        = useState<Set<string>>(new Set())
  const [pendingDeadrunDeletes, setPendingDeadrunDeletes] = useState<Set<string>>(new Set())
  const [pendingIntervalDeletes,setPendingIntervalDeletes]= useState<Set<string>>(new Set())
  // Block-level changes ("Modificar depósito"), keyed by real or 'pending:<tempId>' block id
  const [pendingBlockChanges,   setPendingBlockChanges]   = useState<Map<string, BlockPatch>>(new Map())
  // Empty blocks created via "Novo bloco" (q+w+n) — pure UI placeholders, keyed by
  // their own tempId rather than a trip's, so they render as an empty row before
  // anything is added into them. Never sent to apply-diff: a still-empty one on
  // Salvar simply has no pendingAdds entry referencing it and is dropped.
  const [pendingNewBlockIds,    setPendingNewBlockIds]    = useState<string[]>([])
  // Pins which LineSchedule version governs a line within this plan — set by
  // SwitchLineScheduleModal, with or without trip adds/deletes staged alongside it
  // (a link-only pin leaves the trips untouched), travels with
  // the rest of the diff on Salvar (see applyDiff's lineSchedulePins step) instead
  // of writing VehiclePlanLine immediately, so a Descartar never leaves the line
  // pinned to a schedule whose departures don't match what's actually persisted.
  const [pendingLineSchedulePin, setPendingLineSchedulePin] = useState<PendingLineSchedulePin | null>(null)
  // "Reordenar carros" (q+w+o) — renumbered server-side at the end of Salvar
  const [pendingRenumber,        setPendingRenumber]        = useState(false)
  // Values "Atualizar da OSO" staged into pendingChanges, per trip — so Salvar doesn't
  // offer to copy them back onto the OSO they came from (docs/proposal/
  // plan_oso_attribute_sync_v1.md). Bookkeeping only, not counted in pendingCount.
  const [osoSyncedValues,       setOsoSyncedValues]       = useState<Map<string, OsoAttributePatch>>(new Map())
  // Open while Salvar asks whether to copy stopPattern/markings edits onto the OSO
  const [osoSavePrompt,         setOsoSavePrompt]         = useState<{ lines: OsoPropagationLine[]; tripIds: string[] } | null>(null)
  const [editBarOpen,       setEditBarOpen]       = useState(false)
  const [focusedSegId,      setFocusedSegId]      = useState<string | null>(null)
  // Dedicated to Save (separate from the generic isPending, shared with the
  // solver) — the page uses isSaving to show a spinner overlay only while the
  // pending state is being persisted, without mixing with the Otimizar UI.
  const [isSaving,          setIsSaving]          = useState(false)

  // Default IntervalType for auto-detecting long internal gaps on Finalizar Plano
  // — see docs/proposal/plan_block_interval_autodetect_v1.md
  const { data: generalSettings } = useQuery<{ defaultIntervalTypeId?: string | null }>({
    queryKey: ['transit', 'settings', 'general'],
    queryFn:  async () => {
      const res = await apiFetch('/transit/settings/general')
      if (!res.ok) return {}
      return res.json()
    },
    staleTime: 300_000,
  })
  const { data: intervalTypes = [] } = useQuery<IntervalType[]>({
    queryKey: ['transit', 'interval-type', 'all'],
    queryFn:  async () => {
      const res = await apiFetch('/transit/interval-type?pageSize=999')
      if (!res.ok) return []
      const json = await res.json()
      return json.data ?? []
    },
    staleTime: 60_000,
  })

  // ── trip-sequence selection (shift+pagedown/pageup) — anchor + current focus
  // form a range over allTrips filtered by line + direction (same traversal as plain
  // pagedown), crossing blocks freely. Independent of `selection`, which only
  // forms a range within the same row/block — see discussion in docs/TODO.md.
  const [tripSeqAnchor, setTripSeqAnchor] = useState<string | null>(null)

  // Lines selection for display — checked lines are plotted immediately
  const [selectedLineIds, setSelectedLineIds] = useState<Set<string>>(new Set())

  // Block filter by schedule (docs/proposal/plan_vehicle_plan_block_filter_v1.md)
  // — UI-only, resets on reload/plan change, never persisted. A pin keeps its block
  // on the board past both the filter bar and the line filter (Linhas panel). Pins
  // survive *clearing* the filter criteria while the bar stays open (so a refined
  // search keeps what you'd already marked); closing the bar drops only the pins
  // that were there for the bar — those holding a block off the selected lines stay
  // until unpinned or the page is left.
  const [blockFilter,    setBlockFilterState] = useState<BlockFilter | null>(null)
  const [pinnedBlockIds, setPinnedBlockIds] = useState<Set<string>>(new Set())

  function togglePinnedBlock(blockId: string) {
    setPinnedBlockIds(prev => {
      const next = new Set(prev)
      if (next.has(blockId)) next.delete(blockId)
      else next.add(blockId)
      return next
    })
  }

  const onSelectedLines = (block: GanttBlock) => block.blockTrips.some(bt => selectedLineIds.has(bt.trip.route.line.id))

  function clearFilterPins() {
    setPinnedBlockIds(prev => {
      const next = new Set([...prev].filter(id => {
        const block = ganttData?.blocks.find(b => b.id === id)
        return !!block && !onSelectedLines(block)
      }))
      return next.size === prev.size ? prev : next
    })
  }

  // Filtered data: only blocks that have at least one productive trip from a selected line,
  // plus the pinned ones
  const plottedData = useMemo<VehiclePlanGanttData | null>(() => {
    if (!ganttData) return null
    return {
      ...ganttData,
      blocks: ganttData.blocks.filter(b =>
        pinnedBlockIds.has(b.id) || b.blockTrips.some(bt => selectedLineIds.has(bt.trip.route.line.id))
      ),
    }
  }, [ganttData, selectedLineIds, pinnedBlockIds])

  // Merges pending local overrides and additions into the plotted data before rendering
  const mergedPlottedData = useMemo<VehiclePlanGanttData | null>(() => {
    if (!plottedData) return null
    if (pendingChanges.size === 0 && pendingDeadrunChanges.size === 0 && pendingIntervalChanges.size === 0 && pendingAdds.length === 0 && pendingDeletes.size === 0 && pendingDeadrunDeletes.size === 0 && pendingIntervalDeletes.size === 0 && pendingMoves.length === 0 && pendingNewBlockIds.length === 0 && pendingBlockChanges.size === 0) return plottedData

    const maxBlockNumber = plottedData.blocks.reduce((max, b) => Math.max(max, b.blockNumber), 0)
    let extraBlockCount  = 0

    const blocks = plottedData.blocks.map(b => {
      const addTrips    = pendingAdds.filter((a): a is PendingAddTrip     => a._kind === 'trip'    && a.blockId === b.id)
      const addDeadruns = pendingAdds.filter((a): a is PendingAddDeadrun  => a._kind === 'deadrun' && a.blockId === b.id)
      const addBreaks   = pendingAdds.filter((a): a is PendingAddInterval => a._kind === 'break'   && a.blockId === b.id)
      return {
        ...b,
        blockTrips: [
          ...b.blockTrips.filter(bt => !pendingDeletes.has(bt.trip.id)).map(bt => {
            const patch = pendingChanges.get(bt.trip.id)
            if (!patch) return bt
            return { ...bt, trip: { ...bt.trip, ...patch } }
          }),
          ...addTrips.map(a => ({
            id:       a._tempId,
            sequence: 99,
            trip: {
              id:               `${a._tempId}:trip`,
              routeId:          a.routeId,
              departureMinutes: a.departureMinutes,
              arrivalMinutes:   a.arrivalMinutes,
              constraints:      null,
              markings:         null,
              notes:            null,
              stopPattern:      a.stopPattern ?? 'LOCAL',
              route: {
                direction:           a.direction,
                line:                { id: a.lineId, code: a.lineCode, name: a.lineName, metrics: a.lineMetrics },
                originLocality:      a.originLocality,
                destinationLocality: a.destinationLocality,
              },
            },
          })),
        ],
        blockDeadruns: [
          ...b.blockDeadruns.filter(dr => !pendingDeadrunDeletes.has(dr.id)).map(dr => {
            const patch = pendingDeadrunChanges.get(dr.id)
            if (!patch) return dr
            return { ...dr, ...patch }
          }),
          ...addDeadruns.map(a => ({
            id:                    a._tempId,
            type:                  (a.type ?? 'DISPLACEMENT') as GanttBlockDeadrun['type'],
            originLocalityId:      a.originLocality.id,
            destinationLocalityId: a.destinationLocality.id,
            originLocality:        a.originLocality,
            destinationLocality:   a.destinationLocality,
            departureMinutes:      a.departureMinutes,
            arrivalMinutes:        a.arrivalMinutes,
          })),
          ...addTrips.flatMap(buildFakeAccessReturn),
        ],
        blockIntervals: [
          ...b.blockIntervals.filter(bi => !pendingIntervalDeletes.has(bi.id)).map(bi => {
            const patch = pendingIntervalChanges.get(bi.id)
            if (!patch) return bi
            return { ...bi, ...patch }
          }),
          ...addBreaks.map(a => ({
            id:             a._tempId,
            intervalTypeId: a.intervalTypeId,
            intervalType: {
              id:         a.intervalTypeId,
              code:       a.intervalTypeCode,
              name:       a.intervalTypeName,
              isPaid:     a.isPaid,
              minMinutes: a.minMinutes,
              maxMinutes: a.maxMinutes,
            },
            departureMinutes: a.departureMinutes,
            arrivalMinutes:   a.arrivalMinutes,
          })),
        ],
      }
    })

    // Fake blocks for pending adds targeting a new block. blockId is either 'new'
    // (spawn a fresh block, keyed by its own tempId) or `pending:<key>` (join a
    // fake block created by an earlier 'new' add, or an empty block created via
    // handleCreateEmptyBlock — picked from the Bloco select). A `pending:<key>` group
    // is created on demand: the 'new' add that originally keyed it may have been moved
    // to another block, and its siblings must keep rendering (the server's
    // resolveBlockRef creates the block lazily from the key just the same).
    const firstBlock = plottedData.blocks[0]
    const fakeGroups = new Map<string, PendingAddEntry[]>()
    const fakeGroup  = (key: string) => {
      if (!fakeGroups.has(key)) fakeGroups.set(key, [])
      return fakeGroups.get(key)!
    }
    for (const blockId of pendingNewBlockIds) fakeGroup(blockId)
    for (const a of pendingAdds) {
      if (a.blockId === 'new') {
        fakeGroup(a._tempId).push(a)
      } else if (a.blockId.startsWith('pending:')) {
        fakeGroup(a.blockId.slice('pending:'.length)).push(a)
      }
    }

    const fakeBlocks: GanttBlock[] = Array.from(fakeGroups.entries()).map(([key, entries]) => {
      extraBlockCount++
      const addTrips    = entries.filter((a): a is PendingAddTrip     => a._kind === 'trip')
      const addDeadruns = entries.filter((a): a is PendingAddDeadrun  => a._kind === 'deadrun')
      const addBreaks   = entries.filter((a): a is PendingAddInterval => a._kind === 'break')
      return {
        id:          `pending:${key}`,
        blockNumber: maxBlockNumber + extraBlockCount,
        vehicleType: firstBlock?.vehicleType ?? '',
        branchId:    firstBlock?.branchId    ?? null,
        branch:      firstBlock?.branch      ?? null,
        depotId:     firstBlock?.depotId     ?? '',
        depot:       firstBlock?.depot       ?? { id: '', name: '' },
        constraints: null,
        summary:     null,
        blockTrips: addTrips.map(a => ({
          id:       a._tempId,
          sequence: 0,
          trip: {
            id:               `${a._tempId}:trip`,
            routeId:          a.routeId,
            departureMinutes: a.departureMinutes,
            arrivalMinutes:   a.arrivalMinutes,
            constraints:      null,
            markings:         null,
            notes:            null,
            stopPattern:      a.stopPattern ?? 'LOCAL',
            route: {
              direction:           a.direction,
              line:                { id: a.lineId, code: a.lineCode, name: a.lineName, metrics: a.lineMetrics },
              originLocality:      a.originLocality,
              destinationLocality: a.destinationLocality,
            },
          },
        })),
        blockDeadruns: [
          ...addDeadruns.map(a => ({
            id:                    a._tempId,
            type:                  (a.type ?? 'DISPLACEMENT') as GanttBlockDeadrun['type'],
            originLocalityId:      a.originLocality.id,
            destinationLocalityId: a.destinationLocality.id,
            originLocality:        a.originLocality,
            destinationLocality:   a.destinationLocality,
            departureMinutes:      a.departureMinutes,
            arrivalMinutes:        a.arrivalMinutes,
          })),
          ...addTrips.flatMap(buildFakeAccessReturn),
        ],
        blockIntervals: addBreaks.map(a => ({
          id:             a._tempId,
          intervalTypeId: a.intervalTypeId,
          intervalType: {
            id:         a.intervalTypeId,
            code:       a.intervalTypeCode,
            name:       a.intervalTypeName,
            isPaid:     a.isPaid,
            minMinutes: a.minMinutes,
            maxMinutes: a.maxMinutes,
          },
          departureMinutes: a.departureMinutes,
          arrivalMinutes:   a.arrivalMinutes,
        })),
      }
    })

    // Apply pending block moves. Runs over blocks + fakeBlocks together — a move's
    // toBlockId can point at a still-pending 'pending:<tempId>' fake block, so
    // fakeBlocks must be reachable here too or a move into an unsaved new block
    // silently loses the trip. fromBlockId is always the item's server-side origin
    // (see rebasePendingMoves).
    let allBlocks = [...blocks, ...fakeBlocks]

    if (pendingMoves.length > 0) {
      const blockMap          = new Map(allBlocks.map(b => [b.id, b]))
      const awayByBlock       = new Map<string, Set<string>>()
      const awayBreaksByBlock = new Map<string, Set<string>>()
      const awayDeadrunsByBlock = new Map<string, Set<string>>()
      for (const move of pendingMoves) {
        if (!awayByBlock.has(move.fromBlockId)) awayByBlock.set(move.fromBlockId, new Set())
        for (const id of move.blockTripIds) awayByBlock.get(move.fromBlockId)!.add(id)
        if (!awayBreaksByBlock.has(move.fromBlockId)) awayBreaksByBlock.set(move.fromBlockId, new Set())
        for (const id of move.breakIds) awayBreaksByBlock.get(move.fromBlockId)!.add(id)
        if (!awayDeadrunsByBlock.has(move.fromBlockId)) awayDeadrunsByBlock.set(move.fromBlockId, new Set())
        for (const id of move.deadrunIds) awayDeadrunsByBlock.get(move.fromBlockId)!.add(id)
      }
      allBlocks = allBlocks.map(block => {
        const awayIds      = awayByBlock.get(block.id) ?? new Set<string>()
        const awayBreakIds = awayBreaksByBlock.get(block.id) ?? new Set<string>()
        const awayDeadrunIds = awayDeadrunsByBlock.get(block.id) ?? new Set<string>()
        const movedIn = pendingMoves
          .filter(m => m.toBlockId === block.id)
          .flatMap(m => {
            const fromBlock = blockMap.get(m.fromBlockId)
            if (!fromBlock) return []
            return m.blockTripIds
              .map(id => fromBlock.blockTrips.find(bt => bt.id === id))
              .filter((bt): bt is NonNullable<typeof bt> => bt != null)
          })
        const movedInBreaks = pendingMoves
          .filter(m => m.toBlockId === block.id)
          .flatMap(m => {
            const fromBlock = blockMap.get(m.fromBlockId)
            if (!fromBlock) return []
            return m.breakIds
              .map(id => fromBlock.blockIntervals.find(bi => bi.id === id))
              .filter((bi): bi is NonNullable<typeof bi> => bi != null)
          })
        const movedInDeadruns = pendingMoves
          .filter(m => m.toBlockId === block.id)
          .flatMap(m => {
            const fromBlock = blockMap.get(m.fromBlockId)
            if (!fromBlock) return []
            return m.deadrunIds
              .map(id => fromBlock.blockDeadruns.find(dr => dr.id === id))
              .filter((dr): dr is NonNullable<typeof dr> => dr != null)
          })
        return {
          ...block,
          blockTrips:     [...block.blockTrips.filter(bt => !awayIds.has(bt.id)), ...movedIn],
          blockIntervals: [...block.blockIntervals.filter(bi => !awayBreakIds.has(bi.id)), ...movedInBreaks],
          blockDeadruns:  [...block.blockDeadruns.filter(dr => !awayDeadrunIds.has(dr.id)), ...movedInDeadruns],
        }
      })
    }

    // A block with no trips left will already be deleted by the server on Save
    // (removeTripsFromPlan deletes the VehicleBlock once blockTrips hits zero) —
    // hide it from the merged view now so it doesn't linger as a "ghost" row until then.
    // Exception: blocks freshly created via handleCreateEmptyBlock are *meant* to
    // start empty — they haven't lost trips, they never had any yet.
    const freshEmptyBlockIds = new Set(pendingNewBlockIds.map(bid => `pending:${bid}`))
    const visibleBlocks = allBlocks
      .filter(b => b.blockTrips.length > 0 || freshEmptyBlockIds.has(b.id))
      .map(b => {
        const patch = pendingBlockChanges.get(b.id)
        return patch ? { ...b, ...patch } : b
      })

    return { ...plottedData, blocks: visibleBlocks }
  }, [plottedData, pendingChanges, pendingDeadrunChanges, pendingIntervalChanges, pendingAdds, pendingDeletes, pendingDeadrunDeletes, pendingIntervalDeletes, pendingMoves, pendingNewBlockIds, pendingBlockChanges])

  // Sorted productive trips across all blocks — used by PageDown/PageUp same-direction nav
  const allTrips = useMemo(() => {
    if (!mergedPlottedData) return [] as Array<{ segId: string; dep: number; direction: string; lineId: string }>
    return mergedPlottedData.blocks.flatMap(block =>
      block.blockTrips.map(bt => ({
        segId:     bt.id,
        dep:       bt.trip.departureMinutes,
        direction: bt.trip.route.direction,
        lineId:    bt.trip.route.line.id,
      }))
    ).sort((a, b) => a.dep - b.dep)
  }, [mergedPlottedData])

  // Flat per-block item lists for keyboard navigation (trips + deadruns by dep)
  const navBlocks = useMemo(() => {
    if (!mergedPlottedData) return [] as Array<Array<{ segId: string; dep: number }>>
    return mergedPlottedData.blocks.map(block => [
      ...block.blockTrips.map(bt     => ({ segId: bt.id,           dep: bt.trip.departureMinutes })),
      ...block.blockDeadruns.map(dr  => ({ segId: `${dr.id}:dr`,   dep: dr.departureMinutes })),
      ...block.blockIntervals.map(bi => ({ segId: `${bi.id}:bk`,   dep: bi.departureMinutes })),
    ].sort((a, b) => a.dep - b.dep))
  }, [mergedPlottedData])

  // visibleBlockIds = null means "no filter, everything visible". When a filter
  // is active, it's the set of blocks that matched ∪ pinned blocks — see
  // docs/proposal/plan_vehicle_plan_block_filter_v1.md §2. filterMatchCount is
  // the match-only count (excludes pins), shown as "N blocos" on BlockFilterBar.
  const { visibleBlockIds, filterMatchCount } = useMemo(() => {
    if (!mergedPlottedData || !blockFilter) return { visibleBlockIds: null as Set<string> | null, filterMatchCount: 0 }
    const matched = new Set<string>()
    for (const block of mergedPlottedData.blocks) {
      if (blockMatchesFilter(block, blockFilter)) matched.add(block.id)
    }
    const visible = new Set(matched)
    for (const id of pinnedBlockIds) visible.add(id)
    return { visibleBlockIds: visible, filterMatchCount: matched.size }
  }, [mergedPlottedData, blockFilter, pinnedBlockIds])

  // Navigation-only view of navBlocks, restricted to visible blocks — kept
  // separate from navBlocks itself, which stays over the full block set (the
  // focus recovery below uses it to find where a hidden focus was). Same
  // reference as navBlocks when no filter is active (§4 of the proposal doc).
  const visibleNavBlocks = useMemo(() => {
    // visibleBlockIds is null exactly when there's no active filter — same
    // condition, no need to also check blockFilter here.
    if (!mergedPlottedData || !visibleBlockIds) return navBlocks
    return mergedPlottedData.blocks
      .map((block, i) => visibleBlockIds.has(block.id) ? navBlocks[i] : null)
      .filter((row): row is NonNullable<typeof row> => row != null)
  }, [mergedPlottedData, visibleBlockIds, navBlocks])

  // Same restriction as visibleNavBlocks, but over allTrips (PageUp/PageDown
  // same-direction nav) — without this, PageUp/PageDown can walk focus straight
  // into a block hidden by the filter (allTrips ignores it entirely), leaving
  // it "stuck" the next time ↑/↓ tries to find that segId in visibleNavBlocks.
  const visibleAllTrips = useMemo(() => {
    if (!mergedPlottedData || !visibleBlockIds) return allTrips
    return mergedPlottedData.blocks
      .filter(block => visibleBlockIds.has(block.id))
      .flatMap(block => block.blockTrips.map(bt => ({
        segId:     bt.id,
        dep:       bt.trip.departureMinutes,
        direction: bt.trip.route.direction,
        lineId:    bt.trip.route.line.id,
      })))
      .sort((a, b) => a.dep - b.dep)
  }, [mergedPlottedData, visibleBlockIds, allTrips])

  // Activating the filter (null → non-null) auto-pins the block owning the
  // current selection/focus, so turning it on never yanks away what's
  // currently in view without explanation — RESPOSTA in the proposal doc §6.
  // Pinned in the same update as the filter, so the focus recovery below never
  // sees that block hidden for a render.
  function setBlockFilter(next: BlockFilter | null) {
    if (next && !blockFilter && mergedPlottedData) {
      const anchorSegId = selection
        ? (selection.type === 'trip' ? selection.segment.id : selection.from.id)
        : focusedSegId
      const owner = anchorSegId ? findBlockForSegId(mergedPlottedData.blocks, anchorSegId) : undefined
      if (owner) setPinnedBlockIds(prev => prev.has(owner.id) ? prev : new Set(prev).add(owner.id))
    }
    setBlockFilterState(next)
  }

  // "Filtrar encaixes" — the blocks free over the trips' span (first departure → last arrival),
  // on top of the other criteria. The trips' own block never matches (it holds them) but stays
  // pinned, so the selection can be moved straight to a block found.
  function handleFilterFit(tripIds: string[]) {
    if (!mergedPlottedData) return
    const ids = new Set(tripIds)
    const owned = mergedPlottedData.blocks.flatMap(b => b.blockTrips.filter(bt => ids.has(bt.trip.id)).map(bt => ({ blockId: b.id, trip: bt.trip })))
    if (!owned.length) return
    const fit = {
      start: Math.min(...owned.map(o => o.trip.departureMinutes)),
      end:   Math.max(...owned.map(o => o.trip.arrivalMinutes)),
    }
    setPinnedBlockIds(prev => owned.every(o => prev.has(o.blockId)) ? prev : new Set([...prev, ...owned.map(o => o.blockId)]))
    setBlockFilterState(prev => ({ ...(prev ?? { field: 'start', relation: 'after', minutes: null, issuesOnly: false, branchId: null, depotId: null }), fit }))
    onOpenBlockFilter()
  }

  // shift+pagedown/pageup range: window [anchor, focus] over allTrips,
  // restricted to the anchor's line + direction — same traversal plain
  // pagedown already does, just materialized as a set for highlighting.
  const tripSeqRangeIds = useMemo(() => {
    if (!tripSeqAnchor || !focusedSegId) return null
    const anchorIdx = allTrips.findIndex(t => t.segId === tripSeqAnchor)
    const focusIdx   = allTrips.findIndex(t => t.segId === focusedSegId)
    if (anchorIdx === -1 || focusIdx === -1) return null
    const { direction, lineId } = allTrips[anchorIdx]
    const lo = Math.min(anchorIdx, focusIdx)
    const hi = Math.max(anchorIdx, focusIdx)
    const ids = new Set<string>()
    for (let i = lo; i <= hi; i++) {
      if (allTrips[i].direction === direction && allTrips[i].lineId === lineId) ids.add(allTrips[i].segId)
    }
    return ids
  }, [tripSeqAnchor, focusedSegId, allTrips])

  // tripSeqRangeIds trips materialized with data for headway distribution
  // (q+space): only operates over a single line — the headway concept
  // (see computeHeadway/LineFreqPanel) is per line+direction, so mixing
  // lines here would produce an operationally meaningless spacing.
  const headwayRangeInfo = useMemo(() => {
    if (!mergedPlottedData || !tripSeqRangeIds || tripSeqRangeIds.size < 3) return null
    const trips: Array<{ segId: string; tripId: string; lineId: string; blockId: string; dep: number; arr: number; lockDep: boolean }> = []
    for (const block of mergedPlottedData.blocks) {
      for (const bt of block.blockTrips) {
        if (tripSeqRangeIds.has(bt.id)) {
          trips.push({
            segId:   bt.id,
            tripId:  bt.trip.id,
            lineId:  bt.trip.route.line.id,
            blockId: block.id,
            dep:     bt.trip.departureMinutes,
            arr:     bt.trip.arrivalMinutes,
            lockDep: bt.trip.constraints?.locked?.includes('departureMinutes') ?? false,
          })
        }
      }
    }
    if (trips.length < 3) return null
    trips.sort((a, b) => a.dep - b.dep)
    const singleLine = new Set(trips.map(t => t.lineId)).size === 1
    return { trips, singleLine }
  }, [mergedPlottedData, tripSeqRangeIds])

  // Index for LineFreqPanel — same Gantt data, grouped by line/direction with
  // headway pre-computed in a single pass (see line-freq.view.ts). The panel
  // is read-only: it locates the focusedSegId's line/direction/position in
  // O(1) via segIndex, with no focus/selection state of its own.
  // Fase 4 — when every currently selected line shares a delta, LineFreqPanel
  // gets a combined "Multilinha" entry alongside the regular per-line ones.
  const { groups: deltaGroups } = useDeltaGroups([...selectedLineIds])

  // Frequency views (FrequencyPanel, LineFreqPanel) only count trips of the
  // selected lines — a shared block also carries trips of unselected lines, but
  // only the ones in those shared blocks, so their spacing would read as gaps.
  const freqData = useMemo<VehiclePlanGanttData | null>(() => {
    if (!mergedPlottedData) return null
    return {
      ...mergedPlottedData,
      blocks: mergedPlottedData.blocks.map(b => ({
        ...b,
        blockTrips: b.blockTrips.filter(bt => selectedLineIds.has(bt.trip.route.line.id)),
      })),
    }
  }, [mergedPlottedData, selectedLineIds])

  const freqIndex = useMemo(
    () => freqData ? buildLineFreqIndex(freqData, deltaGroups) : null,
    [freqData, deltaGroups],
  )

  // Focus/selection can go stale when the data underneath changes (e.g. a pending
  // add gets discarded via alt+l) or the block filter hides the focused block —
  // without this, keyboard nav gets stuck since most arrow shortcuts require a
  // valid, visible focus and no dangling selection. Focus lands on the visible
  // block closest (in row order) to where it was, at the closest departure.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (!editBarOpen) return
    const flatIds = new Set(navBlocks.flatMap(block => block.map(i => i.segId)))

    if (focusedSegId && !visibleNavBlocks.some(block => block.some(i => i.segId === focusedSegId))) {
      const from = navBlocks.findIndex(block => block.some(i => i.segId === focusedSegId))
      const dep  = from === -1 ? null : navBlocks[from].find(i => i.segId === focusedSegId)!.dep
      // visibleNavBlocks holds navBlocks' own rows, so indexOf gives each one's position
      const rows = visibleNavBlocks.filter(block => block.length > 0)
        .map(block => ({ block, at: navBlocks.indexOf(block) }))
      const row  = from === -1 ? rows[0] : rows.reduce<typeof rows[number] | undefined>(
        (best, r) => (!best || Math.abs(r.at - from) < Math.abs(best.at - from) ? r : best), undefined)
      const item = row && (dep == null ? row.block[0] : row.block.reduce((best, i) => (Math.abs(i.dep - dep) < Math.abs(best.dep - dep) ? i : best)))
      setFocusedSegId(item?.segId ?? null)
    }

    if (tripSeqAnchor && !flatIds.has(tripSeqAnchor)) setTripSeqAnchor(null)

    if (selection) {
      const selIds = selection.type === 'trip' ? [selection.segment.id] : selection.segments.map(s => s.id)
      if (selIds.some(id => !flatIds.has(id))) setSelection(null)
    }
  }, [navBlocks, visibleNavBlocks, editBarOpen]) // eslint-disable-line react-hooks/exhaustive-deps
  /* eslint-enable react-hooks/set-state-in-effect */

  // Reference trip for the "add trip" modal prefill: the focused trip itself, or —
  // when focus is on a rest break — the last productive trip before it in the same
  // block/vehicle (see AddTripModal's `reference` prop).
  // React Compiler isn't enabled in this project; this diagnostic is advisory only.
  // eslint-disable-next-line react-hooks/preserve-manual-memoization
  const addTripReference = useMemo(() => {
    if (!mergedPlottedData || !focusedSegId || focusedSegId.endsWith(':dr')) return null

    if (focusedSegId.endsWith(':bk')) {
      const breakId = focusedSegId.slice(0, -3)
      for (const block of mergedPlottedData.blocks) {
        const bi = block.blockIntervals.find(bi => bi.id === breakId)
        if (!bi) continue
        const referenceTrip = block.blockTrips
          .filter(bt => bt.trip.arrivalMinutes <= bi.departureMinutes)
          .sort((a, b) => b.trip.arrivalMinutes - a.trip.arrivalMinutes)[0]
        return referenceTrip ? { block, referenceTrip } : null
      }
      return null
    }

    for (const block of mergedPlottedData.blocks) {
      const referenceTrip = block.blockTrips.find(bt => bt.id === focusedSegId)
      if (referenceTrip) return { block, referenceTrip }
    }
    return null
  }, [mergedPlottedData, focusedSegId])

  // Same, for a focused displacement: the new trip goes on its other side. Access and return
  // deadruns have no such side — they prefill nothing.
  const addTripDeadrunReference = useMemo(() => {
    if (!mergedPlottedData || !focusedSegId?.endsWith(':dr')) return null
    const deadrunId = focusedSegId.slice(0, -3)
    for (const block of mergedPlottedData.blocks) {
      const deadrun = block.blockDeadruns.find(dr => dr.id === deadrunId)
      if (deadrun) return deadrun.type === 'DISPLACEMENT' ? { block, deadrun } : null
    }
    return null
  }, [mergedPlottedData, focusedSegId])

  // Full block order + source block index, used to navigate move targets
  // relative to the source block's own position (skipping the source itself).
  const moveTargetBlocks = useMemo(() => {
    if (!mergedPlottedData || !selection) return null
    const sourceId    = selection.type === 'trip' ? selection.segment.rowId : selection.rowId
    // Restricted to visible blocks while a filter is active — cycling move
    // targets (↑/↓ with a selection) should only reach what's on screen.
    const baseBlocks  = visibleBlockIds
      ? mergedPlottedData.blocks.filter(b => visibleBlockIds.has(b.id))
      : mergedPlottedData.blocks
    const allBlockIds  = baseBlocks.map(b => b.id)
    const sourceIndex  = allBlockIds.indexOf(sourceId)
    if (sourceIndex === -1) return null
    return { allBlockIds, sourceIndex }
  }, [mergedPlottedData, selection, visibleBlockIds])

  // Step the move-target cursor by ±1, skipping over the source block and
  // clamping (not wrapping) at the array boundaries.
  function stepMoveTarget(prev: string | null, dir: 1 | -1): string | null {
    if (!moveTargetBlocks) return prev
    const { allBlockIds, sourceIndex } = moveTargetBlocks
    const curIdx = prev ? allBlockIds.indexOf(prev) : sourceIndex
    let next = curIdx + dir
    if (next === sourceIndex) next += dir
    if (next < 0 || next >= allBlockIds.length) return prev
    return allBlockIds[next]
  }

  // Reset move target whenever selection changes
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setMoveTargetBlockId(null)
  }, [selection])

  // Shortcut hints shown alongside the move-target row highlight
  const moveTargetHints = useMemo<RowHintEntry[]>(() => (
    moveTargetBlockId ? [{ keys: ['Q', 'M'], label: 'Mover' }] : []
  ), [moveTargetBlockId])

  const pendingCount = pendingChanges.size + pendingDeadrunChanges.size + pendingIntervalChanges.size + pendingAdds.length + pendingDeletes.size + pendingDeadrunDeletes.size + pendingIntervalDeletes.size + pendingMoves.length + pendingNewBlockIds.length + pendingBlockChanges.size + (pendingLineSchedulePin ? 1 : 0) + (pendingRenumber ? 1 : 0)

  // ── undo/redo of pending edits (ctrl+z / ctrl+shift+z) ────────────────────
  // Any render where some pending state changed records the previous state as one
  // step — React batches every setter a single action calls (including the ones
  // after its awaits), so one action = one step without instrumenting each handler.
  // osoSyncedValues rides along so Salvar's OSO prompt stays right after an undo,
  // and the focused segment too, so stepping back lands where the action happened.
  const pendingSnapshot = useMemo(() => ({
    pendingChanges, pendingDeadrunChanges, pendingIntervalChanges, pendingAdds,
    pendingDeletes, pendingDeadrunDeletes, pendingIntervalDeletes, pendingMoves,
    pendingNewBlockIds, pendingBlockChanges, pendingLineSchedulePin, pendingRenumber, osoSyncedValues,
  }), [
    pendingChanges, pendingDeadrunChanges, pendingIntervalChanges, pendingAdds,
    pendingDeletes, pendingDeadrunDeletes, pendingIntervalDeletes, pendingMoves,
    pendingNewBlockIds, pendingBlockChanges, pendingLineSchedulePin, pendingRenumber, osoSyncedValues,
  ])
  type HistoryEntry = { pending: typeof pendingSnapshot; focusedSegId: string | null }
  const history     = useUndoHistory<HistoryEntry>()
  const lastSeenRef = useRef<HistoryEntry>({ pending: pendingSnapshot, focusedSegId })
  // Set by undo/redo/reset so the render they cause isn't recorded as a new step.
  // Safe as a plain flag: every one of them hands at least one setter a new
  // reference, so pendingSnapshot always changes and the effect always consumes it.
  const skipRecordRef = useRef(false)

  useEffect(() => {
    const last = lastSeenRef.current
    lastSeenRef.current = { pending: pendingSnapshot, focusedSegId }
    if (last.pending === pendingSnapshot) return
    if (skipRecordRef.current) { skipRecordRef.current = false; return }
    history.push(last)
  }, [pendingSnapshot, focusedSegId, history])

  // after Salvar/Descartar — the steps no longer apply to what's persisted
  function resetHistory() {
    skipRecordRef.current = true
    history.clear()
  }

  function stepPendingHistory(dir: 'undo' | 'redo') {
    if (isSaving) return
    const current = { pending: pendingSnapshot, focusedSegId }
    const target  = dir === 'undo' ? history.undo(current) : history.redo(current)
    if (!target) return
    const p = target.pending
    skipRecordRef.current = true
    setPendingChanges(p.pendingChanges)
    setPendingDeadrunChanges(p.pendingDeadrunChanges)
    setPendingIntervalChanges(p.pendingIntervalChanges)
    setPendingAdds(p.pendingAdds)
    setPendingDeletes(p.pendingDeletes)
    setPendingDeadrunDeletes(p.pendingDeadrunDeletes)
    setPendingIntervalDeletes(p.pendingIntervalDeletes)
    setPendingMoves(p.pendingMoves)
    setPendingNewBlockIds(p.pendingNewBlockIds)
    setPendingBlockChanges(p.pendingBlockChanges)
    setPendingLineSchedulePin(p.pendingLineSchedulePin)
    setPendingRenumber(p.pendingRenumber)
    setOsoSyncedValues(p.osoSyncedValues)
    // the selection (and a move target picked from it) may hold temp ids the
    // restored state no longer has
    setSelection(null)
    setTripSeqAnchor(null)
    setMoveTargetBlockId(null)
    setFocusedSegId(target.focusedSegId)
  }

  // Queued into pendingChanges like a time patch — mergedPlottedData already spreads
  // TripPatch onto trip, so a staged constraints value renders immediately without a
  // network call. See docs/proposal/vehicle-plan-summary-score-consolidation.md §2.5.
  function handleUpdateConstraints(tripIds: string[], patches: TripConstraints | null | TripConstraints[]) {
    if (!canEditGantt) return
    setPendingChanges(prev => {
      const next = new Map(prev)
      tripIds.forEach((tripId, i) => {
        const constraints = Array.isArray(patches) ? patches[i] : patches
        next.set(tripId, { ...next.get(tripId), constraints })
      })
      return next
    })
  }

  // Always parallel to tripIds (unlike handleUpdateConstraints' shared-or-parallel
  // shape) — TripMarking[] is itself an array, so a "shared value applies to every
  // id" shorthand would be indistinguishable from a parallel array via
  // Array.isArray. The modal builds the per-tripId array explicitly either way
  // (same final list repeated for a uniform selection edit, or one entry per
  // affected trip for the rename-across-panel sweep).
  function handleUpdateMarkings(tripIds: string[], patches: (TripMarking[] | null)[]) {
    if (!canEditGantt) return
    setPendingChanges(prev => {
      const next = new Map(prev)
      tripIds.forEach((tripId, i) => {
        next.set(tripId, { ...next.get(tripId), markings: patches[i] })
      })
      return next
    })
  }

  // Trip groups (bundleId on trips, deadruns and intervals) — staged like any patch; Salvar
  // checks a new group (same vehicle, nothing else between its members, block and continuous
  // driving limits, vehicle type)
  function handleGroup(tripIds: string[], deadrunIds: string[], breakIds: string[]) {
    if (!canEditGantt) return
    const tempIds = new Set(pendingAdds.flatMap(a => a._kind === 'trip' ? [`${a._tempId}:trip`, `${a._tempId}:access`, `${a._tempId}:return`] : [a._tempId]))
    if ([...tripIds, ...deadrunIds, ...breakIds].some(id => tempIds.has(id))) {
      toast.error('Salve os lançamentos novos antes de agrupar')
      return
    }
    const bundleId = crypto.randomUUID()
    const stage = <P extends { bundleId?: string | null }>(prev: Map<string, P>, ids: string[]) => {
      const next = new Map(prev)
      for (const id of ids) next.set(id, { ...next.get(id), bundleId } as P)
      return next
    }
    setPendingChanges(prev => stage(prev, tripIds))
    if (deadrunIds.length) setPendingDeadrunChanges(prev => stage(prev, deadrunIds))
    if (breakIds.length)   setPendingIntervalChanges(prev => stage(prev, breakIds))
  }

  // Ungroups the whole group — trips, deadruns and intervals — wherever its members are (the
  // line filter may hide some blocks)
  function handleUngroup(bundleIds: string[]) {
    if (!canEditGantt || !ganttData) return
    const ids = new Set(bundleIds)
    const inGroup = (patched: string | null | undefined, saved: string | null | undefined) => {
      const current = patched !== undefined ? patched : saved
      return !!current && ids.has(current)
    }
    const blocks     = ganttData.blocks
    const tripIds    = blocks.flatMap(b => b.blockTrips).filter(bt => inGroup(pendingChanges.get(bt.trip.id)?.bundleId, bt.trip.bundleId)).map(bt => bt.trip.id)
    const deadrunIds = blocks.flatMap(b => b.blockDeadruns).filter(d => inGroup(pendingDeadrunChanges.get(d.id)?.bundleId, d.bundleId)).map(d => d.id)
    const breakIds   = blocks.flatMap(b => b.blockIntervals).filter(i => inGroup(pendingIntervalChanges.get(i.id)?.bundleId, i.bundleId)).map(i => i.id)
    const clear = <P extends { bundleId?: string | null }>(prev: Map<string, P>, list: string[]) => {
      const next = new Map(prev)
      for (const id of list) next.set(id, { ...next.get(id), bundleId: null } as P)
      return next
    }
    setPendingChanges(prev => clear(prev, tripIds))
    if (deadrunIds.length) setPendingDeadrunChanges(prev => clear(prev, deadrunIds))
    if (breakIds.length)   setPendingIntervalChanges(prev => clear(prev, breakIds))
  }

  function handleOpenTripDetails(tripIds: string[]) {
    setTripDetailsModalTripIds(tripIds)
  }

  // Uniform apply only — unlike constraints/markings, notes and stopPattern are never
  // swept across other trips in the panel, so a single shared value is all callers need.
  function handleUpdateNotes(tripIds: string[], value: string | null) {
    if (!canEditGantt) return
    setPendingChanges(prev => {
      const next = new Map(prev)
      tripIds.forEach(tripId => next.set(tripId, { ...next.get(tripId), notes: value }))
      return next
    })
  }

  // "Atualizar da OSO" — stages the OSO's attributes onto the matching trips and opens the
  // edit mode, where they're reviewed and saved (or discarded) like any other edit.
  function handleApplyOsoAttributes(patches: Map<string, OsoAttributePatch>) {
    if (!canEditGantt || patches.size === 0) return
    setPendingChanges(prev => {
      const next = new Map(prev)
      patches.forEach((patch, tripId) => next.set(tripId, { ...next.get(tripId), ...patch }))
      return next
    })
    setOsoSyncedValues(prev => {
      const next = new Map(prev)
      patches.forEach((patch, tripId) => next.set(tripId, { ...next.get(tripId), ...patch }))
      return next
    })
    setEditBarOpen(true)
  }

  function handleUpdateStopPattern(tripIds: string[], value: StopPattern) {
    if (!canEditGantt) return
    setPendingChanges(prev => {
      const next = new Map(prev)
      tripIds.forEach(tripId => next.set(tripId, { ...next.get(tripId), stopPattern: value }))
      return next
    })
  }

  // Staged like any edit: the whole plan gets renumbered by line (most trips), then by the
  // car's first trip, inside Salvar's transaction — after this diff's own adds and moves
  function handleRenumberBlocks() {
    if (!canEditStructural) return
    if (pendingRenumber) {
      toast.info('Reordenação dos carros já está pendente — aplicada ao salvar')
      return
    }
    setPendingRenumber(true)
    toast.success('Reordenação dos carros pendente — aplicada ao salvar')
  }

  async function handleFinalizePlan() {
    if (!canEditStructural || !ganttData || !mergedPlottedData) return
    if (selectedLineIds.size === 0) {
      toast.warning('Nenhuma linha selecionada')
      return
    }

    const defaultIntervalType = generalSettings?.defaultIntervalTypeId
      ? intervalTypes.find(it => it.id === generalSettings.defaultIntervalTypeId) ?? null
      : null
    let standRule: StandRule
    try {
      standRule = await loadStandRule(id, defaultIntervalType?.minMinutes || null)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Erro ao carregar as regras de parada do plano')
      return
    }

    // scope: the cars on the board as they stand with this session's pending edits (moves,
    // adds, deletes) — the server snapshot would anchor access/return on the trips a car had
    // before a move. Any trip of a selected line puts the whole car in, since
    // access/return/intervals belong to the car, not the line
    const scopedBlocks = mergedPlottedData.blocks.filter(b => b.blockTrips.some(bt => selectedLineIds.has(bt.trip.route.line.id)))

    // a brand-new pending block has no VehicleBlock.depotId to read yet, so fall back to the
    // last saved block's depot, same as the backend does when creating a block without an
    // explicit depot. If the plan has no saved block at all, those get reported as skipped.
    const lastRealBlock     = [...ganttData.blocks].sort((a, b) => b.blockNumber - a.blockNumber)[0]
    const fallbackDepotId   = lastRealBlock?.depotId
    const fallbackDepotName = lastRealBlock?.depot.name

    // trips still pending their own add show up in the merged blocks keyed by their _tempId
    const pendingTripById = new Map(
      pendingAdds.filter((a): a is PendingAddTrip => a._kind === 'trip').map(a => [a._tempId, a]),
    )

    // ── pass 1: access/return ─────────────────────────────────────────────────
    // the merged blocks already carry staged access/return (pending deadruns and the
    // access/return fields of pending trips), so canAddAccess/canAddReturn see them
    type Candidate = { block: GanttBlock; bt: GanttBlock['blockTrips'][0]; kind: 'ACCESS' | 'RETURN'; depotId: string }
    const candidates: Candidate[] = []
    let skippedNoDepot = 0
    for (const block of scopedBlocks) {
      if (block.blockTrips.length === 0) continue
      const depotId = block.id.startsWith('pending:') ? fallbackDepotId : block.depotId
      const push = (bt: Candidate['bt'], kind: Candidate['kind']) => {
        if (!depotId) skippedNoDepot++
        else candidates.push({ block, bt, kind, depotId })
      }
      const sorted = [...block.blockTrips].sort((a, b) => a.trip.departureMinutes - b.trip.departureMinutes)
      const first  = sorted[0]
      const last   = sorted[sorted.length - 1]
      if (canAddAccess(first, block)) push(first, 'ACCESS')
      if (canAddReturn(last, block))  push(last,  'RETURN')
      // back in service after a RETURN with no ACCESS (MISSING_ACCESS, block-validation.ts):
      // the vehicle has to leave the depot again
      for (const bt of sorted.slice(1)) {
        const dep  = bt.trip.departureMinutes
        const prev = [
          ...block.blockTrips.filter(t => t.id !== bt.id).map(t => ({ type: 'TRIP', arrivalMinutes: t.trip.arrivalMinutes })),
          ...block.blockDeadruns,
        ].filter(e => e.arrivalMinutes <= dep).sort((a, b) => b.arrivalMinutes - a.arrivalMinutes)[0]
        if (prev?.type === 'RETURN') push(bt, 'ACCESS')
      }
    }

    const results = await Promise.all(candidates.map(async c => {
      const isAccess      = c.kind === 'ACCESS'
      const tripLocality  = isAccess ? c.bt.trip.route.originLocality : c.bt.trip.route.destinationLocality
      const travelMinutes = isAccess
        ? await getTravelTime(c.depotId, tripLocality.id)
        : await getTravelTime(tripLocality.id, c.depotId)
      return { ...c, tripLocality, travelMinutes }
    }))
    const usable: (Candidate & { tripLocality: { id: string; name: string }; travelMinutes: number })[] =
      results.flatMap(r => (r.travelMinutes != null ? [{ ...r, travelMinutes: r.travelMinutes }] : []))
    const totalFailed = results.length - usable.length + skippedNoDepot

    // ── pass 2: the stops between movements, by where the vehicle may wait (standDecision) ──
    // where it may be left: a BlockInterval, when the stop fits the default IntervalType's
    // [min,max] (short ones are normal turnaround, long ones a likely modeling gap — left for
    // review via AddIntervalModal). Where it can't stay that long: a RETURN and an ACCESS at its
    // depot, or nothing when there's no time for the round trip. Parked at the depot (after a
    // RETURN / before an ACCESS) there's no interval. Breaks staged earlier this session are
    // already events here.
    const intervalEntries: PendingAddInterval[] = []
    for (const block of scopedBlocks) {
      const depotId = block.id.startsWith('pending:') ? fallbackDepotId : block.depotId
      type Stop = { departureMinutes: number; arrivalMinutes: number; type: string; bt?: Candidate['bt'] }
      const events: Stop[] = [
        ...block.blockTrips.map(bt => ({ type: 'TRIP', bt, departureMinutes: bt.trip.departureMinutes, arrivalMinutes: bt.trip.arrivalMinutes })),
        ...block.blockDeadruns.map(dr => ({ type: dr.type, departureMinutes: dr.departureMinutes, arrivalMinutes: dr.arrivalMinutes })),
        ...block.blockIntervals.map(bi => ({ type: 'INTERVAL', departureMinutes: bi.departureMinutes, arrivalMinutes: bi.arrivalMinutes })),
      ].sort((a, b) => a.departureMinutes - b.departureMinutes)

      for (let i = 0; i < events.length - 1; i++) {
        const curr = events[i]
        const next = events[i + 1]
        // unlike ACCESS/RETURN/DISPLACEMENT, a BlockInterval may butt right up
        // against its neighbors — no 1min edge buffer — so it spans the gap exactly
        const departureMinutes = curr.arrivalMinutes
        const arrivalMinutes   = next.departureMinutes
        const duration = arrivalMinutes - departureMinutes
        if (duration <= 0 || curr.type === 'RETURN' || next.type === 'ACCESS') continue

        const from = curr.bt ? { routeId: curr.bt.trip.routeId, localityId: curr.bt.trip.route.destinationLocality.id } : null
        const to   = next.bt ? { routeId: next.bt.trip.routeId, localityId: next.bt.trip.route.originLocality.id }      : null
        const decision = standDecision(standRule, duration, from, to)

        if (decision === 'RETURN') {
          // next to a displacement or an interval, or inside a trip group, it's the planner's
          const sameGroup = !!curr.bt?.trip.bundleId && curr.bt.trip.bundleId === next.bt?.trip.bundleId
          if (!curr.bt || !next.bt || !depotId || sameGroup) continue
          const tripEnd = curr.bt.trip.route.destinationLocality, tripStart = next.bt.trip.route.originLocality
          const [toDepot, back] = await Promise.all([getTravelTime(tripEnd.id, depotId), getTravelTime(depotId, tripStart.id)])
          if (toDepot == null || back == null || toDepot + back + 2 * DEADRUN_GAP > duration) continue
          usable.push(
            { block, bt: curr.bt, kind: 'RETURN', depotId, tripLocality: tripEnd,   travelMinutes: toDepot },
            { block, bt: next.bt, kind: 'ACCESS', depotId, tripLocality: tripStart, travelMinutes: back },
          )
          continue
        }

        if (decision !== 'INTERVAL' || !defaultIntervalType) continue
        if (duration < (defaultIntervalType.minMinutes ?? 0) || duration > (defaultIntervalType.maxMinutes ?? Infinity)) continue
        intervalEntries.push({
          _kind:            'break',
          _tempId:          crypto.randomUUID(),
          intervalTypeId:   defaultIntervalType.id,
          intervalTypeCode: defaultIntervalType.code,
          intervalTypeName: defaultIntervalType.name,
          isPaid:           defaultIntervalType.isPaid,
          minMinutes:       defaultIntervalType.minMinutes,
          maxMinutes:       defaultIntervalType.maxMinutes,
          departureMinutes,
          arrivalMinutes,
          blockId:          block.id,
        })
      }
    }

    // a saved trip gets an anchored deadrun on the car it sits in now — the server defers it
    // past this diff's moves when the trip changes car; a pending trip takes access/return as
    // fields of its own add, created together with it
    const tripPatches = usable.filter(r => pendingTripById.has(r.bt.id))
    const newDeadrunEntries: PendingAddDeadrun[] = usable.filter(r => !pendingTripById.has(r.bt.id)).map(r => {
      const isAccess = r.kind === 'ACCESS'
      const depot    = { id: r.depotId, name: r.block.depot.name }
      const dep = isAccess ? r.bt.trip.departureMinutes - r.travelMinutes - 1 : r.bt.trip.arrivalMinutes + 1
      const arr = isAccess ? r.bt.trip.departureMinutes - 1                    : r.bt.trip.arrivalMinutes + r.travelMinutes + 1
      return {
        _kind: 'deadrun', _tempId: crypto.randomUUID(),
        type: r.kind, blockTripId: r.bt.id, blockId: r.block.id,
        originLocality:      isAccess ? depot : r.tripLocality,
        destinationLocality: isAccess ? r.tripLocality : depot,
        departureMinutes: dep, arrivalMinutes: arr,
      }
    })

    // modeling errors as of the last save (VehicleBlock.issues) — the ones this run stages a
    // fix for (MISSING_ACCESS...) clear on Salvar, the rest are for review
    const flagged = scopedBlocks.filter(b => b.hasIssues).length
    const flaggedNote = flagged > 0 ? ` · ${flagged} ${flagged === 1 ? 'carro' : 'carros'} com pendências de lançamento (filtro "Com pendências")` : ''

    if (usable.length === 0 && intervalEntries.length === 0) {
      if (totalFailed > 0) toast.error(`Revisão do plano concluída — nenhuma lacuna pôde ser preparada — ${totalFailed} sem depósito ou mapeamento de viagem compatível${flaggedNote}`)
      else if (flagged > 0) toast.warning(`Revisão do plano concluída — nenhuma lacuna de acesso/recolhida/intervalo encontrada${flaggedNote}`)
      else toast.success('Revisão do plano concluída — nenhuma lacuna de acesso/recolhida/intervalo, plano completo')
      return
    }

    setPendingAdds(prev => {
      const withDeadruns = (newDeadrunEntries.length > 0 || intervalEntries.length > 0)
        ? [...prev, ...newDeadrunEntries, ...intervalEntries]
        : prev
      if (tripPatches.length === 0) return withDeadruns
      // Separate maps per kind — a single-trip block can need both access AND
      // return on the very same PendingAddTrip, with different travel times
      // (depot→origin vs destination→depot), so neither can short-circuit the other.
      const toPatch = (kind: Candidate['kind']) => new Map(
        tripPatches.filter(r => r.kind === kind).map(r => [r.bt.id, { localityId: r.depotId, travelMinutes: r.travelMinutes }]),
      )
      const accessByTempId = toPatch('ACCESS')
      const returnByTempId = toPatch('RETURN')
      return withDeadruns.map(a => {
        if (a._kind !== 'trip') return a
        let patched = a
        const access = accessByTempId.get(a._tempId)
        if (access) patched = { ...patched, access }
        const ret = returnByTempId.get(a._tempId)
        if (ret) patched = { ...patched, return: ret }
        return patched
      })
    })

    const accessCount   = usable.filter(r => r.kind === 'ACCESS').length
    const returnCount   = usable.filter(r => r.kind === 'RETURN').length
    const intervalCount = intervalEntries.length
    const usedFallback  = usable.some(r => r.block.id.startsWith('pending:'))
    const parts = [
      accessCount > 0   ? `${accessCount} ${accessCount === 1 ? 'acesso' : 'acessos'}`       : null,
      returnCount > 0   ? `${returnCount} ${returnCount === 1 ? 'recolhida' : 'recolhidas'}` : null,
      intervalCount > 0 ? `${intervalCount} ${intervalCount === 1 ? 'intervalo' : 'intervalos'}` : null,
    ].filter(Boolean).join(' e ')
    toast.success(`Revisão do plano concluída — ${parts} preparados` + (fallbackDepotName && usedFallback ? ` (novos blocos usando depósito ${fallbackDepotName})` : '') + ' — use Salvar para persistir'
      + (totalFailed > 0 ? ` (${totalFailed} sem depósito ou mapeamento compatível)` : '') + flaggedNote)
  }

  function handleAdjustCycle() {
    if (!plottedData || !canEditStructural) return

    const overrides   = new Map<string, TripPatch>()
    // timing is recomputed from scratch, but a staged "Modificar depósito" locality change (or a
    // deadrun/interval group change) is kept
    const drOverrides = new Map<string, DeadrunPatch>()
    for (const [drId, patch] of pendingDeadrunChanges) {
      const localities = withDeadrunTiming(patch, {})
      if (localities) drOverrides.set(drId, localities)
    }
    const bkOverrides = new Map<string, IntervalPatch>()
    for (const [bkId, patch] of pendingIntervalChanges) {
      const rest = withIntervalTiming(patch, {})
      if (rest) bkOverrides.set(bkId, rest)
    }
    let tripsWithWindow = 0
    // a generator: it ignores the trip locks and clears them from every trip it targets
    let unlockedCount   = 0

    // Process per block: a block = one vehicle.
    // Merge trips, deadruns and breaks into chronological order so deadruns/breaks
    // shift automatically when the preceding trip's arrival extends. A block pinned off the
    // selected lines is on the board only for reference — left alone.
    for (const block of plottedData.blocks.filter(onSelectedLines)) {
      type TripItem    = { kind: 'trip';    dep: number; bt: typeof block.blockTrips[0] }
      type DrItem      = { kind: 'deadrun'; dep: number; dr: typeof block.blockDeadruns[0] }
      type BkItem      = { kind: 'break';   dep: number; bi: typeof block.blockIntervals[0] }
      type BlockItem   = TripItem | DrItem | BkItem

      const items: BlockItem[] = [
        ...block.blockTrips.map(bt     => ({ kind: 'trip'    as const, dep: bt.trip.departureMinutes, bt })),
        ...block.blockDeadruns.map(dr  => ({ kind: 'deadrun' as const, dep: dr.departureMinutes,      dr })),
        ...block.blockIntervals.map(bi => ({ kind: 'break'   as const, dep: bi.departureMinutes,      bi })),
      ].sort((a, b) => a.dep - b.dep)

      let prevArrival     = -Infinity
      let pendingInterval = 0  // interval to apply before the next trip (the gap after a deadrun)
      // the original arrival of the movement before — tells a deadrun anchored to the next trip
      let origPrevArrival = -Infinity
      // deadruns that go with the next trip (an ACCESS, a displacement placed right before it):
      // laid back from its departure once it's known; `deferFrom` = where the vehicle was free
      let deferred: typeof block.blockDeadruns = []
      let deferFrom = -Infinity

      for (let i = 0; i < items.length; i++) {
        const item     = items[i]
        const nextItem = items[i + 1]

        if (item.kind === 'trip') {
          const { trip } = item.bt

          let minDep = prevArrival === -Infinity ? -Infinity : prevArrival + pendingInterval
          const deferredMinutes = deferred.reduce((n, dr) => n + dr.arrivalMinutes - dr.departureMinutes, 0)
          if (deferred.length && deferFrom !== -Infinity) minDep = Math.max(minDep, deferFrom + DEADRUN_GAP + deferredMinutes + DEADRUN_GAP)
          const effectiveDep = Math.max(
            overrides.get(trip.id)?.departureMinutes ?? trip.departureMinutes,
            minDep,
          )
          // the deferred deadruns end a minute before it, one after the other
          let end = effectiveDep - DEADRUN_GAP
          for (const dr of [...deferred].reverse()) {
            const duration = dr.arrivalMinutes - dr.departureMinutes
            const dpatch: DeadrunPatch = {}
            if (end - duration !== dr.departureMinutes) dpatch.departureMinutes = end - duration
            if (end !== dr.arrivalMinutes)              dpatch.arrivalMinutes   = end
            const merged = withDeadrunTiming(drOverrides.get(dr.id), dpatch)
            if (merged) drOverrides.set(dr.id, merged)
            end -= duration
          }
          deferred = []
          const cycleWindow  = resolveCycleWindow(trip.route.line.metrics, [ganttData?.plan.dayType?.code ?? 'U', ganttData?.plan.baseDayType?.code], trip.route.direction, effectiveDep)
          const cycleMinutes = cycleWindow?.minutes ?? null
          if (cycleWindow) tripsWithWindow++
          const newArrival = cycleMinutes != null
            ? effectiveDep + cycleMinutes
            : effectiveDep + (trip.arrivalMinutes - trip.departureMinutes)

          const patch: TripPatch = {}
          if (effectiveDep !== trip.departureMinutes) patch.departureMinutes = effectiveDep
          if (newArrival   !== trip.arrivalMinutes)   patch.arrivalMinutes   = newArrival
          if (trip.constraints?.locked?.length) { patch.constraints = null; unlockedCount++ }
          if (Object.keys(patch).length > 0) overrides.set(trip.id, { ...overrides.get(trip.id), ...patch })

          prevArrival     = newArrival
          origPrevArrival = trip.arrivalMinutes
          // If next item is another trip (no deadrun between them), enforce the route headway.
          // If next item is a deadrun, set interval=0 — the deadrun itself is the gap.
          pendingInterval = (nextItem?.kind === 'trip' && cycleWindow) ? cycleWindow.intervalMinutes : 0

        } else if (item.kind === 'deadrun') {
          const { dr } = item
          const duration = dr.arrivalMinutes - dr.departureMinutes
          // An ACCESS goes with the trip it leads to, and so does a displacement that was placed
          // right before the next trip (waiting where the arrival allows it, not where it goes):
          // both are laid back from that trip's departure once it's known
          const nextTrip    = nextItem?.kind === 'trip' ? nextItem.bt.trip : null
          const toNext      = !!nextTrip && dr.arrivalMinutes + DEADRUN_GAP >= nextTrip.departureMinutes
          const waitedFirst = dr.departureMinutes > origPrevArrival + DEADRUN_GAP
          if (nextTrip && (dr.type === 'ACCESS' || (dr.type === 'DISPLACEMENT' && toNext && waitedFirst))) {
            if (!deferred.length) deferFrom = prevArrival
            deferred.push(dr)
            origPrevArrival = dr.arrivalMinutes
            continue
          }
          // anything else follows the movement before — a minute after it (the same gap the
          // import, the solver and the editor keep between a trip and its deadrun)
          const newDep   = prevArrival !== -Infinity ? prevArrival + DEADRUN_GAP : dr.departureMinutes
          const newArr   = newDep + duration

          const dpatch: DeadrunPatch = {}
          if (newDep !== dr.departureMinutes) dpatch.departureMinutes = newDep
          if (newArr !== dr.arrivalMinutes)   dpatch.arrivalMinutes   = newArr
          const merged = withDeadrunTiming(drOverrides.get(dr.id), dpatch)
          if (merged) drOverrides.set(dr.id, merged)

          prevArrival     = newArr
          origPrevArrival = dr.arrivalMinutes
          pendingInterval = DEADRUN_GAP  // the next trip leaves a minute after the deadrun
        } else {
          // Break: same treatment as deadrun — lives attached to whatever trip
          // precedes it, so it follows prevArrival and keeps its own duration.
          const { bi } = item
          const duration = bi.arrivalMinutes - bi.departureMinutes
          const newDep   = prevArrival !== -Infinity ? prevArrival : bi.departureMinutes
          const newArr   = newDep + duration

          const bpatch: IntervalPatch = {}
          if (newDep !== bi.departureMinutes) bpatch.departureMinutes = newDep
          if (newArr !== bi.arrivalMinutes)   bpatch.arrivalMinutes   = newArr
          const merged = withIntervalTiming(bkOverrides.get(bi.id), bpatch)
          if (merged) bkOverrides.set(bi.id, merged)

          prevArrival     = newArr
          origPrevArrival = bi.arrivalMinutes
          pendingInterval = 0
        }
      }
    }

    setPendingChanges(overrides)
    setPendingDeadrunChanges(drOverrides)
    setPendingIntervalChanges(bkOverrides)

    const unlockedNote = unlockedCount > 0 ? ` (${unlockedCount} ${unlockedCount === 1 ? 'trava removida' : 'travas removidas'})` : ''
    const tripCount    = [...overrides.values()].filter(p => p.departureMinutes !== undefined || p.arrivalMinutes !== undefined).length
    const deadrunCount = drOverrides.size
    const breakCount   = bkOverrides.size
    if (tripCount > 0 || deadrunCount > 0 || breakCount > 0) {
      const parts = [
        tripCount    > 0 ? `${tripCount} ${tripCount === 1 ? 'viagem' : 'viagens'}`       : null,
        deadrunCount > 0 ? `${deadrunCount} ${deadrunCount === 1 ? 'vazio' : 'vazios'}`   : null,
        breakCount   > 0 ? `${breakCount} ${breakCount === 1 ? 'intervalo' : 'intervalos'}` : null,
      ].filter(Boolean).join(' e ')
      toast.success(`${parts} ajustados${unlockedNote} — use Salvar para persistir`)
    } else if (unlockedCount > 0) {
      toast.success(`Ciclo já está correto em todas as viagens${unlockedNote} — use Salvar para persistir`)
    } else if (tripsWithWindow > 0) {
      toast.success('Ciclo já está correto em todas as viagens — nenhuma alteração realizada')
    } else {
      toast.error('Nenhuma viagem com ciclo configurado encontrada')
    }
  }

  // Evenly distributes the headway of the trips in the selected range
  // (shift+pagedown/pageup), keeping the range's first and last trip — and any
  // departure-locked trip in it — fixed as anchors. Doesn't touch cycle time
  // (each trip's dep→arr duration is preserved, only the whole pair shifts) — a future setting will allow
  // this function some margin to also adjust the cycle.
  //
  // A deadrun/break sitting next to the trip being moved isn't a wall — it's
  // dead time for the same vehicle, so it gets pushed along by the same
  // delta. Only another productive trip (a different service this vehicle
  // also has to keep, walked past any deadruns/breaks in between) is a hard
  // boundary.
  //
  // Accepted simplification: each trip's bounds come from its own block's
  // current neighboring trip, without accounting for that neighbor possibly
  // being another trip from the range that already moved — a rare case (two
  // trips from the same range are unlikely to be adjacent on the same
  // vehicle, since direction alternates every productive trip).
  function handleDistributeHeadway() {
    if (!canEditGantt || !mergedPlottedData || !headwayRangeInfo) return

    if (!headwayRangeInfo.singleLine) {
      toast.error('O intervalo selecionado mistura mais de uma linha — distribua o headway com um intervalo de uma única linha')
      return
    }

    const rangeTrips = headwayRangeInfo.trips
    const tempTripIds = new Set(pendingAdds.filter(a => a._kind === 'trip').map(a => a._tempId))
    if (rangeTrips.some(t => tempTripIds.has(t.segId))) {
      toast.error('Salve as viagens novas do intervalo antes de distribuir o headway')
      return
    }

    const n = rangeTrips.length
    // anchors: the range's ends plus every departure-locked trip — those never move, the
    // trips between two anchors are spread evenly over that stretch
    const anchors = rangeTrips.flatMap((t, i) => (i === 0 || i === n - 1 || t.lockDep ? [i] : []))
    function idealDepOf(i: number): number {
      const b = anchors.find(a => a > i)!
      const a = anchors[anchors.indexOf(b) - 1]
      return Math.round(rangeTrips[a].dep + (i - a) * (rangeTrips[b].dep - rangeTrips[a].dep) / (b - a))
    }

    function blockTimeline(blockId: string) {
      const block = mergedPlottedData!.blocks.find(b => b.id === blockId)!
      return [
        ...block.blockTrips.map(bt     => ({ kind: 'trip' as const,    id: bt.id, dep: bt.trip.departureMinutes, arr: bt.trip.arrivalMinutes })),
        ...block.blockDeadruns.map(dr  => ({ kind: 'deadrun' as const, id: dr.id, dep: dr.departureMinutes,      arr: dr.arrivalMinutes })),
        ...block.blockIntervals.map(bi => ({ kind: 'break' as const,   id: bi.id, dep: bi.departureMinutes,     arr: bi.arrivalMinutes })),
      ].sort((a, b) => a.dep - b.dep)
    }

    const overrides      = new Map(pendingChanges)
    const drOverrides     = new Map(pendingDeadrunChanges)
    const bkOverrides     = new Map(pendingIntervalChanges)
    const tempDeadrunIds = new Set(pendingAdds.filter(a => a._kind === 'deadrun').map(a => a._tempId))
    const tempBreakIds   = new Set(pendingAdds.filter(a => a._kind === 'break').map(a => a._tempId))
    const tempDeadrunUpdates = new Map<string, { dep: number; arr: number }>()
    const tempBreakUpdates   = new Map<string, { dep: number; arr: number }>()

    // Mirrors setDr/setBk from handleTripTimingOp below — same diff-against-
    // ganttData pattern, kept local here since this call needs to batch
    // several pushes per trip instead of a single marked-item shift.
    function pushDr(drId: string, dep: number, arr: number) {
      if (tempDeadrunIds.has(drId)) { tempDeadrunUpdates.set(drId, { dep, arr }); return }
      if (drId.endsWith(':access') || drId.endsWith(':return')) return
      const orig = ganttData?.blocks.flatMap(b => b.blockDeadruns).find(dr => dr.id === drId)
      const patch: DeadrunPatch = {}
      if (!orig || dep !== orig.departureMinutes) patch.departureMinutes = dep
      if (!orig || arr !== orig.arrivalMinutes)   patch.arrivalMinutes   = arr
      const merged = withDeadrunTiming(drOverrides.get(drId), patch)
      if (merged) drOverrides.set(drId, merged)
      else drOverrides.delete(drId)
    }

    function pushBk(bkId: string, dep: number, arr: number) {
      if (tempBreakIds.has(bkId)) { tempBreakUpdates.set(bkId, { dep, arr }); return }
      const orig = ganttData?.blocks.flatMap(b => b.blockIntervals).find(bi => bi.id === bkId)
      const patch: IntervalPatch = {}
      if (!orig || dep !== orig.departureMinutes) patch.departureMinutes = dep
      if (!orig || arr !== orig.arrivalMinutes)   patch.arrivalMinutes   = arr
      const merged = withIntervalTiming(bkOverrides.get(bkId), patch)
      if (merged) bkOverrides.set(bkId, merged)
      else bkOverrides.delete(bkId)
    }

    let movedCount    = 0
    let strandedCount = 0

    for (let i = 1; i < n - 1; i++) {
      const rt       = rangeTrips[i]
      if (rt.lockDep) continue
      const duration = rt.arr - rt.dep
      const idealDep = idealDepOf(i)

      const timeline = blockTimeline(rt.blockId)
      const ownIdx   = timeline.findIndex(it => it.kind === 'trip' && it.id === rt.segId)

      // Walk past any deadruns/breaks on each side — they're not the boundary,
      // the nearest actual trip is.
      let lo = ownIdx - 1
      while (lo >= 0 && timeline[lo].kind !== 'trip') lo--
      let hi = ownIdx + 1
      while (hi < timeline.length && timeline[hi].kind !== 'trip') hi++

      // Keeps a 1min gap against the bounding trip — can't touch (end == next's start).
      const lowerBound = lo >= 0              ? timeline[lo].arr + 1            : -Infinity
      const upperBound = hi < timeline.length ? timeline[hi].dep - duration - 1 : Infinity

      if (lowerBound > upperBound) { strandedCount++; continue }

      const newDep = Math.min(Math.max(idealDep, lowerBound), upperBound)
      if (newDep === rt.dep) continue

      const delta = newDep - rt.dep
      movedCount++
      overrides.set(rt.tripId, { ...overrides.get(rt.tripId), departureMinutes: newDep, arrivalMinutes: newDep + duration })

      const pushRange = delta > 0
        ? Array.from({ length: hi - ownIdx - 1 }, (_, k) => ownIdx + 1 + k)
        : Array.from({ length: ownIdx - lo - 1 }, (_, k) => ownIdx - 1 - k)
      for (const j of pushRange) {
        const it = timeline[j]
        if (it.kind === 'deadrun') pushDr(it.id, it.dep + delta, it.arr + delta)
        else                       pushBk(it.id, it.dep + delta, it.arr + delta)
      }
    }

    if (movedCount === 0) {
      toast.success(strandedCount > 0
        ? 'Nenhuma viagem pôde ser movida — sem espaço entre os vizinhos de bloco'
        : 'Headway já está uniforme neste intervalo — nenhuma alteração necessária')
      return
    }

    setPendingChanges(overrides)
    setPendingDeadrunChanges(drOverrides)
    setPendingIntervalChanges(bkOverrides)
    if (tempDeadrunUpdates.size > 0 || tempBreakUpdates.size > 0) {
      setPendingAdds(prev => prev.map(a => {
        if (a._kind === 'deadrun' && tempDeadrunUpdates.has(a._tempId)) {
          const u = tempDeadrunUpdates.get(a._tempId)!
          return { ...a, departureMinutes: u.dep, arrivalMinutes: u.arr }
        }
        if (a._kind === 'break' && tempBreakUpdates.has(a._tempId)) {
          const u = tempBreakUpdates.get(a._tempId)!
          return { ...a, departureMinutes: u.dep, arrivalMinutes: u.arr }
        }
        return a
      }))
    }
    toast.success('Viagens distribuídas')
  }

  const handleTripTimingOp = useCallback((
    op: 'grow' | 'shrink' | 'push' | 'pull' | 'growOnly' | 'shrinkOnly' | 'pushOnly' | 'pullOnly' | 'growStart' | 'shrinkStart' | 'extendToNext',
  ) => {
    if (!canEditGantt || !mergedPlottedData || !focusedSegId) return

    const isBreakFocus   = focusedSegId.endsWith(':bk')
    const isDeadrunFocus = focusedSegId.endsWith(':dr')
    const breakId        = isBreakFocus   ? focusedSegId.slice(0, -3) : null
    const deadrunId      = isDeadrunFocus ? focusedSegId.slice(0, -3) : null

    let foundBlock: typeof mergedPlottedData.blocks[0] | null = null
    for (const block of mergedPlottedData.blocks) {
      const hasFocused = isBreakFocus
        ? block.blockIntervals.some(bi => bi.id === breakId)
        : isDeadrunFocus
          ? block.blockDeadruns.some(dr => dr.id === deadrunId)
          : block.blockTrips.some(bt => bt.id === focusedSegId)
      if (hasFocused) { foundBlock = block; break }
    }
    if (!foundBlock) return

    type TItem = { kind: 'trip';    id: string; tripId: string; dep: number; arr: number; lockDep: boolean; lockCycle: boolean }
    type DItem = { kind: 'deadrun'; id: string; drId:  string;  dep: number; arr: number }
    type BItem = { kind: 'break';   id: string; bkId:  string;  dep: number; arr: number }
    type Item  = TItem | DItem | BItem

    const items: Item[] = [
      ...foundBlock.blockTrips.map(bt => ({
        kind: 'trip' as const, id: bt.id, tripId: bt.trip.id,
        dep: bt.trip.departureMinutes, arr: bt.trip.arrivalMinutes,
        lockDep:   bt.trip.constraints?.locked?.includes('departureMinutes') ?? false,
        lockCycle: bt.trip.constraints?.locked?.includes('cycleTime') ?? false,
      })),
      ...foundBlock.blockDeadruns.map(dr => ({
        kind: 'deadrun' as const, id: dr.id, drId: dr.id,
        dep: dr.departureMinutes, arr: dr.arrivalMinutes,
      })),
      ...foundBlock.blockIntervals.map(bi => ({
        kind: 'break' as const, id: bi.id, bkId: bi.id,
        dep: bi.departureMinutes, arr: bi.arrivalMinutes,
      })),
    ].sort((a, b) => a.dep - b.dep)

    const markedIdx = isBreakFocus
      ? items.findIndex(i => i.kind === 'break'   && i.id === breakId)
      : isDeadrunFocus
        ? items.findIndex(i => i.kind === 'deadrun' && i.id === deadrunId)
        : items.findIndex(i => i.kind === 'trip'    && i.id === focusedSegId)
    if (markedIdx === -1) return
    const marked = items[markedIdx]

    let prevProd: Item | null = null
    for (let i = markedIdx - 1; i >= 0; i--) {
      if (items[i].kind === 'trip') { prevProd = items[i]; break }
    }
    let nextProd: Item | null = null
    for (let i = markedIdx + 1; i < items.length; i++) {
      if (items[i].kind === 'trip') { nextProd = items[i]; break }
    }

    const itemBefore = markedIdx > 0 ? items[markedIdx - 1] : null
    const nextItem    = markedIdx + 1 < items.length ? items[markedIdx + 1] : null
    // Trip locks (Trip.constraints.locked) — manual ops only, generators ignore them.
    // A trip with its departure locked never moves; one with its cycle locked never
    // changes its duration.
    if (marked.kind === 'trip') {
      const DEP_OPS   = ['push', 'pull', 'pushOnly', 'pullOnly', 'growStart', 'shrinkStart']
      const CYCLE_OPS = ['grow', 'shrink', 'growOnly', 'shrinkOnly', 'growStart', 'shrinkStart']
      if ((marked as TItem).lockDep   && DEP_OPS.includes(op))   return
      if ((marked as TItem).lockCycle && CYCLE_OPS.includes(op)) return
    }

    // A propagation stops at the first departure-locked trip after the marked one —
    // it and everything after it stay put.
    const lockIdx    = items.findIndex((it, i) => i > markedIdx && it.kind === 'trip' && (it as TItem).lockDep)
    const subsequent = items.slice(markedIdx + 1, lockIdx === -1 ? undefined : lockIdx)
    // Moving the chain forward closes the gap before that locked trip — rejected once
    // it's down to 1 minute (nothing gives way: not even a break shrinks).
    function roomBeforeLock(): boolean {
      if (lockIdx === -1) return true
      return items[lockIdx].dep - items[lockIdx - 1].arr > 1
    }

    const newTrips = new Map(pendingChanges)
    const newDrs   = new Map(pendingDeadrunChanges)
    const newBks   = new Map(pendingIntervalChanges)

    // Pending (not-yet-persisted) trips/deadruns/breaks have no counterpart in
    // ganttData to diff/patch against — they live as full objects in pendingAdds
    // instead, so timing ops write straight into that array for them.
    const tempTripIds    = new Set(pendingAdds.filter(a => a._kind === 'trip').map(a => `${a._tempId}:trip`))
    const tempDeadrunIds = new Set(pendingAdds.filter(a => a._kind === 'deadrun').map(a => a._tempId))
    const tempBreakIds   = new Set(pendingAdds.filter(a => a._kind === 'break').map(a => a._tempId))

    const tempTripUpdates    = new Map<string, { dep: number; arr: number }>()
    const tempDeadrunUpdates = new Map<string, { dep: number; arr: number }>()
    const tempBreakUpdates   = new Map<string, { dep: number; arr: number }>()

    function setTrip(tripId: string, dep: number, arr: number) {
      if (tempTripIds.has(tripId)) {
        tempTripUpdates.set(tripId.slice(0, -':trip'.length), { dep, arr })
        return
      }
      const orig = ganttData?.blocks.flatMap(b => b.blockTrips).find(bt => bt.trip.id === tripId)?.trip
      const patch: TripPatch = {}
      if (!orig || dep !== orig.departureMinutes) patch.departureMinutes = dep
      if (!orig || arr !== orig.arrivalMinutes)   patch.arrivalMinutes   = arr
      if (Object.keys(patch).length) newTrips.set(tripId, patch)
      else newTrips.delete(tripId)
    }

    function setDr(drId: string, dep: number, arr: number) {
      if (tempDeadrunIds.has(drId)) {
        tempDeadrunUpdates.set(drId, { dep, arr })
        return
      }
      // Access/return deadruns synthesized for a pending trip (buildFakeAccessReturn)
      // have no independent existence — they're recomputed from the trip's own
      // departure/arrival every render, so shifting the trip is enough.
      if (drId.endsWith(':access') || drId.endsWith(':return')) return
      const orig = ganttData?.blocks.flatMap(b => b.blockDeadruns).find(dr => dr.id === drId)
      const patch: DeadrunPatch = {}
      if (!orig || dep !== orig.departureMinutes) patch.departureMinutes = dep
      if (!orig || arr !== orig.arrivalMinutes)   patch.arrivalMinutes   = arr
      const merged = withDeadrunTiming(newDrs.get(drId), patch)
      if (merged) newDrs.set(drId, merged)
      else newDrs.delete(drId)
    }

    function setBk(bkId: string, dep: number, arr: number) {
      if (tempBreakIds.has(bkId)) {
        tempBreakUpdates.set(bkId, { dep, arr })
        return
      }
      const orig = ganttData?.blocks.flatMap(b => b.blockIntervals).find(bi => bi.id === bkId)
      const patch: IntervalPatch = {}
      if (!orig || dep !== orig.departureMinutes) patch.departureMinutes = dep
      if (!orig || arr !== orig.arrivalMinutes)   patch.arrivalMinutes   = arr
      const merged = withIntervalTiming(newBks.get(bkId), patch)
      if (merged) newBks.set(bkId, merged)
      else newBks.delete(bkId)
    }

    function shiftSubsequent(delta: number) {
      for (const item of subsequent) {
        if (item.kind === 'trip')        setTrip((item as TItem).tripId, item.dep + delta, item.arr + delta)
        else if (item.kind === 'deadrun') setDr((item as DItem).drId,    item.dep + delta, item.arr + delta)
        else                              setBk((item as BItem).bkId,    item.dep + delta, item.arr + delta)
      }
    }

    function setMarked(dep: number, arr: number) {
      if (marked.kind === 'trip')          setTrip((marked as TItem).tripId, dep, arr)
      else if (marked.kind === 'break')    setBk((marked as BItem).bkId,     dep, arr)
      else                                  setDr((marked as DItem).drId,    dep, arr)
    }

    // Tries to make 1 minute of room against whichever item sits immediately
    // before the marked one — used only by the ops that move the marked item's
    // own start toward it (pull/pullOnly) without a shiftSubsequent to carry it
    // along, so the gap on this side would otherwise shrink. A trip is always a
    // hard wall. A "real" deadrun (one with another productive trip somewhere
    // before it, i.e. prevProd is set) behaves the same way — it's an actual
    // vehicle movement, not something to shove around. The one exception is a
    // deadrun with no productive trip before it at all (the block's own leading
    // item, e.g. an access pull-out) — that one has no boundary of its own, so
    // it just tags along, same as it always has. A break instead gives way:
    // its own end moves 1min closer, shrinking it, until it hits its 1-minute
    // floor — from there it's a wall too. Returns false to reject the step
    // outright (nothing moves, nothing shrinks).
    function makeRoomBefore(): boolean {
      if (!itemBefore) return true
      if (itemBefore.kind === 'break') {
        if (itemBefore.arr - itemBefore.dep > 1) {
          setBk((itemBefore as BItem).bkId, itemBefore.dep, itemBefore.arr - 1)
          return true
        }
        return marked.dep - itemBefore.arr > 1
      }
      if (itemBefore.kind === 'deadrun' && !prevProd) {
        setDr((itemBefore as DItem).drId, itemBefore.dep - 1, itemBefore.arr - 1)
        return true
      }
      return marked.dep - itemBefore.arr > 1
    }

    // Mirrors makeRoomBefore for the ops that grow/move the marked item's own
    // end toward whatever comes right after it (growOnly/pushOnly) with no
    // shiftSubsequent to carry that neighbor along. Same rules, opposite side:
    // a break's start moves 1min closer instead of its end, and the tag-along
    // exception is a trailing deadrun with no productive trip after it (e.g. a
    // return pull-in) rather than a leading one.
    function makeRoomAfter(): boolean {
      if (!nextItem) return true
      if (nextItem.kind === 'break') {
        if (nextItem.arr - nextItem.dep > 1) {
          setBk((nextItem as BItem).bkId, nextItem.dep + 1, nextItem.arr)
          return true
        }
        return nextItem.dep - marked.arr > 1
      }
      if (nextItem.kind === 'deadrun' && !nextProd) {
        setDr((nextItem as DItem).drId, nextItem.dep + 1, nextItem.arr + 1)
        return true
      }
      return nextItem.dep - marked.arr > 1
    }

    // A deadrun or a break never drags other trips along — there's no schedule
    // of its own to propagate, it's just dead time for one vehicle. So for
    // anything but a trip, the propagating variant of an op behaves exactly
    // like its "Only" counterpart — same as if shift had been held — instead
    // of cascading into a productive trip the marked item has no business
    // moving.
    const effectiveOp = marked.kind === 'trip' ? op : (
      op === 'grow'  ? 'growOnly'  :
      op === 'shrink' ? 'shrinkOnly' :
      op === 'push'  ? 'pushOnly'  :
      op === 'pull'  ? 'pullOnly'  :
      op
    )

    switch (effectiveOp) {
      case 'grow': {
        // Propagates — shiftSubsequent carries every item after it along by the
        // same delta, so the gap on that side never changes — up to a locked trip.
        if (!roomBeforeLock()) return
        setMarked(marked.dep, marked.arr + 1)
        shiftSubsequent(1)
        break
      }
      case 'shrink': {
        // Propagates the other way — same reasoning, gap stays constant.
        if (marked.arr - marked.dep <= 1) return
        if (!prevProd && itemBefore?.kind === 'deadrun')
          setDr((itemBefore as DItem).drId, itemBefore.dep - 1, itemBefore.arr - 1)
        setMarked(marked.dep, marked.arr - 1)
        shiftSubsequent(-1)
        break
      }
      case 'push': {
        // Marked moves away from itemBefore (never closer) and shiftSubsequent
        // carries the forward chain along with it — up to a locked trip.
        if (!roomBeforeLock()) return
        setMarked(marked.dep + 1, marked.arr + 1)
        shiftSubsequent(1)
        break
      }
      case 'pull': {
        if (!makeRoomBefore()) return
        setMarked(marked.dep - 1, marked.arr - 1)
        shiftSubsequent(-1)
        break
      }
      case 'growOnly': {
        if (!makeRoomAfter()) return
        setMarked(marked.dep, marked.arr + 1)
        break
      }
      case 'shrinkOnly': {
        // Only the end retreats, with nothing carried along — the gap after it
        // only ever grows, and the start never moves. Safe on both sides.
        if (marked.arr - marked.dep <= 1) return
        setMarked(marked.dep, marked.arr - 1)
        break
      }
      case 'pushOnly': {
        if (!makeRoomAfter()) return
        setMarked(marked.dep + 1, marked.arr + 1)
        break
      }
      case 'pullOnly': {
        if (!makeRoomBefore()) return
        setMarked(marked.dep - 1, marked.arr - 1)
        break
      }
      case 'growStart': {
        // Start moves earlier, end stays put — the item grows from the front,
        // so only the side before it needs room.
        if (!makeRoomBefore()) return
        setMarked(marked.dep - 1, marked.arr)
        break
      }
      case 'shrinkStart': {
        // Start moves later, end stays put — the gap before it only grows. A
        // leading deadrun with no productive trip before it (access pull-out)
        // tags along, same as in pull.
        if (marked.arr - marked.dep <= 1) return
        if (!prevProd && itemBefore?.kind === 'deadrun')
          setDr((itemBefore as DItem).drId, itemBefore.dep + 1, itemBefore.arr + 1)
        setMarked(marked.dep + 1, marked.arr)
        break
      }
      case 'extendToNext': {
        if (marked.kind !== 'break') return
        const bi         = foundBlock.blockIntervals.find(bi => bi.id === (marked as BItem).bkId)
        const maxMinutes = bi?.intervalType.maxMinutes ?? null

        // Already over the type's cap (e.g. after the type changed) — trim back to
        // maxMinutes regardless of what's next; doesn't touch neighboring segments.
        if (maxMinutes != null && marked.arr - marked.dep > maxMinutes) {
          setBk((marked as BItem).bkId, marked.dep, marked.dep + maxMinutes)
          break
        }

        if (!nextItem) return
        const maxArr    = maxMinutes != null ? marked.dep + maxMinutes : Infinity
        const targetArr = Math.min(nextItem.dep - 1, maxArr)
        if (targetArr <= marked.arr) return
        setBk((marked as BItem).bkId, marked.dep, targetArr)
        break
      }
    }

    setPendingChanges(newTrips)
    setPendingDeadrunChanges(newDrs)
    setPendingIntervalChanges(newBks)

    if (tempTripUpdates.size > 0 || tempDeadrunUpdates.size > 0 || tempBreakUpdates.size > 0) {
      setPendingAdds(prev => prev.map(a => {
        if (a._kind === 'trip'     && tempTripUpdates.has(a._tempId)) {
          const u = tempTripUpdates.get(a._tempId)!
          return { ...a, departureMinutes: u.dep, arrivalMinutes: u.arr }
        }
        if (a._kind === 'deadrun'  && tempDeadrunUpdates.has(a._tempId)) {
          const u = tempDeadrunUpdates.get(a._tempId)!
          return { ...a, departureMinutes: u.dep, arrivalMinutes: u.arr }
        }
        if (a._kind === 'break'    && tempBreakUpdates.has(a._tempId)) {
          const u = tempBreakUpdates.get(a._tempId)!
          return { ...a, departureMinutes: u.dep, arrivalMinutes: u.arr }
        }
        return a
      }))
    }
  }, [canEditGantt, focusedSegId, mergedPlottedData, ganttData, pendingChanges, pendingDeadrunChanges, pendingIntervalChanges, pendingAdds])

  const handleSelectionChange = useCallback((sel: Selection | null) => {
    if (!editBarOpen) return
    setSelection(sel)
    setTripSeqAnchor(null)
    if (sel?.type === 'trip') {
      setFocusedSegId(sel.segment.id)
    }
  }, [editBarOpen])

  function handlePendingAdd(entry: PendingAddEntry) {
    if (!canEditGantt) return
    setPendingAdds(prev => [...prev, entry])
  }

  function handleCreateEmptyBlock() {
    if (!canEditGantt) return
    setPendingNewBlockIds(prev => [...prev, crypto.randomUUID()])
  }

  // "Modificar depósito" (docs/proposal/plan_block_depot_company_v1.md, Fase 2) — every block
  // with a trip of a selected line moves to `depot`, along with all of its ACCESS origins and
  // RETURN destinations: ACCESS keeps its arrival, RETURN its departure, the other end follows
  // the matrix. Only stages pending changes; never creates deadruns nor touches the empresa.
  async function handleChangeDepot(depot: { id: string; name: string }) {
    if (!canEditStructural || !mergedPlottedData || selectedLineIds.size === 0) return
    const blocks = mergedPlottedData.blocks.filter(b => b.blockTrips.some(bt => selectedLineIds.has(bt.trip.route.line.id)))

    const targets = blocks.flatMap(block => block.blockDeadruns
      .filter(dr => (dr.type === 'ACCESS' && dr.originLocalityId !== depot.id) || (dr.type === 'RETURN' && dr.destinationLocalityId !== depot.id))
      .map(dr => ({ block, dr })))
    const times = await Promise.all(targets.map(({ dr }) => dr.type === 'ACCESS'
      ? getTravelTime(depot.id, dr.destinationLocalityId)
      : getTravelTime(dr.originLocalityId, depot.id)))

    const serverDepotIds = new Map(ganttData?.blocks.map(b => [b.id, b.depotId]) ?? [])
    const tempDeadrunIds = new Set(pendingAdds.filter(a => a._kind === 'deadrun').map(a => a._tempId))
    const nextBlocks     = new Map(pendingBlockChanges)
    const nextDrs        = new Map(pendingDeadrunChanges)
    // pending (unsaved) entries are rewritten in place, keyed by _tempId — the server
    // re-derives their timing from the matrix, so there's no current duration to keep
    const tripEdits      = new Map<string, Pick<PendingAddTrip, 'access' | 'return'>>()
    const deadrunEdits   = new Map<string, Partial<PendingAddDeadrun>>()
    const noMatrixBlocks = new Set<number>()
    const overlapBlocks  = new Set<number>()
    let keptDuration = 0, skipped = 0, changedBlocks = 0, changedDeadruns = 0

    for (const block of blocks) {
      if (block.depotId === depot.id) continue
      changedBlocks++
      if (serverDepotIds.get(block.id) === depot.id) nextBlocks.delete(block.id)
      else nextBlocks.set(block.id, { depotId: depot.id, depot })
    }

    targets.forEach(({ block, dr }, i) => {
      const isAccess = dr.type === 'ACCESS'
      // access/return synthesized from a pending trip's own access/return (buildFakeAccessReturn)
      const embedded = dr.id.endsWith(':access') || dr.id.endsWith(':return')
      const pending  = embedded || tempDeadrunIds.has(dr.id)
      const travel   = times[i]
      if (travel == null) {
        noMatrixBlocks.add(block.blockNumber)
        if (pending) { skipped++; return }
        keptDuration++
      }
      const minutes = travel ?? dr.arrivalMinutes - dr.departureMinutes
      const dep     = isAccess ? dr.arrivalMinutes - minutes : dr.departureMinutes
      const arr     = isAccess ? dr.arrivalMinutes : dr.departureMinutes + minutes
      const others  = [...block.blockTrips.map(bt => bt.trip), ...block.blockDeadruns.filter(o => o.id !== dr.id), ...block.blockIntervals]
      if (others.some(o => o.departureMinutes < arr && o.arrivalMinutes > dep)) overlapBlocks.add(block.blockNumber)
      changedDeadruns++

      if (embedded) {
        const tempId = dr.id.slice(0, dr.id.lastIndexOf(':'))
        tripEdits.set(tempId, { ...tripEdits.get(tempId), [isAccess ? 'access' : 'return']: { localityId: depot.id, travelMinutes: minutes } })
      } else if (pending) {
        deadrunEdits.set(dr.id, isAccess ? { originLocality: depot, departureMinutes: dep } : { destinationLocality: depot, arrivalMinutes: arr })
      } else {
        const localities = isAccess ? { originLocalityId: depot.id, originLocality: depot } : { destinationLocalityId: depot.id, destinationLocality: depot }
        nextDrs.set(dr.id, { ...nextDrs.get(dr.id), ...localities, departureMinutes: dep, arrivalMinutes: arr })
      }
    })

    if (changedBlocks === 0 && changedDeadruns === 0) {
      toast.info(skipped > 0
        ? `Nada alterado — sem tempo na matriz até ${depot.name} para os acessos/recolhidas pendentes`
        : `Nada alterado — os blocos das linhas selecionadas já usam o depósito ${depot.name}`)
      return
    }

    setPendingBlockChanges(nextBlocks)
    setPendingDeadrunChanges(nextDrs)
    if (tripEdits.size > 0 || deadrunEdits.size > 0) {
      setPendingAdds(prev => prev.map(a => {
        if (a._kind === 'trip'    && tripEdits.has(a._tempId))    return { ...a, ...tripEdits.get(a._tempId) }
        if (a._kind === 'deadrun' && deadrunEdits.has(a._tempId)) return { ...a, ...deadrunEdits.get(a._tempId) }
        return a
      }))
    }

    const list = (nums: Set<number>) => [...nums].sort((x, y) => x - y).join(', ')
    toast.success(`Depósito ${depot.name} aplicado em ${changedBlocks} bloco(s) e ${changedDeadruns} acesso(s)/recolhida(s) — use Salvar para persistir`)
    if (noMatrixBlocks.size > 0) {
      const parts = [
        keptDuration > 0 ? `${keptDuration} com duração mantida` : null,
        skipped      > 0 ? `${skipped} pendente(s) não alterado(s)` : null,
      ].filter(Boolean).join(', ')
      toast.warning(`Sem tempo na matriz até ${depot.name}: ${parts} — blocos ${list(noMatrixBlocks)}`)
    }
    if (overlapBlocks.size > 0) toast.warning(`Acesso/recolhida sobrepõe o item vizinho — blocos ${list(overlapBlocks)}`)
  }

  function clearAllPending() {
    setPendingChanges(new Map())
    setPendingDeadrunChanges(new Map())
    setPendingIntervalChanges(new Map())
    setPendingAdds([])
    setPendingDeletes(new Set())
    setPendingDeadrunDeletes(new Set())
    setPendingIntervalDeletes(new Set())
    setPendingMoves([])
    setPendingLineSchedulePin(null)
    setPendingRenumber(false)
    setPendingNewBlockIds([])
    setPendingBlockChanges(new Map())
    setOsoSyncedValues(new Map())
    resetHistory()
  }

  async function handleToggleEditBar() {
    if (editBarOpen && pendingCount > 0) {
      const ok = await confirm({
        title:        'Fechar modo de edição',
        description:  'Existem alterações pendentes que serão descartadas.',
        confirmLabel: 'Fechar e descartar',
        variant:      'destructive',
      })
      if (!ok) return
      clearAllPending()
      setSelection(null)
      setFocusedSegId(null)
      setEditBarOpen(false)
    } else if (!editBarOpen && selectedLineIds.size === 0) {
      return
    } else {
      setEditBarOpen(v => !v)
    }
  }

  async function handleSavePendingWithConfirm() {
    if (!canEditGantt) return
    if (pendingCount === 0) return
    // edits that could be copied onto the OSO get their own prompt (which also confirms the save)
    const propagation = ganttData ? findOsoPropagation(pendingChanges, osoSyncedValues, ganttData) : null
    if (propagation && propagation.tripIds.length > 0) {
      setOsoSavePrompt(propagation)
      return
    }
    const total = pendingCount
    const ok = await confirm({
      title:        'Salvar alterações',
      description:  `Confirmar o salvamento de ${total} alteração(ões) pendente(s)?`,
      confirmLabel: 'Salvar',
      variant:      'safeConfirm',
      badge:        isActivePlan ? 'Plano Ativo' : undefined,
    })
    if (!ok) return
    await handleSavePending()
  }

  async function handleDiscardPendingWithConfirm() {
    if (pendingCount === 0) return
    const ok = await confirm({
      title:        'Descartar alterações',
      description:  'Todas as alterações pendentes serão removidas.',
      confirmLabel: 'Descartar',
      variant:      'destructive',
    })
    if (!ok) return
    clearAllPending()
  }

  // From the OSO prompt: 'replicate' saves and copies the edits onto the OSO, 'plan' saves
  // only to the plan, null cancels.
  async function handleResolveOsoSavePrompt(choice: 'replicate' | 'plan' | null) {
    const prompt = osoSavePrompt
    setOsoSavePrompt(null)
    if (!prompt || choice === null) return
    await handleSavePending(choice === 'replicate' ? prompt.tripIds : [])
  }

  async function handleSavePending(propagateTripIds: string[] = []) {
    if (!canEditGantt) return
    if (pendingCount === 0) return
    setIsPending(true)
    setIsSaving(true)
    try {
      // Deadrun/interval patches need both departureMinutes and arrivalMinutes even
      // when only one moved — fill the other in from the pristine server data.
      const deadrunUpdates = plottedData
        ? plottedData.blocks.flatMap(block =>
            block.blockDeadruns
              .filter(dr => pendingDeadrunChanges.has(dr.id))
              .map(dr => {
                const patch = pendingDeadrunChanges.get(dr.id)!
                return {
                  id:                    dr.id,
                  departureMinutes:      patch.departureMinutes ?? dr.departureMinutes,
                  arrivalMinutes:        patch.arrivalMinutes   ?? dr.arrivalMinutes,
                  originLocalityId:      patch.originLocalityId,
                  destinationLocalityId: patch.destinationLocalityId,
                  bundleId:              patch.bundleId,
                }
              }),
          )
        : []

      const intervalUpdates = plottedData
        ? plottedData.blocks.flatMap(block =>
            block.blockIntervals
              .filter(bi => pendingIntervalChanges.has(bi.id))
              .map(bi => {
                const patch = pendingIntervalChanges.get(bi.id)!
                return {
                  id:               bi.id,
                  departureMinutes: patch.departureMinutes ?? bi.departureMinutes,
                  arrivalMinutes:   patch.arrivalMinutes   ?? bi.arrivalMinutes,
                  bundleId:         patch.bundleId,
                }
              }),
          )
        : []

      // Single transactional call — applies the whole diff and recalculates summary/
      // score inside one server-side transaction, or persists nothing at all on
      // failure. Replaces the old N-calls-plus-final-rescore flow. See docs/proposal/
      // vehicle-plan-summary-score-consolidation.md §2.4.
      const res = await apiFetch(`/transit/vehicle-plan/${id}/apply-diff`, {
        method:  'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tripUpdates:     Array.from(pendingChanges.entries()).map(([tripId, patch]) => ({ id: tripId, ...patch })),
          deadrunUpdates,
          intervalUpdates,
          tripDeletes:     Array.from(pendingDeletes),
          deadrunDeletes:  Array.from(pendingDeadrunDeletes),
          intervalDeletes: Array.from(pendingIntervalDeletes),
          adds:            pendingAdds,
          moves:           pendingMoves,
          blockUpdates:    Array.from(pendingBlockChanges.entries()).map(([blockId, patch]) => ({ id: blockId, depotId: patch.depotId })),
          lineSchedulePins: pendingLineSchedulePin ? [pendingLineSchedulePin] : [],
          propagateTripIds,
          renumberBlocks:  pendingRenumber,
        }),
      })
      if (!res.ok) {
        const j = await res.json().catch(() => ({}))
        throw new Error(extractError(j))
      }
      const { removedDuties = 0 } = await res.json().catch(() => ({})) as { removedDuties?: number }

      // a block on the board that survives the save but no longer has a trip of the selected
      // lines (e.g. its trips of a regenerated line were removed) gets pinned, so it doesn't
      // vanish while the user looks for where its gaps can be filled
      const shownBlockIds = new Set(plottedData?.blocks.map(b => b.id))
      const { data: saved } = await refetchGantt()
      const leftLines = (saved?.blocks ?? []).filter(b => shownBlockIds.has(b.id) && !pinnedBlockIds.has(b.id) && !onSelectedLines(b))
      if (leftLines.length > 0) setPinnedBlockIds(prev => new Set([...prev, ...leftLines.map(b => b.id)]))
      setPendingChanges(new Map())
      setPendingDeadrunChanges(new Map())
      setPendingIntervalChanges(new Map())
      setPendingAdds([])
      setPendingDeletes(new Set())
      setPendingDeadrunDeletes(new Set())
      setPendingIntervalDeletes(new Set())
      setPendingMoves([])
      setPendingBlockChanges(new Map())
      setPendingLineSchedulePin(null)
      setPendingRenumber(false)
      setOsoSyncedValues(new Map())
      resetHistory()
      // Empty blocks never made it into `adds`, so the backend never created them —
      // drop them here too. Any that got a trip added into it already round-trips
      // as a real block through the refetch above.
      setPendingNewBlockIds([])
      // Persisted trips/breaks/deadruns get new server-generated ids, so whatever
      // was focused/selected (by temp id) no longer resolves to anything — the
      // stale-focus recovery effect (keyed off navBlocks) picks a fallback segment
      // once the refetched data lands, same as after a discard.
      toast.success('Alterações salvas')
      // draft crew plans drop duties that held pieces of the removed blocks
      if (removedDuties > 0) {
        toast.warning(`${removedDuties} jornada(s) removida(s) da escala por usar carros que deixaram de existir — os trechos ficaram sem motorista`)
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Erro ao salvar alterações')
    } finally {
      setIsPending(false)
      setIsSaving(false)
    }
  }

  function handleAddAccess(blockTripId: string, blockId: string) {
    if (!canEditGantt) return
    setDepotModal({ kind: 'access', blockTripId, blockId })
  }

  function handleAddReturn(blockTripId: string, blockId: string) {
    if (!canEditGantt) return
    setDepotModal({ kind: 'return', blockTripId, blockId })
  }

  function handleAddInterval(afterMinutes: number, blockId: string) {
    if (!canEditGantt) return
    setAddIntervalModal({ afterMinutes, blockId })
  }

  // DISPLACEMENT bridging the trip to the next productive one: origin = this trip's
  // destination, destination = next trip's origin, leaving 1min after the trip and
  // sized from the matrix. Only between two back-to-back productive trips — anything
  // else in between (deadrun/break) cancels; forcing it goes through AddTripModal.
  async function handleAddDisplacement(blockTripId: string, blockId: string) {
    if (!canEditGantt || !mergedPlottedData) return
    const block = mergedPlottedData.blocks.find(b => b.id === blockId)
    const bt    = block?.blockTrips.find(bt => bt.id === blockTripId)
    const next  = block && bt ? nextTripOf(bt, block) : undefined
    if (!block || !bt || !next) return

    const btArr = bt.trip.arrivalMinutes
    const nextDep = next.trip.departureMinutes
    const inBetween = (dep: number) => dep >= btArr && dep < nextDep
    if (block.blockDeadruns.some(dr => inBetween(dr.departureMinutes))) {
      toast.warning('Já existe um ocioso entre as viagens — para forçar, inclua o deslocamento pelo modal de inclusão')
      return
    }
    if (block.blockIntervals.some(bi => inBetween(bi.departureMinutes))) {
      toast.warning('Existe um intervalo entre as viagens — para forçar, inclua o deslocamento pelo modal de inclusão')
      return
    }

    const originLocality      = bt.trip.route.destinationLocality
    const destinationLocality = next.trip.route.originLocality
    const travelMinutes = await getTravelTime(originLocality.id, destinationLocality.id)
    if (travelMinutes === null) {
      toast.warning('Mapeamento não localizado na matriz entre os pontos informados')
      return
    }

    // 1min gap on both sides
    const departureMinutes = btArr + 1
    const maxDuration      = nextDep - 1 - departureMinutes
    if (maxDuration <= 0) {
      toast.warning('Sem espaço entre as viagens para o deslocamento')
      return
    }
    const duration = Math.min(travelMinutes, maxDuration)
    if (duration < travelMinutes) {
      toast.warning(`Deslocamento previsto de ${travelMinutes} min não cabe entre as viagens — criado com ${duration} min`)
    }

    handlePendingAdd({
      _kind:   'deadrun',
      _tempId: crypto.randomUUID(),
      originLocality, destinationLocality,
      departureMinutes,
      arrivalMinutes: departureMinutes + duration,
      blockId,
    })
    setSelection(null)
  }

  // Always queued as a pending add — unlike access/return, an interval has no
  // travel-time lookup to resolve, so there's nothing that requires an immediate
  // API call even for trips that already exist server-side.
  function handleConfirmAddInterval(intervalType: IntervalType) {
    if (!canEditGantt || !addIntervalModal || !mergedPlottedData) return
    const { afterMinutes, blockId } = addIntervalModal
    setAddIntervalModal(null)

    const block = mergedPlottedData.blocks.find(b => b.id === blockId)
    if (!block) return

    const departureMinutes = afterMinutes + 1

    // Occupies the full gap up to whatever comes next in the block (trip, deadrun
    // or existing break), capped at the interval type's max — if the gap is smaller
    // than the type's min, it's still created at the available size (flagged as
    // irregular by computeIntervalIrregularity, never blocked, see docs/proposal
    // /vehicle-plan-block-intervals.md §5.3).
    const nextStarts = [
      ...block.blockTrips.map(o => o.trip.departureMinutes),
      ...block.blockDeadruns.map(dr => dr.departureMinutes),
      ...block.blockIntervals.map(bi => bi.departureMinutes),
    ].filter(dep => dep > afterMinutes)
    const nextStart = nextStarts.length > 0 ? Math.min(...nextStarts) : null
    // leaves the same 1min gap before the next item as the 1min gap right after the trip
    const availableGap = nextStart != null ? nextStart - departureMinutes - 1 : null

    const duration = availableGap != null
      ? Math.max(0, intervalType.maxMinutes != null ? Math.min(availableGap, intervalType.maxMinutes) : availableGap)
      : (intervalType.minMinutes ?? 30)
    const arrivalMinutes = departureMinutes + duration

    handlePendingAdd({
      _kind:            'break',
      _tempId:          crypto.randomUUID(),
      intervalTypeId:   intervalType.id,
      intervalTypeCode: intervalType.code,
      intervalTypeName: intervalType.name,
      isPaid:           intervalType.isPaid,
      minMinutes:       intervalType.minMinutes,
      maxMinutes:       intervalType.maxMinutes,
      departureMinutes,
      arrivalMinutes,
      blockId,
    })
  }

  // Pending (unsaved) breaks aren't real persisted ids — deleting them means removing
  // the pendingAdds entry outright, not routing them through pendingIntervalDeletes
  // (which only ever gets checked against real ids and is a no-op for temp ones).
  function discardBreaks(ids: string[]) {
    if (ids.length === 0) return
    const tempBreakIds = new Set(
      pendingAdds.filter((a): a is PendingAddInterval => a._kind === 'break').map(a => a._tempId),
    )
    const tempIds = ids.filter(id => tempBreakIds.has(id))
    const realIds = ids.filter(id => !tempBreakIds.has(id))

    if (tempIds.length > 0) {
      setPendingAdds(prev => prev.filter(a => !(a._kind === 'break' && tempIds.includes(a._tempId))))
    }
    if (realIds.length > 0) {
      setPendingIntervalDeletes(prev => new Set([...prev, ...realIds]))
      setPendingIntervalChanges(prev => {
        const next = new Map(prev)
        for (const id of realIds) next.delete(id)
        return next
      })
    }
  }

  function handleConfirmMove() {
    if (!canEditGantt || !selection || !moveTargetBlockId || !mergedPlottedData) return

    const sourceBlockId = selection.type === 'trip' ? selection.segment.rowId : selection.rowId
    const sourceBlock   = mergedPlottedData.blocks.find(b => b.id === sourceBlockId)
    const targetBlock   = mergedPlottedData.blocks.find(b => b.id === moveTargetBlockId)
    if (!sourceBlock || !targetBlock) return

    const blockTripIds = selection.type === 'trip'
      ? (selection.segment.kind === 'trip' ? [selection.segment.id] : [])
      : selection.segments.filter(s => s.kind === 'trip').map(s => s.id)

    if (blockTripIds.length === 0) return

    // a trip group moves whole — its trips, deadruns and intervals (ACCESS / RETURN included),
    // however much of it is selected — and only into a free stretch of the target
    const movedBundleIds = new Set(blockTripIds.flatMap(btId => sourceBlock.blockTrips.find(bt => bt.id === btId)?.trip.bundleId ?? []))
    const groupWindows = [...movedBundleIds].map(bundleId => {
      const bts = sourceBlock.blockTrips.filter(bt => bt.trip.bundleId === bundleId)
      for (const bt of bts) if (!blockTripIds.includes(bt.id)) blockTripIds.push(bt.id)
      const spans = [
        ...bts.map(bt => bt.trip),
        ...sourceBlock.blockDeadruns.filter(d => d.bundleId === bundleId),
        ...sourceBlock.blockIntervals.filter(i => i.bundleId === bundleId),
      ]
      return {
        tripsFrom: Math.min(...bts.map(bt => bt.trip.departureMinutes)), tripsTo: Math.max(...bts.map(bt => bt.trip.arrivalMinutes)),
        from: Math.min(...spans.map(s => s.departureMinutes)), to: Math.max(...spans.map(s => s.arrivalMinutes)),
      }
    })
    const targetEvents = [...targetBlock.blockTrips.map(bt => bt.trip), ...targetBlock.blockDeadruns]
    if (groupWindows.some(w => targetEvents.some(e => e.departureMinutes < w.to + 1 && e.arrivalMinutes + 1 > w.from))) {
      toast.error('O grupo de viagens não cabe no bloco destino')
      return
    }
    // members, plus what sits between the trips of a group made before deadruns/intervals could join
    const inGroup = (item: { departureMinutes: number; arrivalMinutes: number; bundleId?: string | null }) =>
      (!!item.bundleId && movedBundleIds.has(item.bundleId))
      || groupWindows.some(w => item.departureMinutes >= w.tripsFrom && item.arrivalMinutes <= w.tripsTo)

    const movedTrips = blockTripIds.map(btId => {
      const bt = sourceBlock.blockTrips.find(bt => bt.id === btId)
      if (!bt) return null
      return { dep: bt.trip.departureMinutes, arr: bt.trip.arrivalMinutes }
    }).filter((t): t is { dep: number; arr: number } => t != null)

    const targetTrips = targetBlock.blockTrips.map(bt => ({
      dep: bt.trip.departureMinutes,
      arr: bt.trip.arrivalMinutes,
    }))

    // Trips need >=1min gap between them (see the `+ 1` convention used across this
    // file, e.g. line ~872's lowerBound and line ~1346's departureMinutes) — so
    // touching boundaries (moved.dep === existing.arr) count as a conflict too.
    for (const moved of movedTrips) {
      for (const existing of targetTrips) {
        if (moved.dep < existing.arr + 1 && moved.arr + 1 > existing.dep) {
          toast.error('Conflito: sobreposição de horários no bloco de destino')
          return
        }
      }
    }

    // Intervals live attached to the trip that precedes them (positional, no FK —
    // see docs/proposal/vehicle-plan-block-intervals.md §7.1). If the user explicitly
    // included the interval in the selection being moved, it travels with its anchor
    // trip; otherwise it's left behind without an anchor, so it's dropped.
    const movedTripIds = blockTripIds
      .map(btId => sourceBlock.blockTrips.find(bt => bt.id === btId)?.trip.id)
      .filter((tid): tid is string => !!tid)
    const anchoredBreakIds = findAnchoredBreakIds(sourceBlock, movedTripIds)

    // Segment ids carry a ":bk" suffix for layout-engine uniqueness — the real
    // BlockInterval id (matching findAnchoredBreakIds' output) lives in .data.id.
    const selectedBreakIds = new Set([
      ...(selection.type === 'interval'
        ? selection.segments.filter(s => s.kind === 'break').map(s => (s.data as GanttBlockInterval).id)
        : []),
      ...sourceBlock.blockIntervals.filter(inGroup).map(bi => bi.id),
    ])
    // a group's own intervals go too, even one anchored to a trip that stays (before the group)
    const memberBreakIds   = sourceBlock.blockIntervals.filter(bi => bi.bundleId && movedBundleIds.has(bi.bundleId)).map(bi => bi.id)
    const movedBreakIds    = [...new Set([...anchoredBreakIds.filter(id => selectedBreakIds.has(id)), ...memberBreakIds])]
    const orphanedBreakIds = anchoredBreakIds.filter(id => !selectedBreakIds.has(id))

    // Deadruns have no anchor concept (unlike breaks) — they're never implied by a
    // neighboring trip, so only ones explicitly included in the selection move; there's
    // no "orphaned" set to drop. Access/return deadruns synthesized for a pending trip
    // (buildFakeAccessReturn) have no independent existence, so they're excluded here —
    // they follow automatically once their trip's own blockId/timing moves.
    const selectedDeadrunIds = [...new Set([
      ...(selection.type === 'interval'
        ? selection.segments.filter(s => s.kind === 'deadhead').map(s => (s.data as GanttBlockDeadrun).id)
        : []),
      ...sourceBlock.blockDeadruns.filter(inGroup).map(d => d.id),
    ])].filter(id => !id.endsWith(':access') && !id.endsWith(':return'))

    // Pending (unsaved) trips/breaks/deadruns aren't real persisted ids yet — relocate
    // them by editing pendingAdds directly instead of routing them through pendingMoves,
    // which only carries real ids applyDiff's move step can act on (a temp id has no
    // BlockTrip row to find server-side).
    const tempTripIds = new Set(
      pendingAdds.filter((a): a is PendingAddTrip => a._kind === 'trip').map(a => a._tempId),
    )
    const movedRealTripIds = blockTripIds.filter(id => !tempTripIds.has(id))
    const movedTempTripIds = blockTripIds.filter(id => tempTripIds.has(id))

    const tempBreakIds = new Set(
      pendingAdds.filter((a): a is PendingAddInterval => a._kind === 'break').map(a => a._tempId),
    )
    const movedRealBreakIds = movedBreakIds.filter(id => !tempBreakIds.has(id))
    const movedTempBreakIds = movedBreakIds.filter(id => tempBreakIds.has(id))

    const tempDeadrunIds = new Set(
      pendingAdds.filter((a): a is PendingAddDeadrun => a._kind === 'deadrun').map(a => a._tempId),
    )
    const movedRealDeadrunIds = selectedDeadrunIds.filter(id => !tempDeadrunIds.has(id))
    const movedTempDeadrunIds = selectedDeadrunIds.filter(id => tempDeadrunIds.has(id))

    if (movedRealTripIds.length > 0) {
      setPendingMoves(prev => rebasePendingMoves(prev, sourceBlockId, moveTargetBlockId, movedRealTripIds, movedRealBreakIds, movedRealDeadrunIds))
    }

    if (movedTempTripIds.length > 0 || movedTempBreakIds.length > 0 || movedTempDeadrunIds.length > 0) {
      setPendingAdds(prev => prev.map(a => {
        if (a._kind === 'trip'    && movedTempTripIds.includes(a._tempId))    return { ...a, blockId: moveTargetBlockId }
        if (a._kind === 'break'   && movedTempBreakIds.includes(a._tempId))   return { ...a, blockId: moveTargetBlockId }
        if (a._kind === 'deadrun' && movedTempDeadrunIds.includes(a._tempId)) return { ...a, blockId: moveTargetBlockId }
        return a
      }))
    }

    discardBreaks(orphanedBreakIds)

    // with the block filter on (e.g. picking a block to take another one's trips), a move changes
    // both blocks' windows and could drop them out of the filter — they stay pinned instead; a
    // source left without trips is gone anyway
    if (blockFilter) {
      const keep = [moveTargetBlockId, ...(sourceBlock.blockTrips.length > blockTripIds.length ? [sourceBlockId] : [])]
      setPinnedBlockIds(prev => keep.every(id => prev.has(id)) ? prev : new Set([...prev, ...keep]))
    }

    if (orphanedBreakIds.length > 0) {
      toast.info(
        orphanedBreakIds.length === 1
          ? 'Intervalo anexado excluído — não foi incluído na movimentação'
          : `${orphanedBreakIds.length} intervalos anexados excluídos — não foram incluídos na movimentação`,
      )
    }

    setSelection(null)
    setMoveTargetBlockId(null)
  }

  // Every Gantt edit — this included — is queued into pending state and only ever
  // reaches the server in the single applyDiff call fired by Salvar (handleSavePending).
  // No handler in this file makes a network call on its own anymore (solver excepted).
  // See docs/proposal/vehicle-plan-summary-score-consolidation.md §2.5.
  async function handleConfirmDepotModal(depot: { id: string; name: string }) {
    if (!canEditGantt || !depotModal || !mergedPlottedData) return
    const { kind, blockTripId, blockId } = depotModal
    setDepotModal(null)

    // Intercept pending trips: bundle access/return into the pending entry directly
    const pendingIdx = pendingAdds.findIndex(a => a._kind === 'trip' && a._tempId === blockTripId)
    if (pendingIdx !== -1) {
      const entry    = pendingAdds[pendingIdx] as PendingAddTrip
      const originId = kind === 'access' ? depot.id              : entry.destinationLocality.id
      const destId   = kind === 'access' ? entry.originLocality.id : depot.id
      const travelMinutes = await getTravelTime(originId, destId)
      if (travelMinutes === null) {
        toast.error('Mapeamento não localizado na matriz entre os pontos informados')
        return
      }
      setPendingAdds(prev => prev.map((a, i) => {
        if (i !== pendingIdx || a._kind !== 'trip') return a
        return kind === 'access'
          ? { ...a, access: { localityId: depot.id, travelMinutes } }
          : { ...a, return: { localityId: depot.id, travelMinutes } }
      }))
      setSelection(null)
      return
    }

    // Existing (already-saved) trip: queue a pending ACCESS/RETURN deadrun — same
    // shape a new trip's own access/return uses (buildFakeAccessReturn), applied via
    // the Save batch instead of a standalone call. Times are a client-side estimate
    // for the optimistic render only; the server re-derives them from the matrix.
    const block = mergedPlottedData.blocks.find(b => b.id === blockId)
    const bt    = block?.blockTrips.find(bt => bt.id === blockTripId)
    if (!block || !bt) return

    const originLocality      = kind === 'access' ? depot : bt.trip.route.destinationLocality
    const destinationLocality = kind === 'access' ? bt.trip.route.originLocality : depot
    const travelMinutes = await getTravelTime(
      kind === 'access' ? depot.id : bt.trip.route.destinationLocality.id,
      kind === 'access' ? bt.trip.route.originLocality.id : depot.id,
    )
    if (travelMinutes === null) {
      toast.error('Mapeamento não localizado na matriz entre os pontos informados')
      return
    }

    handlePendingAdd({
      _kind:               'deadrun',
      _tempId:             crypto.randomUUID(),
      type:                kind === 'access' ? 'ACCESS' : 'RETURN',
      blockTripId,
      originLocality,
      destinationLocality,
      departureMinutes:    kind === 'access' ? bt.trip.departureMinutes - travelMinutes - 1 : bt.trip.arrivalMinutes + 1,
      arrivalMinutes:      kind === 'access' ? bt.trip.departureMinutes - 1 : bt.trip.arrivalMinutes + 1 + travelMinutes,
      blockId,
    })
    setSelection(null)
  }

  // Direção 1 ("Reservado") — docs/proposal/plan_trip_deadrun_conversion_v1.md.
  // With both a previous AND a next productive trip in the block, the removed
  // trip's own route is irrelevant — the deadrun just bridges straight from where
  // the vehicle actually finished its last run to where it's needed for the next
  // one: origin = previous trip's destination, destination = next trip's origin,
  // departure = previous trip's arrival + 1min, duration from the matrix (falling
  // back to the trip's own original duration if that pair isn't mapped). Missing
  // either neighbor falls through to the old trip's-own-timing behavior. Either
  // way, never invades whatever comes next chronologically — clamped to 1min
  // before it, with a toast explaining the reduction. Dependency cascade
  // (ACCESS/RETURN/interval anchored to this trip) is intentional, no confirm —
  // queueTripDeletes already stages it.
  async function handleConvertToDeadrun(tripId: string, blockId: string) {
    if (!canEditGantt || !mergedPlottedData) return
    const block = mergedPlottedData.blocks.find(b => b.id === blockId)
    const bt    = block?.blockTrips.find(bt => bt.trip.id === tripId)
    if (!block || !bt) return

    const originalDuration = bt.trip.arrivalMinutes - bt.trip.departureMinutes
    const sortedOtherTrips = block.blockTrips
      .filter(o => o.trip.id !== tripId)
      .sort((a, b) => a.trip.departureMinutes - b.trip.departureMinutes)
    const prevTrip = [...sortedOtherTrips].reverse().find(o => o.trip.departureMinutes < bt.trip.departureMinutes)
    const nextTrip = sortedOtherTrips.find(o => o.trip.departureMinutes > bt.trip.departureMinutes)

    let departureMinutes:  number
    let originLocality:    { id: string; name: string }
    let destinationLocality: { id: string; name: string }
    let duration:           number

    if (prevTrip && nextTrip) {
      departureMinutes    = prevTrip.trip.arrivalMinutes + 1
      originLocality       = prevTrip.trip.route.destinationLocality
      destinationLocality  = nextTrip.trip.route.originLocality
      const travelMinutes = await getTravelTime(originLocality.id, destinationLocality.id)
      duration = travelMinutes ?? originalDuration
    } else {
      departureMinutes    = bt.trip.departureMinutes
      originLocality       = bt.trip.route.originLocality
      destinationLocality  = bt.trip.route.destinationLocality
      duration = originalDuration

      type Event = { departureMinutes: number; originLocality: { id: string; name: string } | null }
      const events: Event[] = [
        ...sortedOtherTrips.map(o => ({ departureMinutes: o.trip.departureMinutes, originLocality: o.trip.route.originLocality })),
        ...block.blockDeadruns.map(dr => ({ departureMinutes: dr.departureMinutes, originLocality: dr.originLocality })),
        ...block.blockIntervals.map(bi => ({ departureMinutes: bi.departureMinutes, originLocality: null })),
      ]
      const nextWithLocality = events
        .filter(e => e.departureMinutes > bt.trip.arrivalMinutes)
        .sort((a, b) => a.departureMinutes - b.departureMinutes)
        .find(e => e.originLocality)
      if (nextWithLocality?.originLocality) {
        const travelMinutes = await getTravelTime(originLocality.id, nextWithLocality.originLocality.id)
        if (travelMinutes != null) {
          duration            = travelMinutes
          destinationLocality = nextWithLocality.originLocality
        }
      }
    }

    let arrivalMinutes = departureMinutes + duration
    const nextBoundaryDep = [
      ...sortedOtherTrips.map(o => o.trip.departureMinutes),
      ...block.blockDeadruns.map(dr => dr.departureMinutes),
      ...block.blockIntervals.map(bi => bi.departureMinutes),
    ].filter(d => d > departureMinutes).sort((a, b) => a - b)[0]
    if (nextBoundaryDep != null && arrivalMinutes >= nextBoundaryDep) {
      const before = arrivalMinutes - departureMinutes
      arrivalMinutes = nextBoundaryDep - 1
      const after = arrivalMinutes - departureMinutes
      toast.info(`Duração do deslocamento reduzida de ${before} para ${after} min — colidia com o próximo evento do bloco`)
    }

    queueTripDeletes([tripId])
    handlePendingAdd({
      _kind:   'deadrun',
      _tempId: crypto.randomUUID(),
      originLocality, destinationLocality,
      departureMinutes, arrivalMinutes,
      blockId,
    })
  }

  // Direção 2 ("Produtiva") — resolves a line/direction suggestion from the nearest
  // neighboring trip in the block (previous, else next), flipping OUTBOUND<->INBOUND
  // (CIRCULAR repeats), but only when that line is already selected for display —
  // AddTripModal's Linha <select> only lists plottedLines, so anything else couldn't
  // be offered anyway. The rest (route, cycle) is resolved by AddTripModal itself,
  // same as any manual add; the user always confirms/edits before creating.
  const [convertToTripSeed, setConvertToTripSeed] = useState<{
    blockId: string; deadrunId: string; departureMinutes: number
    lineId?: string; direction?: 'OUTBOUND' | 'INBOUND' | 'CIRCULAR'
  } | null>(null)

  function handleOpenConvertToTrip(deadrunId: string, blockId: string) {
    if (!canEditGantt || !mergedPlottedData) return
    const block = mergedPlottedData.blocks.find(b => b.id === blockId)
    const dr    = block?.blockDeadruns.find(dr => dr.id === deadrunId)
    if (!block || !dr) return

    const sortedTrips = [...block.blockTrips].sort((a, b) => a.trip.departureMinutes - b.trip.departureMinutes)
    const prevTrip = [...sortedTrips].reverse().find(bt => bt.trip.arrivalMinutes <= dr.departureMinutes)
    const nextTrip = sortedTrips.find(bt => bt.trip.departureMinutes >= dr.arrivalMinutes)
    const neighbor = prevTrip ?? nextTrip ?? null

    let lineId: string | undefined
    let direction: 'OUTBOUND' | 'INBOUND' | 'CIRCULAR' | undefined
    if (neighbor && selectedLineIds.has(neighbor.trip.route.line.id)) {
      lineId = neighbor.trip.route.line.id
      const d = neighbor.trip.route.direction
      direction = d === 'OUTBOUND' ? 'INBOUND' : d === 'INBOUND' ? 'OUTBOUND' : 'CIRCULAR'
    }

    setConvertToTripSeed({ blockId, deadrunId, departureMinutes: dr.departureMinutes, lineId, direction })
  }

  // Wraps handlePendingAdd for the convert-to-trip AddTripModal instance only — the
  // deadrun is only queued for deletion once the user actually confirms a new trip
  // (AddTripModal never calls onPendingAdd on Cancel), never on opening the modal.
  function handleConvertToTripPendingAdd(entry: PendingAddEntry) {
    handlePendingAdd(entry)
    if (convertToTripSeed) queueDeadrunDeletes([convertToTripSeed.deadrunId])
  }

  // Pending (unsaved) trips/deadruns aren't real persisted ids — deleting them means
  // dropping the pendingAdds entry outright, mirroring discardBreaks (below) for breaks.
  function queueTripDeletes(tripIds: string[]) {
    const tempTripIds = new Map(
      pendingAdds.filter((a): a is PendingAddTrip => a._kind === 'trip').map(a => [`${a._tempId}:trip`, a._tempId]),
    )
    const tempIds = tripIds.filter(id => tempTripIds.has(id)).map(id => tempTripIds.get(id)!)
    const realIds = tripIds.filter(id => !tempTripIds.has(id))

    if (tempIds.length > 0) {
      setPendingAdds(prev => prev.filter(a => !(a._kind === 'trip' && tempIds.includes(a._tempId))))
    }
    if (realIds.length > 0) {
      setPendingDeletes(prev => new Set([...prev, ...realIds]))
      setPendingChanges(prev => {
        const next = new Map(prev)
        for (const id of realIds) next.delete(id)
        return next
      })

      // applyTripRemoval cascade-deletes any BlockInterval/BlockDeadrun positionally
      // anchored to a deleted trip server-side on Salvar regardless — stage that here
      // too, so an orphan doesn't keep rendering in the grid until then. See
      // docs/proposal/plan_trip_deadrun_conversion_v1.md.
      if (mergedPlottedData) {
        const breakIdsToOrphan   = new Set<string>()
        const deadrunIdsToOrphan = new Set<string>()
        for (const block of mergedPlottedData.blocks) {
          const tripsInBlock = realIds.filter(id => block.blockTrips.some(bt => bt.trip.id === id))
          if (tripsInBlock.length === 0) continue
          for (const bid of findAnchoredBreakIds(block, tripsInBlock))   breakIdsToOrphan.add(bid)
          for (const did of findAnchoredDeadrunIds(block, tripsInBlock)) deadrunIdsToOrphan.add(did)
        }
        if (breakIdsToOrphan.size > 0)   discardBreaks([...breakIdsToOrphan])
        if (deadrunIdsToOrphan.size > 0) queueDeadrunDeletes([...deadrunIdsToOrphan])
      }
    }
  }

  function queueDeadrunDeletes(deadrunIds: string[]) {
    const tempDeadrunIds = new Set(
      pendingAdds.filter((a): a is PendingAddDeadrun => a._kind === 'deadrun').map(a => a._tempId),
    )
    // an unsaved trip's own access/return lives inside its entry (see buildFakeAccessReturn)
    const tempAccessReturnIds = new Set(
      pendingAdds.filter((a): a is PendingAddTrip => a._kind === 'trip').flatMap(a => [`${a._tempId}:access`, `${a._tempId}:return`]),
    )
    const tempIds = new Set(deadrunIds.filter(id => tempDeadrunIds.has(id) || tempAccessReturnIds.has(id)))
    const realIds = deadrunIds.filter(id => !tempIds.has(id))

    if (tempIds.size > 0) {
      setPendingAdds(prev => prev
        .filter(a => !(a._kind === 'deadrun' && tempIds.has(a._tempId)))
        .map(a => a._kind !== 'trip' ? a : {
          ...a,
          access: tempIds.has(`${a._tempId}:access`) ? undefined : a.access,
          return: tempIds.has(`${a._tempId}:return`) ? undefined : a.return,
        }))
    }
    if (realIds.length > 0) {
      setPendingDeadrunDeletes(prev => new Set([...prev, ...realIds]))
      setPendingDeadrunChanges(prev => {
        const next = new Map(prev)
        for (const id of realIds) next.delete(id)
        return next
      })
    }
  }

  async function handleDeleteDeadruns(deadrunIds: string[], _blockId: string) {
    if (!canEditGantt) return
    const ok = await confirm({
      title:        deadrunIds.length === 1 ? 'Excluir vazio' : `Excluir ${deadrunIds.length} vazios`,
      description:  'Esta ação não pode ser desfeita.',
      confirmLabel: 'Excluir',
      variant:      'destructive',
    })
    if (!ok) return
    queueDeadrunDeletes(deadrunIds)
    setSelection(null)
  }

  async function handleDeleteBreaks(breakIds: string[], _blockId: string) {
    if (!canEditGantt) return
    const ok = await confirm({
      title:        breakIds.length === 1 ? 'Excluir intervalo' : `Excluir ${breakIds.length} intervalos`,
      description:  'Esta ação não pode ser desfeita.',
      confirmLabel: 'Excluir',
      variant:      'destructive',
    })
    if (!ok) return
    discardBreaks(breakIds)
    setSelection(null)
  }

  async function handleDeleteInterval(tripIds: string[], deadrunIds: string[], breakIds: string[], _blockId: string) {
    if (!canEditGantt) return
    const tripCount    = tripIds.length
    const deadrunCount = deadrunIds.length
    const breakCount   = breakIds.length
    const parts        = [
      tripCount    > 0 ? `${tripCount} ${tripCount === 1 ? 'viagem' : 'viagens'}`      : null,
      deadrunCount > 0 ? `${deadrunCount} ${deadrunCount === 1 ? 'vazio' : 'vazios'}`  : null,
      breakCount   > 0 ? `${breakCount} ${breakCount === 1 ? 'intervalo' : 'intervalos'}` : null,
    ].filter(Boolean).join(' e ')

    const ok = await confirm({
      title:        `Excluir ${parts}`,
      description:  'Esta ação não pode ser desfeita.',
      confirmLabel: 'Excluir',
      variant:      'destructive',
    })
    if (!ok) return
    queueTripDeletes(tripIds)
    queueDeadrunDeletes(deadrunIds)
    discardBreaks(breakIds)
    setSelection(null)
  }

  async function handleDeleteTrips(tripIds: string[]) {
    if (!canEditGantt) return
    const count = tripIds.length
    const ok = await confirm({
      title:        count === 1 ? 'Excluir viagem' : `Excluir ${count} viagens`,
      description:  'Esta ação não pode ser desfeita.',
      confirmLabel: 'Excluir',
      variant:      'destructive',
    })
    if (!ok) return
    queueTripDeletes(tripIds)
    setSelection(null)
  }

  // Previously memoized on canEditGantt alone, which froze every deps.onX handler to
  // whichever closure existed the one time canEditGantt last flipped (usually very
  // early, before any line was selected) — invisible for handlers that only write
  // state via setX(prev=>...) updaters, but onConvertToDeadrun/onConvertToTrip (and,
  // transitively, onDeleteTrips/onDeleteInterval via queueTripDeletes' orphan-cascade
  // lookup) read mergedPlottedData directly, so a frozen closure meant .blocks stuck
  // at whatever it was that one early render (often []) — silent no-op forever after.
  // createVehiclesActionSpec is a cheap factory (two closures over deps); nothing
  // downstream keys off this object's identity across renders, so building it fresh
  // every render is the simplest fix, not just a workaround for the two new handlers.
  const vehiclesActionSpec = createVehiclesActionSpec({
    onUpdateConstraints: handleUpdateConstraints,
    onOpenTripDetails:   handleOpenTripDetails,
    onDeleteTrips:       handleDeleteTrips,
    onDeleteDeadruns:    handleDeleteDeadruns,
    onDeleteBreaks:      handleDeleteBreaks,
    onDeleteInterval:    handleDeleteInterval,
    onAddAccess:         handleAddAccess,
    onAddReturn:         handleAddReturn,
    onAddInterval:       handleAddInterval,
    onAddDisplacement:   handleAddDisplacement,
    onConvertToDeadrun:  handleConvertToDeadrun,
    onConvertToTrip:     handleOpenConvertToTrip,
    onGroup:             handleGroup,
    onBundleCrew:        (bundleId: string) => setBundleCrewId(bundleId),
    onUngroup:           handleUngroup,
    onFilterFit:         handleFilterFit,
  }, canEditGantt)

  // onAddAccess/onAddReturn/onAddInterval/onAddDisplacement/onDeleteTrips/onDeleteDeadruns/onDeleteBreaks/
  // onDeleteInterval/onUpdateConstraints and the raw handleSavePending aren't returned —
  // they're only ever reached through vehiclesActionSpec or the *WithConfirm wrappers,
  // both already exposed below (queueTripDeletes is the exception — SwitchLineScheduleModal
  // needs to stage a delete without handleDeleteTrips's own confirm dialog, since it shows
  // its own). Add the rest back if a future caller needs direct access.
  return {
    selection, setSelection,
    depotModal, setDepotModal,
    addIntervalModal, setAddIntervalModal,
    bundleCrewId, setBundleCrewId,
    tripDetailsModalTripIds, setTripDetailsModalTripIds, handleUpdateConstraints, handleUpdateMarkings, handleUpdateNotes, handleUpdateStopPattern,
    handleConvertToDeadrun, convertToTripSeed, setConvertToTripSeed, handleConvertToTripPendingAdd,
    moveTargetBlockId, setMoveTargetBlockId,
    pendingAdds, pendingDeletes, pendingDeadrunDeletes, pendingIntervalDeletes,
    setPendingAdds, setPendingDeletes, setPendingChanges,
    pendingNewBlockIds, handleCreateEmptyBlock, handleChangeDepot,
    pendingLineSchedulePin, setPendingLineSchedulePin,
    editBarOpen, setEditBarOpen,
    focusedSegId, setFocusedSegId,
    tripSeqAnchor, setTripSeqAnchor,
    selectedLineIds, setSelectedLineIds,
    plottedData, mergedPlottedData,
    allTrips, navBlocks, tripSeqRangeIds, headwayRangeInfo, freqData, freqIndex, deltaGroups,
    addTripReference, addTripDeadrunReference, moveTargetBlocks, moveTargetHints,
    blockFilter, setBlockFilter, pinnedBlockIds, togglePinnedBlock, clearFilterPins, visibleBlockIds, visibleNavBlocks, visibleAllTrips, filterMatchCount,
    pendingCount, isSaving,
    stepMoveTarget,
    handleSelectionChange, handlePendingAdd, queueTripDeletes, queueDeadrunDeletes, clearAllPending, handleToggleEditBar,
    handleSavePendingWithConfirm, handleDiscardPendingWithConfirm, stepPendingHistory,
    osoSavePrompt, handleResolveOsoSavePrompt, handleApplyOsoAttributes,
    handleConfirmAddInterval, discardBreaks,
    handleConfirmMove, handleConfirmDepotModal,
    vehiclesActionSpec,
    handleAdjustCycle, handleFinalizePlan, handleRenumberBlocks, handleDistributeHeadway, handleTripTimingOp,
  }
}
