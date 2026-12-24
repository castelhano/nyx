// Pure helpers for the per-line schedule generator (see
// docs/proposal/vehicle-plan-line-schedule-generator.md).

import type { CycleWindow, DayTypeCodes, LineMetrics } from './cycle-window'
import { resolveCycleWindow, cycleWindowsFor, dayTypeChain } from './cycle-window'
import type { VehicleTypeValue } from '../vehicle-type'

export type Direction = 'OUTBOUND' | 'INBOUND' | 'CIRCULAR'

export interface GenWindow {
  id:                string
  from:              number // decimal hour
  to:                number
  outboundMinutes:   number // ida cycle (travel) time within this band
  outboundKnown:     boolean // false when no registered cycle window covers this band for ida — outboundMinutes is a 0 placeholder, not real data
  outboundInterval:  number // stop/turnback time at the destination end, before starting volta
  inboundMinutes:    number // volta cycle (travel) time within this band
  inboundKnown:      boolean // same as outboundKnown, for volta
  inboundInterval:   number // stop/turnback time back at the origin end, before starting the next ida
  fleetCount:        number // vehicles operating in this band (shared across both directions)
  // Reserved-counterflow (lines that only ever run one direction for real, like a
  // line that operates mornings-only and always returns deadheaded): when set, this
  // is the direction actually operated in this band — the other direction is a
  // deadrun (DISPLACEMENT), not a passenger trip. null = normal, both directions real.
  reservedFlow:             'OUTBOUND' | 'INBOUND' | null
  // Manual override for the reserved deadrun's travel time, in minutes. null = resolve
  // from the travel-time matrix at generation time (see effectiveCycleWindow).
  reservedOverrideMinutes:  number | null
}

/** Materializes a reserved-counterflow window for cycle math: substitutes the
 *  non-operated direction's cycle time with the resolved deadrun duration
 *  (matrix lookup or manual override, decided by the caller) so every existing
 *  cycle/frequency/round calculation can stay oblivious to the reserved-flow
 *  concept and just read outboundMinutes/inboundMinutes as always. A no-op for
 *  windows that aren't reserved. */
export function effectiveCycleWindow(w: GenWindow, deadrunMinutes: number): GenWindow {
  if (!w.reservedFlow) return w
  return w.reservedFlow === 'OUTBOUND'
    ? { ...w, inboundMinutes: deadrunMinutes, inboundKnown: true }
    : { ...w, outboundMinutes: deadrunMinutes, outboundKnown: true }
}

/** Full round-trip duration for a window: both travel legs plus both
 *  end-of-line stop/turnback intervals. This is what frequency is derived
 *  from (`totalCycleMinutes(w) / fleetCount`), so any change to either
 *  interval field affects frequency exactly like a change to a cycle field. */
export function totalCycleMinutes(w: GenWindow): number {
  return w.outboundMinutes + w.outboundInterval + w.inboundMinutes + w.inboundInterval
}

// ── time formatting ──────────────────────────────────────────────────────────

export function hourToLabel(hour: number): string {
  const hh = Math.floor(hour)
  const mm = Math.round((hour - hh) * 60)
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`
}

export function labelToHour(label: string): number {
  const [hh, mm] = label.split(':').map(Number)
  return (hh || 0) + (mm || 0) / 60
}

export function minutesToLabel(minutes: number): string {
  const hh = Math.floor(minutes / 60) % 24
  const mm = minutes % 60
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`
}

export function labelToMinutes(label: string): number {
  const [hh, mm] = label.split(':').map(Number)
  return (hh || 0) * 60 + (mm || 0)
}

// ── generation window seeding + editing ──────────────────────────────────────

const SLOT_STEP = 0.5 // half-hour resolution, same granularity TransitLine.metrics.windows registers at

// Mirrors resolveCycleWindow (cycle-window.ts) exactly: `to` is inclusive —
// it marks the last half-hour slot included, not an exclusive upper bound.
// Using the same slot-quantized, inclusive check here is what makes two
// windows like [0,4.5] and [5,5.5] read as contiguous (no slot falls between
// 4.5 and 5.0) instead of implying a fabricated gap.
function resolveSlotWindow(windows: CycleWindow[], slot: number): CycleWindow | null {
  return windows.find(w => slot >= w.from && slot <= w.to) ?? null
}

/** Unifies two independent per-direction cycle-window timelines (ida/volta can
 *  be registered at different granularities, and can have genuine gaps where
 *  no window is registered at all) into one merged timeline. Scans the day at
 *  the same half-hour resolution windows are registered at, resolving each
 *  slot exactly like resolveCycleWindow does — including each window's own
 *  registered `intervalMinutes` (stop/turnback time), seeded straight into
 *  outboundInterval/inboundInterval instead of defaulting to 0 — then
 *  coalesces consecutive slots whose (ida, volta) pair doesn't change into a
 *  single row. A slot with no covering window on one side becomes
 *  `*Known: false` — a real gap in the source data, not something to
 *  silently fabricate a number for. */
export function buildUnifiedWindows(outbound: CycleWindow[], inbound: CycleWindow[]): GenWindow[] {
  const rows: GenWindow[] = []

  for (let slot = 0; slot < 24; slot += SLOT_STEP) {
    const obWindow = resolveSlotWindow(outbound, slot)
    const ibWindow = resolveSlotWindow(inbound,  slot)
    const obMinutes  = obWindow?.minutes ?? 0
    const obInterval = obWindow?.intervalMinutes ?? 0
    const ibMinutes  = ibWindow?.minutes ?? 0
    const ibInterval = ibWindow?.intervalMinutes ?? 0
    const last = rows[rows.length - 1]

    if (last
      && last.outboundKnown === (obWindow != null) && last.outboundMinutes === obMinutes && last.outboundInterval === obInterval
      && last.inboundKnown  === (ibWindow != null) && last.inboundMinutes  === ibMinutes  && last.inboundInterval  === ibInterval
    ) {
      last.to = slot + SLOT_STEP
      continue
    }

    // Placeholder only — deriveFleetBands() rebuilds bands (and fleet) from real
    // demand right after seeding finishes (see the pipeline in the modal's
    // seedWindows()). Bands can still change shape after this (gap
    // absorption, tolerance merge), so sizing fleet here would be premature.
    rows.push({
      id: crypto.randomUUID(), from: slot, to: slot + SLOT_STEP,
      outboundMinutes: obMinutes, outboundKnown: obWindow != null, outboundInterval: obInterval,
      inboundMinutes:  ibMinutes, inboundKnown:  ibWindow != null, inboundInterval:  ibInterval,
      fleetCount: 1, reservedFlow: null, reservedOverrideMinutes: null,
    })
  }
  return rows
}

/** Absorbs rows where exactly one side has no registered data into whichever
 *  fully-known neighbor already shares the same value on the side that *is*
 *  known — the missing side simply inherits the neighbor's real value instead
 *  of staying a fabricated placeholder. When both neighbors qualify, the one
 *  with the larger total cycle wins (same "never assume a shorter cycle"
 *  principle as mergeWithNext/closeFrequency). Rows with both sides unknown,
 *  or with no qualifying neighbor, are left untouched — nothing to infer
 *  from in either case. */
export function absorbPartialGaps(rows: GenWindow[]): GenWindow[] {
  let result = rows
  let mergedSomething = true

  while (mergedSomething) {
    mergedSomething = false

    for (let i = 0; i < result.length; i++) {
      const row = result[i]
      const onlyOutboundUnknown = !row.outboundKnown && row.inboundKnown
      const onlyInboundUnknown  =  row.outboundKnown && !row.inboundKnown
      if (!onlyOutboundUnknown && !onlyInboundUnknown) continue

      const prev = i > 0 ? result[i - 1] : undefined
      const next = i < result.length - 1 ? result[i + 1] : undefined

      const qualifies = (c: GenWindow | undefined): c is GenWindow => {
        if (!c || !c.outboundKnown || !c.inboundKnown) return false
        return onlyOutboundUnknown ? c.inboundMinutes === row.inboundMinutes : c.outboundMinutes === row.outboundMinutes
      }

      const prevOk = qualifies(prev)
      const nextOk = qualifies(next)
      if (!prevOk && !nextOk) continue

      const target = prevOk && nextOk
        ? (totalCycleMinutes(prev!) >= totalCycleMinutes(next!) ? prev! : next!)
        : (prevOk ? prev! : next!)
      const targetIsPrev = target === prev

      const merged: GenWindow = {
        ...target,
        from: Math.min(target.from, row.from),
        to:   Math.max(target.to,   row.to),
      }

      const lo = targetIsPrev ? i - 1 : i
      const hi = targetIsPrev ? i : i + 1
      result = [...result.slice(0, lo), merged, ...result.slice(hi + 1)]
      mergedSomething = true
      break
    }
  }

  return result
}

export type ToleranceLevel = 0 | 1 | 2 | 3 // Nenhuma, Baixa, Média, Alta

