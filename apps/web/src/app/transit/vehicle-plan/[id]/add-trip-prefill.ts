// Prefill of the "Adicionar viagem" modal (Q+N) — pure placement logic, the modal applies it.

import { resolveCycleWindow, type DayTypeCodes } from '@nyx/schemas'
import type { GanttBlock, GanttBlockDeadrun, GanttBlockTrip } from './views/vehicles.view'

// minutes between a trip and the deadrun next to it
const DEADRUN_GAP = 1
// recovery after a trip when the line has no cycle window for it
const DEFAULT_RECOVERY = 5
// the longest cycle + recovery searched for when placing a trip by its end
const MAX_LOOKBACK = 360

type BlockItems = Pick<GanttBlock, 'blockTrips' | 'blockDeadruns' | 'blockIntervals'>

export function hasOverlap(block: BlockItems, dep: number, arr: number): boolean {
  for (const bt of block.blockTrips) {
    if (dep < bt.trip.arrivalMinutes && arr > bt.trip.departureMinutes) return true
  }
  for (const d of block.blockDeadruns) {
    if (dep < d.arrivalMinutes && arr > d.departureMinutes) return true
  }
  for (const bi of block.blockIntervals) {
    if (dep < bi.arrivalMinutes && arr > bi.departureMinutes) return true
  }
  return false
}

// The vehicle's movements around a moment — where it comes from and where it has to be next.
function movementsOf(block: BlockItems) {
  return [
    ...block.blockTrips.map(bt => ({
      id: bt.id, dep: bt.trip.departureMinutes, arr: bt.trip.arrivalMinutes,
      originId: bt.trip.route.originLocality.id, destinationId: bt.trip.route.destinationLocality.id,
    })),
    ...block.blockDeadruns.map(dr => ({
      id: dr.id, dep: dr.departureMinutes, arr: dr.arrivalMinutes,
      originId: dr.originLocalityId, destinationId: dr.destinationLocalityId,
    })),
  ].sort((a, b) => a.dep - b.dep)
}

// A rest break sitting right after `from` / right before `to` is skipped, the new item goes beyond it.
function startAfter(block: BlockItems, from: number, nextDep: number | undefined): number {
  const rest = block.blockIntervals
    .filter(bi => bi.departureMinutes >= from && (nextDep == null || bi.departureMinutes < nextDep))
    .sort((a, b) => a.departureMinutes - b.departureMinutes)[0]
  return (rest?.arrivalMinutes ?? from) + DEADRUN_GAP
}

function restBefore(block: BlockItems, to: number, prevArr: number | undefined) {
  return block.blockIntervals
    .filter(bi => bi.arrivalMinutes <= to && (prevArr == null || bi.arrivalMinutes > prevArr))
    .sort((a, b) => b.arrivalMinutes - a.arrivalMinutes)[0]
}

// ── a deadrun next to the reference trip ─────────────────────────────────────

/** Either end is blank when nothing in the block tells it. `start` or `end` is the side that
 *  touches the trip; the other one follows the travel time. */
export interface DeadrunPrefill {
  originId:      string
  destinationId: string
  start?:        number
  end?:          number
}

/** The likeliest deadrun: one closing a jump between the trip and its neighbour (after it
 *  first), else the block's open end (after its last trip, before its first one). */
export function prefillDeadrun(block: BlockItems, reference: GanttBlockTrip): DeadrunPrefill {
  const items = movementsOf(block)
  const { departureMinutes: dep, arrivalMinutes: arr, route } = reference.trip
  const next = items.find(i => i.id !== reference.id && i.dep >= arr)
  const prev = items.filter(i => i.id !== reference.id && i.arr <= dep).sort((a, b) => b.arr - a.arr)[0]
  const originId = route.originLocality.id, destinationId = route.destinationLocality.id

  const jumpAfter  = !!next && next.originId !== destinationId
  const jumpBefore = !!prev && prev.destinationId !== originId

  if (!jumpAfter && (jumpBefore || (next && !prev))) {
    const rest = restBefore(block, dep, prev?.arr)
    return {
      originId: jumpBefore ? prev.destinationId : '', destinationId: originId,
      end: (rest?.departureMinutes ?? dep) - DEADRUN_GAP,
    }
  }
  return {
    originId: destinationId, destinationId: jumpAfter ? next.originId : '',
    start: startAfter(block, arr, next?.dep),
  }
}