export const TOLERANCE_LABELS:  Record<ToleranceLevel, string> = { 0: 'Nenhuma', 1: 'Baixa', 2: 'Média', 3: 'Alta' }

/** How much the generator smooths a line's fleet over the day (the tolerance switch): fewer
 *  vehicles going in and out, paid for with more vehicles on the road — merging always keeps
 *  the larger fleet. Level 0 is the fleet the demand asks for hour by hour (bands under an
 *  hour absorbed, as before). From level 1:
 *  - neighbor bands whose fleets differ by at most `max(abs, ofPeak × peak fleet)` merge;
 *  - a band shorter than `minMinutes` lower than a neighbor is lifted into it;
 *  - with `keepEdges`, the pre-peak (before the first band at ≥ 70% of the peak fleet) and the
 *    post-peak (after the last one) never merge into the peaks — only from Alta on.
 *  Fleet only: the cycle stays as registered for the line (a fleet band may span a cycle change,
 *  which moves no vehicle); tightening the cycle is the user's call (mergeWithNext). */
export interface FleetDensity { minMinutes: number; abs: number; ofPeak: number; keepEdges: boolean }
export const FLEET_DENSITY: Record<Exclude<ToleranceLevel, 0>, FleetDensity> = {
  1: { minMinutes: 90,  abs: 0, ofPeak: 0.10, keepEdges: true },
  2: { minMinutes: 150, abs: 1, ofPeak: 0.25, keepEdges: true },
  3: { minMinutes: 210, abs: 2, ofPeak: 0.35, keepEdges: false },
}
const PEAK_SHARE = 0.7

// Block assignment (Fase 3): when trying to fit a trip into an already-open block, how much
// to "tighten" that block's previous trip before giving up and opening a new block.
export const DEFAULT_MANEUVER_MARGIN_MINUTES = 3

function rideCycleMinutes(w: GenWindow): number {
  return w.outboundMinutes + w.inboundMinutes
}

/** Groups consecutive, fully-known rows whose ride cycle (ida+volta only —
 *  stop/turnback intervals don't count) stays within `toleranceMinutes` of
 *  every other member already in the group: a row joins only if the group's
 *  resulting max−min ride-cycle span (including the row) would still fit
 *  within the tolerance. Comparing against a single frozen "anchor" (e.g.
 *  whichever row started the group) isn't enough — pulling one more row into
 *  an earlier group can change which row starts the *next* group, which can
 *  make a larger tolerance produce *more* groups than a smaller one for the
 *  same input. Bounding by the whole group's span avoids that: a group valid
 *  at a given tolerance stays valid at any larger tolerance, so raising the
 *  tolerance never increases the group count. It also still rules out the
 *  creep a running "furthest point reached so far" comparison would allow —
 *  a chain of small steps can't drift the group past the stated tolerance
 *  either. The group's final value is the member with the largest ride
 *  cycle, taken whole (never mixes ida from one row with volta from
 *  another). Rows with any unknown side never start or join a group — a
 *  tolerance match against a 0 placeholder isn't a real match. */
export function mergeByTolerance(rows: GenWindow[], toleranceMinutes: number): GenWindow[] {
  if (toleranceMinutes <= 0) return rows

  const merged: GenWindow[] = []
  let groupMin = NaN
  let groupMax = NaN

  for (const row of rows) {
    const bothKnown     = row.outboundKnown && row.inboundKnown
    const last          = merged[merged.length - 1]
    const lastBothKnown = !!last && last.outboundKnown && last.inboundKnown
    const rideCycle      = rideCycleMinutes(row)
    const nextMin         = Math.min(groupMin, rideCycle)
    const nextMax         = Math.max(groupMax, rideCycle)

    if (bothKnown && lastBothKnown && nextMax - nextMin <= toleranceMinutes) {
      if (rideCycle > rideCycleMinutes(last)) {
        merged[merged.length - 1] = { ...row, from: last.from, to: row.to }
      } else {
        last.to = row.to
      }
      groupMin = nextMin
      groupMax = nextMax
      continue
    }

    merged.push({ ...row })
    if (bothKnown) { groupMin = rideCycle; groupMax = rideCycle }
  }

  return merged
}

// Target occupancy fleet sizing assumes: don't run a vehicle any fuller than
// this, on average, during the hour.
const TARGET_OCCUPANCY = 0.8

// See docs/proposal/vehicle-plan-fleet-window-redesign.md — a fleet band shorter
// than this never survives on its own unless it's an actual peak (higher than its
// same-cycle neighbors); a brief dip gets absorbed into the sturdier neighbor
// instead of fragmenting the day into one window per noisy hour of demand.
const DEFAULT_STABILIZATION_MINUTES = 60

/** Vehicles needed to carry one hour's peak demand (worse of ida/volta — a vehicle
 *  serves both directions in sequence, so it has to cover whichever leg is
 *  heavier) without exceeding TARGET_OCCUPANCY on average, at the given cycle
 *  duration. Capacity is further inflated by the line's renewalIndex (mid-route
 *  turnover measured from bilhetagem x GPS conciliation, see TransitLine.metrics
 *  — a single line-level figure, not broken down by direction) — heavy turnover
 *  carries more total riders per trip than the seat count alone would suggest,
 *  so it needs fewer vehicles to match the same demand. `hasAnyDemand` gates the
 *  old flat cycle/15 heuristic: it only applies when the LINE has no demand
 *  curve at all to size from (still common — most lines don't have demand
 *  imported yet); an hour with zero/missing demand on a line that otherwise has
 *  a curve is real signal (e.g. a genuinely quiet overnight hour), not missing
 *  data — it sizes to the floor of 1 vehicle, not the flat guess. */
function fleetNeededForHour(
  hour:            number,
  cycleTotal:      number,
  demand:          Partial<Record<Direction, Record<string, number>>>,
  vehicleCapacity: number,
  renewalIndex:    number,
  hasAnyDemand:    boolean,
  noServiceHours:  Set<number> = new Set(),
): number {
  if (noServiceHours.has(hour)) return 0
  if (cycleTotal <= 0) return 1
  if (!hasAnyDemand) return Math.max(1, Math.round(cycleTotal / 15))

  const capacityPerTrip = vehicleCapacity * TARGET_OCCUPANCY * (1 + renewalIndex / 100)
  const tripsPerHourNeeded = Math.max(...(['OUTBOUND', 'INBOUND'] as Direction[]).map(dir => {
    const v = demand[dir]?.[String(hour)] ?? 0
    return capacityPerTrip > 0 ? v / capacityPerTrip : 0
  }))
  if (tripsPerHourNeeded <= 0) return 1

  return Math.max(1, Math.ceil(tripsPerHourNeeded * cycleTotal / 60))
}

// a stretch without demand this long between two hours with demand is a real pause in the line's
// service (a peak-only line between its peaks); a shorter one is taken for noise in the data
const MIN_NO_SERVICE_HOURS = 2

/** Hours the line runs no vehicle: stretches of at least MIN_NO_SERVICE_HOURS with no demand in
 *  either direction, with demand before and after them — never the start or end of the day,
 *  which the operation hours (opStart/opEnd) decide. */
function noServiceHours(demand: Partial<Record<Direction, Record<string, number>>>): Set<number> {
  const busy = (h: number) => (['OUTBOUND', 'INBOUND', 'CIRCULAR'] as Direction[]).some(d => (demand[d]?.[String(h)] ?? 0) > 0)
  const hours = new Set<number>()
  let run: number[] = []
  let seenBusy = false
  for (let h = 0; h < 24; h++) {
    if (!busy(h)) { if (seenBusy) run.push(h); continue }
    if (run.length >= MIN_NO_SERVICE_HOURS) run.forEach(x => hours.add(x))
    run = []
    seenBusy = true
  }
  return hours
}

function findCycleRow(rows: GenWindow[], slot: number): GenWindow | undefined {
  return rows.find(w => slot >= w.from && slot < w.to) ?? rows.find(w => slot >= w.from && slot <= w.to)
}

interface FleetSlot { from: number; to: number; cycleRowId: string; fleet: number; row: GenWindow }

function coalesceFleetSlots(slots: FleetSlot[]): FleetSlot[] {
  const rows: FleetSlot[] = []
  for (const s of slots) {
    const last = rows[rows.length - 1]
    if (last && last.cycleRowId === s.cycleRowId && last.fleet === s.fleet) last.to = s.to
    else rows.push({ ...s })
  }
  return rows
}

/** Hysteresis: a band shorter than `stabilizationMinutes` only survives as-is if
 *  it's a real peak (fleet higher than its same-cycle neighbors — brief peaks are
 *  never smoothed away). A brief dip gets absorbed into the sturdier neighbor —
 *  never the other way around, never silently shrinking coverage — and never
 *  crosses a real cycle boundary (only merges neighbors sharing the same
 *  `cycleRowId`, since a fleet band can never mix two different cycles). */
function applyFleetHysteresis(bands: FleetSlot[], stabilizationMinutes: number): FleetSlot[] {
  let result = bands.map(b => ({ ...b }))
  let changed = true
  while (changed) {
    changed = false
    for (let i = 0; i < result.length; i++) {
      const band = result[i]
      const durationMinutes = (band.to - band.from) * 60
      if (durationMinutes >= stabilizationMinutes) continue

      const prev = result[i - 1]
      const next = result[i + 1]
      const prevOk = !!prev && prev.cycleRowId === band.cycleRowId && prev.fleet >= band.fleet
      const nextOk = !!next && next.cycleRowId === band.cycleRowId && next.fleet >= band.fleet
      if (!prevOk && !nextOk) continue // no compatible neighbor to absorb into — keep it (it's a peak, or isolated by the cycle boundary)

      const target = prevOk && nextOk ? (prev!.fleet >= next!.fleet ? prev! : next!) : (prevOk ? prev! : next!)
      target.from = Math.min(target.from, band.from)
      target.to   = Math.max(target.to,   band.to)
      result = result.filter(b => b !== band)
      changed = true
      break
    }
  }
  return coalesceFleetSlots(result)
}

/** Replaces the old estimateFleetCounts: decides the SHAPE of the fleet windows
 *  from demand, not from cycle — see
 *  docs/proposal/vehicle-plan-fleet-window-redesign.md. `cycleRows` is the
 *  already-closed cycle timeline (buildUnifiedWindows → absorbPartialGaps →
 *  mergeByTolerance) and only acts as a constraint here: a fleet band always
 *  stays contained within a single cycle row, never crosses a cycle change —
 *  only demand decides WHERE to cut within an otherwise-stable cycle stretch. */
export function deriveFleetBands(
  cycleRows:            GenWindow[],
  demand:               Partial<Record<Direction, Record<string, number>>>,
  vehicleCapacity:      number,
  renewalIndex:         number = 0,
  stabilizationMinutes: number = DEFAULT_STABILIZATION_MINUTES,
): GenWindow[] {
  if (cycleRows.length === 0) return cycleRows
  const hasAnyDemand = Object.keys(demand.OUTBOUND ?? {}).length > 0 || Object.keys(demand.INBOUND ?? {}).length > 0

  const noService = hasAnyDemand ? noServiceHours(demand) : new Set<number>()
  const slots: FleetSlot[] = []
  for (let slot = 0; slot < 24; slot += SLOT_STEP) {
    const row = findCycleRow(cycleRows, slot)
    if (!row) continue
    const cycleTotal = totalCycleMinutes(row)
    const fleet = fleetNeededForHour(Math.floor(slot), cycleTotal, demand, vehicleCapacity, renewalIndex, hasAnyDemand, noService)
    slots.push({ from: slot, to: slot + SLOT_STEP, cycleRowId: row.id, fleet, row })
  }

  const smoothed = applyFleetHysteresis(coalesceFleetSlots(slots), stabilizationMinutes)

  return smoothed.map(b => ({
    id:               crypto.randomUUID(),
    from:             b.from,
    to:               b.to,
    outboundMinutes:  b.row.outboundMinutes,
    outboundKnown:    b.row.outboundKnown,
    outboundInterval: b.row.outboundInterval,
    inboundMinutes:   b.row.inboundMinutes,
    inboundKnown:     b.row.inboundKnown,
    inboundInterval:  b.row.inboundInterval,
    fleetCount:       b.fleet,
    reservedFlow:             null,
    reservedOverrideMinutes:  null,
  }))
}

// ── fleet density (tolerance levels 1+) ──────────────────────────────────────

interface DensityBand { from: number; to: number; fleet: number; min: number; max: number; zone: 'pre' | 'core' | 'post' }

/** The fleet per half-hour slot smoothed to the density level — see FLEET_DENSITY. */
function smoothFleet(slots: { from: number; to: number; fleet: number }[], density: FleetDensity): number[] {
  const peak = Math.max(0, ...slots.map(s => s.fleet))
  const peakIdx  = slots.map((s, i) => s.fleet >= PEAK_SHARE * peak ? i : -1).filter(i => i >= 0)
  const firstPeak = peakIdx[0] ?? 0
  const lastPeak  = peakIdx[peakIdx.length - 1] ?? slots.length - 1
  const zoneOf = (i: number): DensityBand['zone'] =>
    !density.keepEdges ? 'core' : i < firstPeak ? 'pre' : i > lastPeak ? 'post' : 'core'

  let bands: DensityBand[] = []
  slots.forEach((s, i) => {
    const last = bands[bands.length - 1]
    const zone = zoneOf(i)
    if (last && last.to === s.from && last.fleet === s.fleet && last.zone === zone) last.to = s.to
    else bands.push({ from: s.from, to: s.to, fleet: s.fleet, min: s.fleet, max: s.fleet, zone })
  })

  const allowance = Math.max(density.abs, density.ofPeak * peak)
  const adjacent  = (a: DensityBand, b: DensityBand) => a.to === b.from && a.zone === b.zone
  const merge = (i: number) => {
    const a = bands[i], b = bands[i + 1]
    bands = [...bands.slice(0, i), {
      from: a.from, to: b.to, fleet: Math.max(a.fleet, b.fleet),
      min: Math.min(a.min, b.min), max: Math.max(a.max, b.max), zone: a.zone,
    }, ...bands.slice(i + 2)]
  }

  // 1) close fleets merge, the closest pair first (then the shortest) — bounded by the span of
  //    every fleet already merged in, so a chain of small steps can't creep past the allowance
  for (;;) {
    let best = -1, bestSpan = Infinity, bestLen = Infinity
    for (let i = 0; i < bands.length - 1; i++) {
      const a = bands[i], b = bands[i + 1]
      if (!adjacent(a, b)) continue
      // service or no service is a different call from 3 or 4 vehicles: a band without fleet
      // never merges with one that has it here (only a short one is filled, below)
      if ((a.max === 0) !== (b.max === 0)) continue
      const span = Math.max(a.max, b.max) - Math.min(a.min, b.min)
      const len  = b.to - a.from
      if (span <= allowance && (span < bestSpan || (span === bestSpan && len < bestLen))) { best = i; bestSpan = span; bestLen = len }
    }
    if (best < 0) break
    merge(best)
  }

  // 2) short dips are lifted into their closest higher neighbor, the shortest first
  for (;;) {
    let best = -1, into = 0, bestLen = Infinity
    bands.forEach((b, i) => {
      const len = (b.to - b.from) * 60
      if (len >= density.minMinutes || len >= bestLen) return
      const prev = bands[i - 1], next = bands[i + 1]
      const up = [prev && adjacent(prev, b) && prev.fleet > b.fleet ? prev : null, next && adjacent(b, next) && next.fleet > b.fleet ? next : null]
      const target = up[0] && up[1] ? (up[0].fleet <= up[1].fleet ? -1 : 1) : up[0] ? -1 : up[1] ? 1 : 0
      if (target === 0) return
      best = i; into = target; bestLen = len
    })
    if (best < 0) break
    merge(into < 0 ? best - 1 : best)
  }

  return slots.map(s => bands.find(b => s.from >= b.from && s.to <= b.to)!.fleet)
}

/** Generation windows from the cycle rows (as registered) and the fleet smoothed to the
 *  density level: one window per stretch with the same cycle row and the same fleet. */
function densityWindows(
  cycleRows:       GenWindow[],
  demand:          Partial<Record<Direction, Record<string, number>>>,
  vehicleCapacity: number,
  renewalIndex:    number,
  density:         FleetDensity,
): GenWindow[] {
  const hasAnyDemand = Object.keys(demand.OUTBOUND ?? {}).length > 0 || Object.keys(demand.INBOUND ?? {}).length > 0
  const noService = hasAnyDemand ? noServiceHours(demand) : new Set<number>()
  const slots: { from: number; to: number; fleet: number; row: GenWindow }[] = []
  for (let slot = 0; slot < 24; slot += SLOT_STEP) {
    const row = findCycleRow(cycleRows, slot)
    if (!row) continue
    const fleet = fleetNeededForHour(Math.floor(slot), totalCycleMinutes(row), demand, vehicleCapacity, renewalIndex, hasAnyDemand, noService)
    slots.push({ from: slot, to: slot + SLOT_STEP, fleet, row })
  }
  const fleets = smoothFleet(slots, density)

  const out: GenWindow[] = []
  let lastRow: GenWindow | null = null
  slots.forEach((s, i) => {
    const last = out[out.length - 1]
    if (last && lastRow === s.row && last.to === s.from && last.fleetCount === fleets[i]) { last.to = s.to; return }
    lastRow = s.row
    out.push({
      id:               crypto.randomUUID(),
      from:             s.from,
      to:               s.to,
      outboundMinutes:  s.row.outboundMinutes,
      outboundKnown:    s.row.outboundKnown,
      outboundInterval: s.row.outboundInterval,
      inboundMinutes:   s.row.inboundMinutes,
      inboundKnown:     s.row.inboundKnown,
      inboundInterval:  s.row.inboundInterval,
      fleetCount:       fleets[i],
      reservedFlow:             null,
      reservedOverrideMinutes:  null,
    })
  })
  return out
}