// ── a trip next to a displacement ────────────────────────────────────────────

export interface PrefillRoute {
  id:                    string
  direction:             string
  originLocalityId:      string
  destinationLocalityId: string
  isPrimary:             boolean
}

export interface TripPrefill { lineId: string; routeId: string | null; departureMinutes: number | null }

/** The trip on the other side of a displacement, on the line of the trip next to it: after the
 *  deadrun it must start where the deadrun ends, before it must end where the deadrun starts.
 *  The neighbour's own direction is tried first. `after` wins when both sides fit; a side whose
 *  trip doesn't fit only yields line and route. Null when no neighbour is on an eligible line. */
export async function prefillTripAroundDeadrun(params: {
  block:         BlockItems
  deadrun:       GanttBlockDeadrun
  // the plan's day type, then its base day type on a special plan (resolveCycleWindow)
  dayTypeCode:   DayTypeCodes
  eligible:      (lineId: string) => boolean
  routesOf:      (lineId: string) => Promise<PrefillRoute[]>
  travelMinutes: (originId: string, destinationId: string) => Promise<number | null>
}): Promise<TripPrefill | null> {
  const { block, deadrun, dayTypeCode, eligible, routesOf, travelMinutes } = params
  const trips = [...block.blockTrips].sort((a, b) => a.trip.departureMinutes - b.trip.departureMinutes)
  const prev  = trips.filter(bt => bt.trip.arrivalMinutes <= deadrun.departureMinutes).at(-1)
  const next  = trips.find(bt => bt.trip.departureMinutes >= deadrun.arrivalMinutes)
  const items = movementsOf(block).filter(i => i.id !== deadrun.id)

  let fallback: TripPrefill | null = null
  for (const side of ['after', 'before'] as const) {
    const base = side === 'after' ? prev : next
    if (!base || !eligible(base.trip.route.line.id)) continue
    const lineId  = base.trip.route.line.id
    const metrics = base.trip.route.line.metrics

    const rank  = (r: PrefillRoute) =>
      (r.id === base.trip.routeId ? 0 : r.direction === base.trip.route.direction ? 1 : 2) + (r.isPrimary ? 0 : 0.5)
    const route = (await routesOf(lineId))
      .filter(r => side === 'after'
        ? r.originLocalityId === deadrun.destinationLocalityId
        : r.destinationLocalityId === deadrun.originLocalityId)
      .sort((a, b) => rank(a) - rank(b))[0]
    if (!route) { fallback ??= { lineId, routeId: null, departureMinutes: null }; continue }

    const cycleAt = (dep: number) => resolveCycleWindow(metrics, dayTypeCode, route.direction, dep)
    const travel  = await travelMinutes(route.originLocalityId, route.destinationLocalityId)

    let dep: number | null = null
    if (side === 'after') {
      dep = startAfter(block, deadrun.arrivalMinutes, items.find(i => i.dep >= deadrun.arrivalMinutes)?.dep)
    } else {
      const prevArr = items.filter(i => i.arr <= deadrun.departureMinutes).sort((a, b) => b.arr - a.arr)[0]?.arr
      const rest    = restBefore(block, deadrun.departureMinutes, prevArr)
      const limit   = rest?.departureMinutes ?? deadrun.departureMinutes
      // the cycle and the recovery depend on the departure being looked for — the latest one that
      // still gets there in time
      for (let t = limit - 1; t >= Math.max(0, limit - MAX_LOOKBACK); t--) {
        const minutes  = cycleAt(t)?.minutes ?? travel
        const recovery = rest ? DEADRUN_GAP : Math.max(DEADRUN_GAP, cycleAt(t)?.intervalMinutes ?? DEFAULT_RECOVERY)
        if (minutes != null && t + minutes + recovery <= limit) { dep = t; break }
      }
    }

    const minutes = dep == null ? null : cycleAt(dep)?.minutes ?? travel
    if (dep != null && minutes != null && !hasOverlap(block, dep, dep + minutes)) {
      return { lineId, routeId: route.id, departureMinutes: dep }
    }
    if (!fallback?.routeId) fallback = { lineId, routeId: route.id, departureMinutes: null }
  }
  return fallback
}