/** The windows' fleet over the operation (opStart–opEnd, minutes of the day): the fleet of each
 *  stretch, in order (consecutive windows with the same fleet count as one), how many times it
 *  changes and the vehicle-hours it adds up to. */
export function fleetProfile(windows: GenWindow[], opStart = 0, opEnd = 24 * 60): { sequence: number[]; changes: number; vehicleHours: number } {
  const sequence: number[] = []
  let vehicleHours = 0
  for (const w of [...windows].sort((a, b) => a.from - b.from)) {
    const hours = Math.min(w.to, opEnd / 60) - Math.max(w.from, opStart / 60)
    if (hours <= 0) continue
    if (sequence[sequence.length - 1] !== w.fleetCount) sequence.push(w.fleetCount)
    vehicleHours += w.fleetCount * hours
  }
  return { sequence, changes: Math.max(0, sequence.length - 1), vehicleHours }
}

// The parts of TransitLine.metrics the generator seeds from (demand is not in the zod schema yet,
// see TransitLine.metrics in transit.prisma).
export interface LineGenMetrics {
  windows?:      Record<string, Partial<Record<Direction, CycleWindow[]>>>
  demand?:       Record<string, Partial<Record<Direction, Record<string, number>>>>
  renewalIndex?: Partial<Record<Direction | 'overall', number>>
}

/** The demand a line is sized with: the first day type of the chain with demand recorded —
 *  on a special plan, its base day type's when the line has none of its own (Férias/Especial
 *  rarely get one). `fromFallback` tells a later day type of the chain was used. */
export function lineDemandFor(
  metrics:  LineGenMetrics | null | undefined,
  dayTypes: DayTypeCodes | null | undefined,
): { demand: Partial<Record<Direction, Record<string, number>>>; fromFallback: boolean } {
  const chain = dayTypeChain(dayTypes)
  for (let i = 0; i < chain.length; i++) {
    const d = metrics?.demand?.[chain[i]]
    if (d && Object.keys(d).length > 0) return { demand: d, fromFallback: i > 0 }
  }
  return { demand: {}, fromFallback: false }
}

/** A line's generation windows for a day type (chain), from its registered cycle windows and
 *  demand: unified ida/volta timeline → partial gaps absorbed → fleet per band from demand,
 *  smoothed to the tolerance (density) level — see FLEET_DENSITY. Windows and demand fall back
 *  along the chain (cycleWindowsFor, which ends in 'U' like resolveCycleWindow does;
 *  lineDemandFor). */
export function seedLineWindows(
  metrics:         LineGenMetrics | null | undefined,
  dayTypes:        DayTypeCodes,
  tolerance:       ToleranceLevel,
  vehicleCapacity: number,
): GenWindow[] {
  const rows       = lineCycleRows(metrics, dayTypes)
  const { demand } = lineDemandFor(metrics, dayTypes)
  const renewal    = metrics?.renewalIndex?.overall ?? 0
  return tolerance === 0
    ? deriveFleetBands(rows, demand, vehicleCapacity, renewal)
    : densityWindows(rows, demand, vehicleCapacity, renewal, FLEET_DENSITY[tolerance])
}

/** The goal planning's bands: cycle rows merged within `cycleToleranceMinutes` (mergeByTolerance)
 *  and the hour-by-hour fleet — the generator's former "Baixa" tolerance, kept as the goal
 *  analysis was calibrated on it. */
export function seedLineWindowsByCycle(
  metrics:               LineGenMetrics | null | undefined,
  dayTypes:              DayTypeCodes,
  cycleToleranceMinutes: number,
  vehicleCapacity:       number,
): GenWindow[] {
  const rows       = mergeByTolerance(lineCycleRows(metrics, dayTypes), cycleToleranceMinutes)
  const { demand } = lineDemandFor(metrics, dayTypes)
  return deriveFleetBands(rows, demand, vehicleCapacity, metrics?.renewalIndex?.overall ?? 0)
}

function lineCycleRows(metrics: LineGenMetrics | null | undefined, dayTypes: DayTypeCodes): GenWindow[] {
  const windowsForDay = cycleWindowsFor(metrics, dayTypes) as Partial<Record<Direction, CycleWindow[]>> | undefined
  return absorbPartialGaps(buildUnifiedWindows(windowsForDay?.OUTBOUND ?? [], windowsForDay?.INBOUND ?? []))
}

/** Passengers per vehicle the generator sizes a line's supply with: the planning settings'
 *  capacity of the line's preferred vehicle type, else of STANDARD. */
export function lineVehicleCapacity(
  capacityByType: Record<VehicleTypeValue, number>,
  preferredType:  VehicleTypeValue | null | undefined,
): number {
  return capacityByType[preferredType ?? 'STANDARD']
}

/** Updates a single row's `from` or `to`, pushing the touching boundary of
 *  its immediate neighbor to match (increasing this row's `to` past the next
 *  row's `from` moves the next row's `from` forward too — that's the only
 *  way two adjacent rows share an edge). Rejected (no-op) whenever it would
 *  invert a row — this row's own `to` going below its own `from` (or vice
 *  versa for `from`), or the push inverting the neighbor it touches. That's
 *  a merge, not a boundary drag — callers should use mergeWithNext /
 *  splitWindow for that instead of dragging a whole window out of
 *  existence. Only ever touches the edited row and its one neighbor; never
 *  cascades further than that. */
export function updateWindowBoundary(
  rows:     GenWindow[],
  index:    number,
  field:    'from' | 'to',
  rawValue: number,
): GenWindow[] {
  const row = rows[index]
  if (!row) return rows

  if (field === 'to') {
    if (rawValue < row.from) return rows
    const next = rows[index + 1]
    if (next && rawValue > next.to) return rows
    const result = rows.map(r => ({ ...r }))
    result[index] = { ...row, to: rawValue }
    if (next) result[index + 1] = { ...next, from: rawValue }
    return result
  } else {
    if (rawValue > row.to) return rows
    const prev = rows[index - 1]
    if (prev && rawValue < prev.from) return rows
    const result = rows.map(r => ({ ...r }))
    result[index] = { ...row, from: rawValue }
    if (prev) result[index - 1] = { ...prev, to: rawValue }
    return result
  }
}

/** Per-row flags for whether its `from`/`to` cleanly touches its neighbor
 *  (or, for the first/last row, the fixed day boundary at 0/24). Deleting a
 *  window can open a gap between what's now-adjacent rows — rather than
 *  guessing how to close it, the UI surfaces it here so the planner can fix
 *  it deliberately (drag a boundary, or re-split/merge). */
export interface BoundaryFlags { fromMismatch: boolean; toMismatch: boolean }

export function computeBoundaryFlags(rows: GenWindow[]): BoundaryFlags[] {
  return rows.map((row, i) => {
    const prev = rows[i - 1]
    const next = rows[i + 1]
    return {
      fromMismatch: i === 0               ? row.from !== 0  : row.from !== prev.to,
      toMismatch:   i === rows.length - 1 ? row.to   !== 24 : row.to   !== next.from,
    }
  })
}

/** Merge a row with the next one. Default cycle times become the max of the
 *  two (never silently shrink a window's assumed duration); fleet count takes
 *  the larger of the two for the same reason (merging into a bigger window
 *  should never silently drop coverage down to the smaller one's fleet) —
 *  both stay user-editable after the merge. A side is only "known" in the
 *  merged row if it was known on at least one of the two — max() already
 *  picks the real value over a 0 placeholder in that case. */
export function mergeWithNext(rows: GenWindow[], index: number): GenWindow[] {
  if (index < 0 || index >= rows.length - 1) return rows
  const a = rows[index]
  const b = rows[index + 1]
  const merged: GenWindow = {
    id:               crypto.randomUUID(),
    from:             a.from,
    to:               b.to,
    outboundMinutes:  Math.max(a.outboundMinutes,  b.outboundMinutes),
    outboundKnown:    a.outboundKnown || b.outboundKnown,
    outboundInterval: Math.max(a.outboundInterval, b.outboundInterval),
    inboundMinutes:   Math.max(a.inboundMinutes,   b.inboundMinutes),
    inboundKnown:     a.inboundKnown || b.inboundKnown,
    inboundInterval:  Math.max(a.inboundInterval,  b.inboundInterval),
    fleetCount:       Math.max(a.fleetCount, b.fleetCount),
    // Merging two reserved-flow windows into one keeps the flag only when both
    // agree on which direction is real — a mismatch (or either side normal)
    // just falls back to normal, same "never fabricate" rule as elsewhere here.
    reservedFlow:             a.reservedFlow && a.reservedFlow === b.reservedFlow ? a.reservedFlow : null,
    reservedOverrideMinutes:  null,
  }
  return [...rows.slice(0, index), merged, ...rows.slice(index + 2)]
}

/** Split a row at its midpoint (snapped to the half-hour). Both halves start
 *  out identical to the original row — same cycle times, same fleet — and are
 *  independently editable afterward. */
export function splitWindow(rows: GenWindow[], index: number): GenWindow[] {
  const row = rows[index]
  if (!row) return rows
  const mid = Math.round(((row.from + row.to) / 2) * 2) / 2
  if (mid <= row.from || mid >= row.to) return rows
  const first:  GenWindow = { ...row, id: crypto.randomUUID(), to: mid }
  const second: GenWindow = { ...row, id: crypto.randomUUID(), from: mid }
  return [...rows.slice(0, index), first, second, ...rows.slice(index + 1)]
}

/** "Closes" the frequency: if the round trip doesn't divide evenly by the
 *  fleet count (a fractional/broken frequency), pads `inboundInterval` with
 *  whatever's missing to reach the next multiple — always adding time to the
 *  volta turnback interval, never shortening anything and never touching the
 *  travel-time cycle fields, so the frequency becomes a clean whole-minute
 *  figure. No-op if it's already closed. */
export function closeFrequency(rows: GenWindow[], index: number): GenWindow[] {
  const row = rows[index]
  if (!row || row.fleetCount <= 0) return rows
  const total     = totalCycleMinutes(row)
  const remainder = total % row.fleetCount
  if (remainder === 0) return rows
  const toAdd = row.fleetCount - remainder
  return rows.map((r, i) => i === index ? { ...r, inboundInterval: r.inboundInterval + toAdd } : r)
}

// ── oferta × demanda ──────────────────────────────────────────────────────────

function windowCoveringHour(rows: GenWindow[], hour: number): GenWindow | undefined {
  return rows.find(w => hour >= w.from && hour < w.to)
}

// Fraction of [hour*60, hour*60+60) that falls inside [opStart, opEnd) — used to
// weight an hour's bar by how much of it is actually operated, instead of an
// all-or-nothing test on the hour's midpoint (which zeroed out, e.g., the 04h
// bar entirely for a 04:50 start even though 10' of it are operated). Any
// nonzero overlap is floored to 30' — this is a rate approximation, not a
// count of discrete trips, so a sliver of overlap (a handful of minutes)
// shouldn't read as a sliver of a bar.
function hourCoverage(hour: number, opStartMinutes: number, opEndMinutes: number): number {
  const hourStart = hour * 60
  const hourEnd   = hourStart + 60
  const overlap   = Math.max(0, Math.min(hourEnd, opEndMinutes) - Math.max(hourStart, opStartMinutes))
  return overlap > 0 ? Math.max(overlap, 30) / 60 : 0
}

/** oferta(hour) = (round trips/hour for one direction) × capacity per trip,
 *  weighted by the fraction of that hour actually within [opStart, opEnd).
 *  One vehicle produces exactly one outbound + one inbound departure per full
 *  cycle, so trips/hour — and capacity per trip, since renewalIndex is a
 *  single line-level figure — is the same for both directions. */
export function computeOfertaSeries(
  rows:             GenWindow[],
  vehicleCapacity:  number,
  renewalIndex:     number,
  opStartMinutes:   number,
  opEndMinutes:     number,
): Partial<Record<Direction, Record<number, number>>> {
  const result: Partial<Record<Direction, Record<number, number>>> = { OUTBOUND: {}, INBOUND: {} }
  const capacityPerTrip = vehicleCapacity * (1 + renewalIndex / 100)

  for (let hour = 0; hour < 24; hour++) {
    const coverage = hourCoverage(hour, opStartMinutes, opEndMinutes)
    const w        = windowCoveringHour(rows, hour + 0.5)

    for (const dir of ['OUTBOUND', 'INBOUND'] as Direction[]) {
      if (coverage <= 0 || !w) { result[dir]![hour] = 0; continue }
      const cycleTotal   = totalCycleMinutes(w)
      const tripsPerHour = cycleTotal > 0 ? (w.fleetCount * 60) / cycleTotal : 0
      result[dir]![hour] = Math.round(tripsPerHour * capacityPerTrip * coverage)
    }
  }

  return result
}

/** Rough estimate for the modal's live preview footer — deliberately not the
 *  real scheduling algorithm (see generateSchedule below): cheap enough to
 *  recompute on every window edit, good enough to sanity-check a
 *  configuration before actually generating. */
export function estimateGeneration(
  rows:           GenWindow[],
  opStartMinutes: number,
  opEndMinutes:   number,
): { trips: number; peakFleet: number } {
  let trips     = 0
  let peakFleet = 0

  for (const w of rows) {
    peakFleet = Math.max(peakFleet, w.fleetCount)
    const bandStart   = Math.max(w.from * 60, opStartMinutes)
    const bandEnd     = Math.min(w.to   * 60, opEndMinutes)
    const bandMinutes = Math.max(0, bandEnd - bandStart)
    const cycleTotal  = totalCycleMinutes(w)
    if (cycleTotal <= 0) continue
    const roundTrips = (bandMinutes / cycleTotal) * w.fleetCount
    trips += roundTrips * 2 // ida + volta
  }
  return { trips: Math.round(trips), peakFleet }
}

// ── real generation (Stage 1 — schedule grid) ───────────────────────────────────
//
// Three-step pipeline, kept as separate exported functions so each is
// independently testable: generateRounds (frequency + trip structure,
// steps 1–2) → assignRoundsToBlocks (block assignment, step 3).
// HOLD/DEPOT resolution (step 4) is deliberately NOT here — it needs live
// locality/depot/travel-time data this file has no access to (pure, no
// fetch), so it's resolved by the modal after calling generateSchedule().

export interface GeneratedLeg {
  direction:        Direction
  departureMinutes: number
  arrivalMinutes:   number
  // true when this leg falls in a band whose reservedFlow marks the OTHER
  // direction as the one actually operated — this leg is a deadrun
  // (DISPLACEMENT), not a passenger trip. See GenWindow.reservedFlow.
  isDeadrun:        boolean
}

/** One full round-trip: either 2 legs (anchor direction + its pair — the
 *  common OUTBOUND/INBOUND case) or 1 leg (CIRCULAR-only lines, which have no
 *  separate return leg to pair against). `readyAgainMinutes` is when the
 *  vehicle that just did this round could depart on another one — the last
 *  leg's arrival plus its own trailing turnback interval — used to decide
 *  block placement in assignRoundsToBlocks. */
export interface GeneratedRound {
  id:                string
  legs:              GeneratedLeg[]
  readyAgainMinutes: number
  // the vehicle ends its day after this round away from where the next one would start (the
  // paired leg was dropped — see generateRounds' end-direction trim): no round follows it in a block
  closesBlock?:      boolean
  // the first round after a band without fleet (service paused): its vehicle may come from the
  // other terminal, repositioned by a deadrun (assignRoundsToBlocks)
  afterGap?:         boolean
  // set on a round placed to cover a GenAnchor — how far it can still move (minutes) and keep
  // every anchor it covers inside its window; later passes (block assignment, multiline
  // interleave) must stay within it
  slack?:            { early: number; late: number }
}

/** A Marco (LineServiceRequirement) as the generator sees it: some passenger leg of `direction` must reach the
 *  reference point within [from, to]. `fraction` is where that point sits along the leg —
 *  0 = its departure, 1 = its arrival, in between for an intermediate stop (proportional to
 *  the route's legs, see routeStopFractions in @nyx/schemas). */
export interface GenAnchor {
  id:        string
  label:     string
  direction: Direction
  fraction:  number
  from:      number
  to:        number
}

// how much an anchor may stretch/compress the headways around it (relative to the span it's
// spread over) before a reinforcement round is inserted instead
const MAX_ANCHOR_HEADWAY_STRETCH = 0.3

export interface GeneratedBlock {
  id:     string
  rounds: GeneratedRound[]
}

// Half-open on `to` (unlike resolveSlotWindow's inclusive-both-ends, built for
// half-hour-slot seeding) — a continuous minute-by-minute cursor needs an
// unambiguous single owner for the exact instant a band boundary falls on.
function windowAtMinutes(rows: GenWindow[], minutes: number): GenWindow | undefined {
  const slot = minutes / 60
  return rows.find(w => slot >= w.from && slot < w.to) ?? rows.find(w => slot >= w.from && slot <= w.to)
}

/** Builds one round (anchor leg + derived paired leg, or the lone anchor leg
 *  for circular-only lines) departing at `anchorDep` within `band`. Factored
 *  out of generateRounds so the periodic sweep and the end-of-day closing
 *  round (see below) build rounds identically. */
function buildRound(
  rows:               GenWindow[],
  band:               GenWindow,
  anchorDep:          number,
  firstTripDirection: Direction,
  pairedDirection:    Direction | null,
): GeneratedRound {
  // A band's reservedFlow names the direction actually operated — the other
  // direction, within that same band, is a deadrun rather than a passenger leg.
  const deadDirection = (b: GenWindow): Direction | null =>
    b.reservedFlow ? (b.reservedFlow === 'OUTBOUND' ? 'INBOUND' : 'OUTBOUND') : null

  const anchorArr = anchorDep + (firstTripDirection === 'INBOUND' ? band.inboundMinutes : band.outboundMinutes)
  const legs: GeneratedLeg[] = [{
    direction: firstTripDirection, departureMinutes: anchorDep, arrivalMinutes: anchorArr,
    isDeadrun: deadDirection(band) === firstTripDirection,
  }]

  let readyAgainMinutes: number
  if (pairedDirection) {
    const anchorTurnback = firstTripDirection === 'INBOUND' ? band.inboundInterval : band.outboundInterval
    const pairedDep   = anchorArr + anchorTurnback
    // the paired leg takes the cycle of the band it departs in — unless that band has no
    // known cycle for its direction (e.g. a 0-fleet band between peaks of a peak-only
    // line, with cycles registered only for the peaks): then the anchor's band's
    const departBand  = windowAtMinutes(rows, pairedDep)
    const knownThere  = departBand && (pairedDirection === 'INBOUND' ? departBand.inboundKnown : departBand.outboundKnown)
    const pairedBand  = knownThere ? departBand : band
    const pairedMinutes  = pairedDirection === 'INBOUND' ? pairedBand.inboundMinutes  : pairedBand.outboundMinutes
    const pairedTurnback = pairedDirection === 'INBOUND' ? pairedBand.inboundInterval : pairedBand.outboundInterval
    const pairedArr = pairedDep + pairedMinutes
    legs.push({
      direction: pairedDirection, departureMinutes: pairedDep, arrivalMinutes: pairedArr,
      isDeadrun: deadDirection(pairedBand) === pairedDirection,
    })
    readyAgainMinutes = pairedArr + pairedTurnback
  } else {
    const anchorTurnback = band.outboundInterval // circular-only lines reuse the outbound fields (see GenWindow)
    readyAgainMinutes = anchorArr + anchorTurnback
  }

  return { id: crypto.randomUUID(), legs, readyAgainMinutes }
}

/** Steps 1–2: generates the sequence of "rounds" (a full conceptual trip —
 *  outbound followed by inbound, or a single direction for circular lines)
 *  across the operating hours. Departures are placed by a continuous rate
 *  accumulator instead of a fixed per-round step: as time advances, progress
 *  toward the next departure accrues at `fleetCount / totalCycleMinutes`
 *  (rounds per minute) of whichever window covers that instant, and a
 *  departure fires the moment accumulated progress reaches 1 — carrying any
 *  leftover across a window boundary instead of resetting it there. A
 *  window's own frequency only ever governs the portion of time actually
 *  spent inside it, so a narrow high-frequency window can never be skipped
 *  by a coarser step inherited from the window before it, and a frequency
 *  change takes effect exactly at the boundary with no separate smoothing
 *  pass needed. `firstTripDirection` anchors which direction is generated in
 *  the periodic step — the round's other direction is always derived
 *  (anchor leg's arrival + turnback), never generated independently, because
 *  in continuous operation with N vehicles the return headway is
 *  automatically equal to the outbound one. `lastTripDirection` picks which
 *  leg the closing pass pulls onto `opEndMinutes`; when it equals
 *  `firstTripDirection`, every paired leg departing after that end is dropped
 *  (those vehicles recolhe from the far terminal), so nothing departs after
 *  the configured end. */
export function generateRounds(
  rows:               GenWindow[],
  opStartMinutes:     number,
  opEndMinutes:       number,
  firstTripDirection: Direction,
  lastTripDirection:  Direction,
  anchors:            GenAnchor[] = [],
  maneuverMarginMinutes: number = DEFAULT_MANEUVER_MARGIN_MINUTES,
): { rounds: GeneratedRound[]; warnings: string[] } {
  const warnings: string[] = []
  if (rows.length === 0 || opEndMinutes <= opStartMinutes) return { rounds: [], warnings }

  const pairedDirection: Direction | null =
    firstTripDirection === 'CIRCULAR' ? null : firstTripDirection === 'OUTBOUND' ? 'INBOUND' : 'OUTBOUND'

  const rounds: GeneratedRound[] = []
  const warnedBands = new Set<string>()
  let cursor = opStartMinutes
  let afterGap = false

  while (cursor <= opEndMinutes) {
    const band = windowAtMinutes(rows, cursor)
    if (!band) {
      warnings.push(`Sem janela configurada para o horário ${minutesToLabel(Math.round(cursor))}`)
      cursor += 30
      continue
    }

    const cycleTotal = totalCycleMinutes(band)
    const rate        = band.fleetCount > 0 && cycleTotal > 0 ? band.fleetCount / cycleTotal : 0
    // no fleet: service resumes right where the next band starts
    if (rate <= 0) { cursor = Math.max(cursor + 1, band.to * 60); afterGap = rounds.length > 0; continue }

    const anchorKnown = firstTripDirection === 'INBOUND' ? band.inboundKnown : band.outboundKnown
    if (!anchorKnown && !warnedBands.has(band.id)) {
      warnedBands.add(band.id)
      warnings.push(`Ciclo não confirmado na faixa ${hourToLabel(band.from)}–${hourToLabel(band.to)} — revise antes de gerar`)
    }

    const round = buildRound(rows, band, cursor, firstTripDirection, pairedDirection)
    rounds.push(afterGap ? { ...round, afterGap: true } : round)
    afterGap = false

    // Sweep forward from this departure, accumulating rate × time across
    // however many window boundaries it takes to reach one full round of
    // progress — never a single blind jump sized off this window's rate
    // alone. Walked by array index (not by re-looking-up the point in time)
    // so the boundary exactly at a window's `to` always advances to the next
    // row instead of re-matching the same row a point-lookup's inclusive
    // fallback would return there — index strictly increases every
    // iteration, so this can never loop forever.
    let remaining  = 1
    let segStart   = cursor
    let idx        = rows.indexOf(band)
    let nextCursor: number | null = null

    while (idx < rows.length) {
      const segBand        = rows[idx]
      const segCycleTotal  = totalCycleMinutes(segBand)
      const segRate        = segBand.fleetCount > 0 && segCycleTotal > 0 ? segBand.fleetCount / segCycleTotal : 0
      const segEnd          = segBand.to * 60

      if (segRate <= 0) {
        // a band without fleet pauses the service: progress doesn't carry over it, the next
        // departure is the first moment of the next band with fleet
        segStart = segEnd
        idx++
        while (idx < rows.length && !(rows[idx].fleetCount > 0 && totalCycleMinutes(rows[idx]) > 0)) { segStart = rows[idx].to * 60; idx++ }
        if (idx < rows.length) { nextCursor = Math.max(segStart, rows[idx].from * 60); afterGap = true }
        break
      }

      const capacity = (segEnd - segStart) * segRate
      if (capacity >= remaining) {
        nextCursor = segStart + remaining / segRate
        break
      }

      remaining -= capacity
      segStart    = segEnd
      idx++
    }

    // Whatever cuts the sweep short here — fleet too thin to finish another
    // full round before day's end, or simply no more window data — the loop
    // just stops. Nothing is fabricated at this point; the closing pass
    // below is what's responsible for making the last trip land on
    // opEndMinutes, by retiming what was already generated instead of
    // inventing a new round.
    if (nextCursor == null) break
    cursor = nextCursor
  }

  // Closing pass: the last trip of the day is always pulled to land exactly
  // on opEndMinutes (delayed or advanced, whichever it takes), same as an
  // operator manually nudging the printed schedule. Rather than concentrate
  // that whole shift into a single, conspicuously different final headway,
  // it's spread across every round that shares the last round's cycle
  // window (buildRound uses real window data throughout, so crossing into a
  // *different* window's frequency is never blended — only rounds within
  // the same still-open window get retimed together, evenly spaced between
  // the window's first natural departure and the new target for the last
  // one). Pulling the last trip earlier squeezes those headways: when the
  // squeeze would need more vehicles than the natural rounds did, rounds are
  // dropped from the window and the rest spread again, instead of letting the
  // block assignment open another vehicle.
  if (rounds.length > 0) {
    const lastRound = rounds[rounds.length - 1]
    const lastLegIndex = lastRound.legs.findIndex(l => l.direction === lastTripDirection)

    if (lastLegIndex !== -1) {
      const actualDep = lastRound.legs[lastLegIndex].departureMinutes
      const delta = opEndMinutes - actualDep

      if (Math.abs(delta) > 0.5) {
        const lastAnchorBand = windowAtMinutes(rows, lastRound.legs[0].departureMinutes)
        let suffixStart = rounds.length - 1
        if (lastAnchorBand) {
          while (suffixStart > 0) {
            const prevBand = windowAtMinutes(rows, rounds[suffixStart - 1].legs[0].departureMinutes)
            if (!prevBand || prevBand.id !== lastAnchorBand.id) break
            suffixStart--
          }
        }

        const k               = rounds.length - suffixStart
        const firstAnchorDep  = rounds[suffixStart].legs[0].departureMinutes
        const targetAnchorDep = lastRound.legs[0].departureMinutes + delta
        // Only a chronological-order guard against whatever round precedes the
        // suffix in the array (a different window/vehicle slot entirely, so its
        // readyAgainMinutes has no bearing here — departure order is all that
        // matters for assignRoundsToBlocks downstream).
        const floorGuard      = suffixStart > 0 ? rounds[suffixStart - 1].legs[0].departureMinutes : -Infinity

        if (targetAnchorDep >= floorGuard && (k === 1 || targetAnchorDep >= firstAnchorDep)) {
          const spread = (count: number): GeneratedRound[] => Array.from({ length: count }, (_, i) => {
            const newAnchorDep = count === 1 ? targetAnchorDep : firstAnchorDep + (i / (count - 1)) * (targetAnchorDep - firstAnchorDep)
            const band = windowAtMinutes(rows, newAnchorDep) ?? lastAnchorBand
            return band ? buildRound(rows, band, newAnchorDep, firstTripDirection, pairedDirection) : rounds[suffixStart + i]
          })

          const before = rounds.slice(0, suffixStart)
          let retimed  = spread(k)
          if (delta < 0) {
            const vehicles = (rs: GeneratedRound[]) => assignRoundsToBlocks(rs, maneuverMarginMinutes).length
            const allowed  = vehicles(rounds)
            // two rounds at least: the window's first departure and the last trip of the day
            for (let count = k; count >= 2; count--) {
              const candidate = spread(count)
              if (vehicles([...before, ...candidate]) <= allowed) { retimed = candidate; break }
            }
          }
          rounds.splice(suffixStart, k, ...retimed)

          for (const r of retimed) {
            const band = windowAtMinutes(rows, r.legs[0].departureMinutes) ?? lastAnchorBand
            if (!band) continue
            const anchorKnown = firstTripDirection === 'INBOUND' ? band.inboundKnown : band.outboundKnown
            if (!anchorKnown && !warnedBands.has(band.id)) {
              warnedBands.add(band.id)
              warnings.push(`Ciclo não confirmado na faixa ${hourToLabel(band.from)}–${hourToLabel(band.to)} — revise antes de gerar`)
            }
          }

          const dropped = k - retimed.length
          if (dropped > 0) {
            warnings.push(
              `${dropped} ${dropped > 1 ? 'voltas retiradas' : 'volta retirada'} no fim do dia para a última viagem sair às `
              + `${minutesToLabel(Math.round(opEndMinutes))} sem exigir mais um carro`,
            )
          }
          warnings.push(
            `Última viagem (${DIR_LABEL_INTERNAL[lastTripDirection]}) ${delta > 0 ? 'atrasada' : 'adiantada'} em `
            + `${Math.round(Math.abs(delta))}min para bater com o fim do horário configurado (${minutesToLabel(Math.round(opEndMinutes))})`
            + (retimed.length > 1 ? ` — frequência redistribuída entre as últimas ${retimed.length} viagens dessa faixa` : ''),
          )
        } else {
          warnings.push(
            `Não foi possível ajustar a última viagem ao horário de fim configurado (${minutesToLabel(Math.round(opEndMinutes))}) `
            + `sem sobrepor a viagem anterior — aumente a frota nas janelas finais (aba Janelas) para reduzir esse intervalo`,
          )
        }
      }
    }
  }

  if (anchors.length > 0 && rounds.length > 0) {
    applyAnchors(rows, rounds, anchors, firstTripDirection, pairedDirection, warnings)
  }

  // Ending in the start direction: the closing pass put the last anchor-direction trip on
  // opEndMinutes; a paired leg departing after it would be a trip past the configured end, so it's
  // dropped and that vehicle recolhe from the far terminal (closesBlock) instead of running it.
  if (pairedDirection && lastTripDirection === firstTripDirection) {
    for (let i = 0; i < rounds.length; i++) {
      const r = rounds[i]
      if (r.legs.length < 2 || r.legs[1].departureMinutes <= opEndMinutes + 0.5) continue
      rounds[i] = { ...r, legs: [r.legs[0]], readyAgainMinutes: r.legs[0].arrivalMinutes, closesBlock: true }
    }
  }

  const lastRoundFinal = rounds[rounds.length - 1]
  const lastLegDirection = lastRoundFinal?.legs[lastRoundFinal.legs.length - 1]?.direction
  if (lastLegDirection && lastLegDirection !== lastTripDirection) {
    warnings.push(
      `A última viagem gerada é de ${DIR_LABEL_INTERNAL[lastLegDirection]}, não ${DIR_LABEL_INTERNAL[lastTripDirection]} como configurado`,
    )
  }

  return { rounds, warnings }
}

const DIR_LABEL_INTERNAL: Record<Direction, string> = { OUTBOUND: 'Ida', INBOUND: 'Volta', CIRCULAR: 'Circular' }

/** Anchors pass — generalizes the closing pass above: each anchor not already covered pulls
 *  the round closest to its window into it, spreading the shift linearly back to the nearest
 *  fixed round on each side (the day's first/last round, or a round already pinned by another
 *  anchor), so the headways bend gradually instead of one gap absorbing it all. When that
 *  would stretch the headways too much (MAX_ANCHOR_HEADWAY_STRETCH), or the closest round is
 *  itself fixed, a reinforcement round is inserted at the window instead. Mutates `rounds`. */
function applyAnchors(
  rows:               GenWindow[],
  rounds:             GeneratedRound[],
  anchors:            GenAnchor[],
  firstTripDirection: Direction,
  pairedDirection:    Direction | null,
  warnings:           string[],
): void {
  const windowText = (a: GenAnchor) =>
    a.from === a.to ? minutesToLabel(Math.round(a.from)) : `${minutesToLabel(Math.round(a.from))}–${minutesToLabel(Math.round(a.to))}`
  const anchorDep = (r: GeneratedRound) => r.legs[0].departureMinutes
  const timeAt = (r: GeneratedRound, a: GenAnchor): number | null => {
    const leg = r.legs.find(l => l.direction === a.direction && !l.isDeadrun)
    return leg ? leg.departureMinutes + a.fraction * (leg.arrivalMinutes - leg.departureMinutes) : null
  }
  const build = (dep: number, fallback: GenWindow) =>
    buildRound(rows, windowAtMinutes(rows, dep) ?? fallback, dep, firstTripDirection, pairedDirection)
  // anchor-leg departure that puts the anchor's leg at `target` — a few fixed-point steps,
  // since the leg times depend on the band the departure falls in
  const solveDep = (a: GenAnchor, target: number, guess: number, fallback: GenWindow): number | null => {
    let dep = guess
    for (let i = 0; i < 5; i++) {
      const t = timeAt(build(dep, fallback), a)
      if (t == null) return null
      if (Math.abs(target - t) < 0.05) break
      dep += target - t
    }
    return dep
  }

  const fixed  = new Set([rounds[0].id, rounds[rounds.length - 1].id])
  const pinned = new Map<string, GenAnchor[]>()
  const pin = (id: string, a: GenAnchor) => { fixed.add(id); pinned.set(id, [...(pinned.get(id) ?? []), a]) }

  for (const a of [...anchors].sort((x, y) => x.from - y.from)) {
    // aim half a minute inside the window — trip times get rounded to whole minutes later
    const margin = Math.min(0.5, (a.to - a.from) / 2)
    const lo     = a.from + margin
    const hi     = a.to   - margin
    const times  = rounds.map(r => timeAt(r, a))
    if (times.every(t => t == null)) {
      warnings.push(`Marco "${a.label}": nenhuma viagem de ${DIR_LABEL_INTERNAL[a.direction]} gerada`)
      continue
    }
    const covering = times.findIndex(t => t != null && t >= lo - 1e-6 && t <= hi + 1e-6)
    if (covering !== -1) { pin(rounds[covering].id, a); continue }
    // inside the window but not its margin (the closing pass leaves the last trip up to half a
    // minute off): nudged onto the margin, never a reinforcement running alongside it
    const near = times.findIndex(t => t != null && t >= a.from - 1e-6 && t <= a.to + 1e-6)
    if (near !== -1) {
      const fallback = windowAtMinutes(rows, anchorDep(rounds[near])) ?? rows[0]
      const dep      = solveDep(a, Math.min(hi, Math.max(lo, times[near]!)), anchorDep(rounds[near]), fallback)
      if (dep != null) rounds[near] = { ...rounds[near], ...build(dep, fallback), id: rounds[near].id }
      pin(rounds[near].id, a)
      continue
    }

    const distance = (t: number | null) => t == null ? Infinity : t < lo ? lo - t : t > hi ? t - hi : 0
    const idx      = times.reduce<number>((best, t, i) => distance(t) < distance(times[best]) ? i : best, 0)
    const t        = times[idx]!
    const fallback = windowAtMinutes(rows, anchorDep(rounds[idx])) ?? rows[0]
    const target   = Math.min(hi, Math.max(lo, t))
    const newDep   = solveDep(a, target, anchorDep(rounds[idx]), fallback)

    // nearest fixed rounds on each side — the spread's endpoints, which never move
    let left = idx - 1
    while (left >= 0 && !fixed.has(rounds[left].id)) left--
    let right = idx + 1
    while (right < rounds.length && !fixed.has(rounds[right].id)) right++

    const delta   = newDep == null ? 0 : newDep - anchorDep(rounds[idx])
    const spanL   = left  >= 0            ? anchorDep(rounds[idx]) - anchorDep(rounds[left])  : 0
    const spanR   = right < rounds.length ? anchorDep(rounds[right]) - anchorDep(rounds[idx]) : 0
    const canMove = newDep != null && !fixed.has(rounds[idx].id) && spanL > 0 && spanR > 0
      && Math.abs(delta) / spanL <= MAX_ANCHOR_HEADWAY_STRETCH
      && Math.abs(delta) / spanR <= MAX_ANCHOR_HEADWAY_STRETCH

    if (canMove) {
      const depL = anchorDep(rounds[left])
      const depI = anchorDep(rounds[idx])
      const depR = anchorDep(rounds[right])
      for (let i = left + 1; i < right; i++) {
        const dep = anchorDep(rounds[i])
        const shift = i === idx ? delta : i < idx ? delta * (dep - depL) / (depI - depL) : delta * (depR - dep) / (depR - depI)
        rounds[i] = build(dep + shift, fallback)
      }
      pin(rounds[idx].id, a)
      continue
    }

    // reinforcement — aimed at the middle of the window, so later passes have room both ways
    const mid    = (a.from + a.to) / 2
    const relief = solveDep(a, mid, anchorDep(rounds[idx]) + (mid - t), fallback)
    if (relief == null) {
      warnings.push(`Marco "${a.label}" (${windowText(a)}) não pôde ser atendido`)
      continue
    }
    const round = build(relief, fallback)
    const at    = rounds.findIndex(r => anchorDep(r) > relief)
    rounds.splice(at === -1 ? rounds.length : at, 0, round)
    pin(round.id, a)
    warnings.push(`Reforço inserido para o marco "${a.label}" (${DIR_LABEL_INTERNAL[a.direction]} ${windowText(a)}) — pode exigir um carro a mais`)
  }

  for (let i = 0; i < rounds.length; i++) {
    const list = pinned.get(rounds[i].id)
    if (!list) continue
    let early = Infinity
    let late  = Infinity
    for (const a of list) {
      const t = timeAt(rounds[i], a)
      if (t == null) continue
      early = Math.min(early, Math.max(0, t - a.from))
      late  = Math.min(late,  Math.max(0, a.to - t))
    }
    rounds[i] = { ...rounds[i], slack: { early, late } }
  }
}

/** Step 3: assigns the generated rounds to blocks (vehicles) via round-robin —
 *  the first round always opens block 1; each following round goes into
 *  whichever open block is already free and "tightest" (the latest
 *  `readyAgainMinutes` among the eligible ones), and only opens a new block if
 *  none is free in time, nor within the maneuver margin (a block freeing up
 *  shortly after the round's ideal time, by up to `maneuverMarginMinutes` — in
 *  that case the round is delayed until the block frees up, instead of
 *  opening another vehicle for just a few minutes' difference). */
export function assignRoundsToBlocks(
  rounds:                GeneratedRound[],
  maneuverMarginMinutes: number,
): GeneratedBlock[] {
  interface OpenBlock { block: GeneratedBlock; availableFrom: number; closed: boolean }
  const open: OpenBlock[] = []
  // when the service last resumed after a pause (a round with afterGap): vehicles idle since
  // before it can come over from the other terminal
  let resumedAt = -Infinity

  for (const round of rounds) {
    const anchorDep = round.legs[0].departureMinutes

    // the vehicle must be where the round starts: a round's first leg leaves from where the block's
    // last leg arrived — the opposite direction (a lone leg starting at the other end opens a block)
    const lastDirection = (ob: OpenBlock) => { const r = ob.block.rounds[ob.block.rounds.length - 1]; return r.legs[r.legs.length - 1].direction }
    const there = (ob: OpenBlock) => round.legs[0].direction === 'CIRCULAR' || lastDirection(ob) !== round.legs[0].direction

    let chosen: OpenBlock | null = null
    for (const ob of open) {
      if (!ob.closed && there(ob) && ob.availableFrom <= anchorDep && (!chosen || ob.availableFrom > chosen.availableFrom)) chosen = ob
    }

    if (!chosen) {
      for (const ob of open) {
        // a round covering a service requirement only waits as long as it stays in its window
        if (!ob.closed && there(ob) && ob.availableFrom > anchorDep && ob.availableFrom - anchorDep <= Math.min(maneuverMarginMinutes, round.slack?.late ?? Infinity)) {
          if (!chosen || ob.availableFrom < chosen.availableFrom) chosen = ob
        }
      }
    }

    // after a pause in service, fewer vehicles beat a shorter drawing: with no vehicle at the
    // round's terminal, one parked at the other end since before the pause comes over empty (a
    // deadrun as long as the trip the other way) instead of opening another block
    if (round.afterGap) resumedAt = anchorDep
    if (!chosen && resumedAt > -Infinity) {
      const first   = round.legs[0]
      const back    = round.legs.find(l => l.direction !== first.direction && !l.isDeadrun)
      const minutes = back ? back.arrivalMinutes - back.departureMinutes : first.arrivalMinutes - first.departureMinutes
      let away: OpenBlock | null = null
      for (const ob of open) {
        if (!ob.closed && !there(ob) && ob.availableFrom <= resumedAt && ob.availableFrom + minutes <= anchorDep && (!away || ob.availableFrom > away.availableFrom)) away = ob
      }
      if (away) {
        const deadrun: GeneratedLeg = {
          direction:        first.direction === 'OUTBOUND' ? 'INBOUND' : 'OUTBOUND',
          departureMinutes: anchorDep - minutes,
          arrivalMinutes:   anchorDep,
          isDeadrun:        true,
        }
        const placed = { ...round, legs: [deadrun, ...round.legs] }
        away.block.rounds.push(placed)
        away.availableFrom = placed.readyAgainMinutes
        away.closed        = !!placed.closesBlock
        continue
      }
    }

    if (chosen) {
      const shift = Math.max(0, chosen.availableFrom - anchorDep)
      const placedRound = shift > 0
        ? {
            ...round,
            legs: round.legs.map(l => ({ ...l, departureMinutes: l.departureMinutes + shift, arrivalMinutes: l.arrivalMinutes + shift })),
            readyAgainMinutes: round.readyAgainMinutes + shift,
          }
        : round
      chosen.block.rounds.push(placedRound)
      chosen.availableFrom = placedRound.readyAgainMinutes
      chosen.closed        = !!placedRound.closesBlock
    } else {
      open.push({ block: { id: crypto.randomUUID(), rounds: [round] }, availableFrom: round.readyAgainMinutes, closed: !!round.closesBlock })
    }
  }

  return open.map(ob => ob.block)
}

// a departure of an OSO being loaded into a plan, its arrival worked out — the server places it
// (vehicle-solver proposeLineBlocks, the solver's line stage); Redistribuir goes the same way
export interface FixedTripCandidate {
  _tempId:               string
  routeId:               string
  originLocalityId:      string
  destinationLocalityId: string
  departureMinutes:      number
  arrivalMinutes:        number
  requiredVehicleType?:  string
  stopPattern?:          'LOCAL' | 'LIMITED' | 'EXPRESS'
  // the registered turnback/interval after it (its cycle window) — undefined when unknown
  intervalMinutes?:      number
}

/** Convenience: runs steps 1–3 in sequence. */
export function generateSchedule(
  rows:                   GenWindow[],
  opStartMinutes:         number,
  opEndMinutes:           number,
  firstTripDirection:     Direction,
  lastTripDirection:      Direction,
  maneuverMarginMinutes:  number,
): { blocks: GeneratedBlock[]; warnings: string[] } {
  const { rounds, warnings } = generateRounds(rows, opStartMinutes, opEndMinutes, firstTripDirection, lastTripDirection)
  const blocks = assignRoundsToBlocks(rounds, maneuverMarginMinutes)
  return { blocks, warnings }
}
