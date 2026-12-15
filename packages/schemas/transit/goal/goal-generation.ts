// Goal planning generation (docs/architecture/transit/goal-planning.md, Generation) — pure parts: the line's
// generation windows with the cuts applied, the empresa and depot of each generated block, and the
// generated blocks as a VehiclePlanDiff (the API applies it with VehiclePlanService.applyDiff).

import type { Direction, GenAnchor, GenWindow, GeneratedBlock, GeneratedRound } from '../line-generator/line-generator'
import { totalCycleMinutes } from '../line-generator/line-generator'
import type { PendingAddEntryDto, VehiclePlanDiff } from '../vehicle-plan-diff.schema'
import type { GoalBand } from './goal-analysis'
import { standDecision, type StandRule } from '../block-validation'
import { splitBandFleet, integerHeadwayCycle, bandMinutes, GOAL_NO_BRANCH } from './goal-analysis'

/** The window with its round trip moved to `cycle` minutes — the difference goes to the stops at
 *  the two terminals (the travel times stay), split between them; null when shortening would take
 *  a stop below zero. */
function withCycle(w: GenWindow, cycle: number): GenWindow | null {
  const delta = cycle - totalCycleMinutes(w)
  if (Math.abs(delta) < 1e-6) return w
  const toOutbound = Math.ceil(delta / 2)
  let outboundInterval = w.outboundInterval + toOutbound
  let inboundInterval  = w.inboundInterval + (delta - toOutbound)
  if (outboundInterval < 0 || inboundInterval < 0) {
    // all of it on the longer stop
    if (w.outboundInterval >= w.inboundInterval) { outboundInterval = w.outboundInterval + delta; inboundInterval = w.inboundInterval }
    else                                         { inboundInterval = w.inboundInterval + delta; outboundInterval = w.outboundInterval }
    if (outboundInterval < 0 || inboundInterval < 0) return null
  }
  return { ...w, outboundInterval, inboundInterval }
}

export interface GoalWindowChange {
  from:        number
  to:          number
  fleetBefore: number
  fleetAfter:  number
  cycleBefore: number
  cycleAfter:  number
}

/** The line's generation windows (goalSeedWindows with the goal's splits, index for index with its
 *  GoalBands) with the changes applied: a band without one keeps the plan's own frequency (cycle ×
 *  departures / minutes, fractional), a changed band runs `fleet − cut` vehicles (cut < 0: more) with
 *  the cycle made whole for them, a band the plan doesn't run stays empty. */
export function goalGenerationWindows(
  seed:  GenWindow[],
  bands: GoalBand[],
  cuts:  Map<number, number>,
): { windows: GenWindow[]; changes: GoalWindowChange[] } {
  const changes: GoalWindowChange[] = []
  const windows = seed.map((w, i) => {
    const band = bands[i]
    if (!band || band.cycleMinutes === 0 || band.fleet === 0) return { ...w, fleetCount: 0 }
    const cut = cuts.get(i) ?? 0
    if (cut === 0) return { ...w, fleetCount: band.cycleMinutes * band.departures / bandMinutes(band) }

    const fleet  = Math.max(1, band.fleet - cut)
    const cycle  = integerHeadwayCycle(band.cycleMinutes, fleet)
    // shortening can't take a terminal stop below zero — then up to the next whole headway
    const moved  = withCycle(w, cycle) ?? withCycle(w, Math.ceil(band.cycleMinutes / fleet) * fleet) ?? w
    changes.push({ from: band.from, to: band.to, fleetBefore: band.fleet, fleetAfter: fleet, cycleBefore: band.cycleMinutes, cycleAfter: totalCycleMinutes(moved) })
    return { ...moved, fleetCount: fleet }
  })
  return { windows, changes }
}

// ── first and last trips ─────────────────────────────────────────────────────

export interface GoalEndTrip {
  direction:        Direction
  departureMinutes: number
  // the plan block the trip is in (null: none)
  blockId:          string | null
}

export interface GoalLineEnds {
  opStart:        number
  opEnd:          number
  firstDirection: Direction
  lastDirection:  Direction
  // exact-time anchors the generation keeps (GenAnchor, departure)
  anchors:        GenAnchor[]
}

// an exact-time anchor's half width: wide enough for float sums to cover it, narrow enough that
// the block assignment's shift within its slack never rounds to another minute
const END_ANCHOR_HALF_WIDTH = 0.4

/** The departures a line's new OSO keeps from the plan (docs/architecture/transit/goal-planning.md,
 *  Generation): the day's first trip, in its direction, and the day's last one; the first trip of the
 *  other direction only when a car starts there (the line's first trip in its block — not the
 *  return of a car that ran the first leg), and the other direction's last trip only when a car
 *  ends there (the line's last trip in its block). The generation starts at the first, ends at the
 *  last, and anchors all of them to their exact minute. `trips`: the line's same-day trips. */
export function goalLineEnds(trips: GoalEndTrip[]): GoalLineEnds | null {
  if (trips.length === 0) return null
  const sorted = [...trips].sort((a, b) => a.departureMinutes - b.departureMinutes)
  const first  = sorted[0]
  const last   = sorted[sorted.length - 1]

  const opens = new Map<string, GoalEndTrip>(), closes = new Map<string, GoalEndTrip>()
  for (const t of sorted) {
    if (!t.blockId) continue
    if (!opens.has(t.blockId)) opens.set(t.blockId, t)
    closes.set(t.blockId, t)
  }
  const opensBlock  = (t: GoalEndTrip) => !t.blockId || opens.get(t.blockId) === t
  const closesBlock = (t: GoalEndTrip) => !t.blockId || closes.get(t.blockId) === t

  const anchor = (id: string, label: string, t: GoalEndTrip): GenAnchor => ({
    id, label, direction: t.direction, fraction: 0,
    from: t.departureMinutes - END_ANCHOR_HALF_WIDTH, to: t.departureMinutes + END_ANCHOR_HALF_WIDTH,
  })
  const kept    = new Set<GoalEndTrip>()
  const anchors: GenAnchor[] = []
  const keep = (id: string, label: string, t: GoalEndTrip | undefined) => {
    if (!t || kept.has(t)) return
    kept.add(t)
    anchors.push(anchor(id, label, t))
  }
  keep('end:first', 'Primeira viagem', first)
  keep('end:last', 'Última viagem', last)
  const otherFirst = sorted.find(t => t.direction !== first.direction)
  if (otherFirst && opensBlock(otherFirst)) keep('end:first-other', 'Primeira viagem da outra ponta', otherFirst)
  const otherLast = [...sorted].reverse().find(t => t.direction !== last.direction)
  if (otherLast && closesBlock(otherLast)) keep('end:last-other', 'Última viagem da outra ponta', otherLast)

  return { opStart: first.departureMinutes, opEnd: last.departureMinutes, firstDirection: first.direction, lastDirection: last.direction, anchors }
}

/** Drops the legs a round would run before the day's first trip or after its last — what is left
 *  of a reinforcement placed for a car starting (or ending) at the other end: its lone leg there.
 *  A round that loses its trailing leg ends its block (the car recolhe from that end). */
export function trimRoundsToService(rounds: GeneratedRound[], opStart: number, opEnd: number): GeneratedRound[] {
  const out: GeneratedRound[] = []
  for (const r of rounds) {
    const legs = r.legs.filter(l => l.departureMinutes >= opStart - 0.5 && l.departureMinutes <= opEnd + 0.5)
    if (legs.length === 0) continue
    if (legs.length === r.legs.length) { out.push(r); continue }
    const lostTail = legs[legs.length - 1] !== r.legs[r.legs.length - 1]
    out.push(lostTail
      ? { ...r, legs, readyAgainMinutes: legs[legs.length - 1].arrivalMinutes, closesBlock: true }
      : { ...r, legs })
  }
  return out
}

/** Cars starting (or ending) at the other end, beyond the one goalLineEnds keeps. The other
 *  direction's legs come from the cycle, half a cycle behind: right after the other end opens they
 *  still carry the lower frequency before it, and the direction has gaps until the cars come round.
 *  Within a cycle of the other end's first opening, those gaps get lone legs at the band's headway —
 *  the cars the plan pulls out at that end; the mirror at the end of the day, cars that recolhe from
 *  there. */
export function fillOtherEnds(rounds: GeneratedRound[], windows: GenWindow[], ends: GoalLineEnds): GeneratedRound[] {
  const windowAt = (m: number) => windows.find(w => m / 60 >= w.from && m / 60 < w.to) ?? windows.find(w => m / 60 >= w.from && m / 60 <= w.to)
  const headwayAt = (m: number) => {
    const w = windowAt(m)
    const cycle = w ? totalCycleMinutes(w) : 0
    return w && w.fleetCount > 0 && cycle > 0 ? cycle / w.fleetCount : null
  }
  const lone = (direction: Direction, dep: number, closes: boolean): GeneratedRound | null => {
    const w = windowAt(dep)
    if (!w) return null
    const minutes  = direction === 'INBOUND' ? w.inboundMinutes : w.outboundMinutes
    const turnback = direction === 'INBOUND' ? w.inboundInterval : w.outboundInterval
    const leg = { direction, departureMinutes: dep, arrivalMinutes: dep + minutes, isDeadrun: false }
    return { id: crypto.randomUUID(), legs: [leg], readyAgainMinutes: leg.arrivalMinutes + turnback, ...(closes ? { closesBlock: true } : {}) }
  }
  const depsOf = (direction: Direction) => rounds.flatMap(r => r.legs).filter(l => l.direction === direction && !l.isDeadrun).map(l => l.departureMinutes)
  const added: GeneratedRound[] = []

  // within a cycle of the other end's opening (closing), every gap of that direction longer than
  // 1.5 headways gets cars starting (ending) there at the headway
  const fill = (direction: Direction, from: number, to: number, closes: boolean) => {
    const deps = [...new Set([...depsOf(direction).filter(d => d >= from - 0.5 && d <= to + 0.5), from, to])].sort((a, b) => a - b)
    for (let i = 0; i + 1 < deps.length; i++) {
      const a = deps[i], b = deps[i + 1]
      let t = a
      for (let guard = 0; guard < 50; guard++) {
        const h = headwayAt(t)
        if (h == null || b - a <= 1.5 * h || t + h >= b - h / 2) break
        t += h
        const r = lone(direction, t, closes)
        if (r) added.push(r)
      }
    }
  }
  const cycleAt = (m: number) => { const w = windowAt(m); return w ? totalCycleMinutes(w) : 0 }
  const opening = ends.anchors.find(a => a.id === 'end:first-other')
  if (opening) {
    const at = (opening.from + opening.to) / 2
    // through the first leg past a cycle — a gap starting within it is filled whole
    const deps = depsOf(opening.direction).filter(d => d > at + 0.5).sort((a, b) => a - b)
    const past = deps.find(d => d > at + cycleAt(at))
    fill(opening.direction, at, Math.max(at, ...deps.filter(d => d <= at + cycleAt(at)), ...(past != null ? [past] : [])), false)
  }
  const closing = ends.anchors.find(a => a.id === 'end:last-other')
  if (closing) {
    const at = (closing.from + closing.to) / 2
    const deps = depsOf(closing.direction).filter(d => d < at - 0.5).sort((a, b) => b - a)
    const past = deps.find(d => d < at - cycleAt(at))
    fill(closing.direction, Math.min(at, ...deps.filter(d => d >= at - cycleAt(at)), ...(past != null ? [past] : [])), at, true)
  }
  if (added.length === 0) return rounds
  return [...rounds, ...added].sort((a, b) => a.legs[0].departureMinutes - b.legs[0].departureMinutes)
}

// ── empresa and depot of each generated block ────────────────────────────────

const blockLegs = (b: GeneratedBlock) => b.rounds.flatMap(r => r.legs)

/** The empresa of each generated block (GOAL_NO_BRANCH for none): each band's fleet is split among
 *  the empresas as the analysis does (splitBandFleet); the blocks, longest first, go to the empresa
 *  with the most room left in every band they run in. A block no empresa has room for in all of
 *  its bands goes to the one with the most room overall — the verification shows the difference. */
export function assignBlockBranches(blocks: GeneratedBlock[], bands: GoalBand[], windows: GenWindow[]): string[] {
  const keys = [...new Set(bands.flatMap(b => Object.keys(b.branchTrips)))]
  if (keys.length <= 1) return blocks.map(() => keys[0] ?? GOAL_NO_BRANCH)

  const room = bands.map((band, i) => splitBandFleet(band, Math.ceil(windows[i]?.fleetCount ?? 0)))
  const bandsOf = (b: GeneratedBlock) => {
    const out = new Set<number>()
    for (const leg of blockLegs(b)) {
      const h = (((leg.departureMinutes % 1440) + 1440) % 1440) / 60
      const i = bands.findIndex(x => h >= x.from && h < x.to)
      if (i !== -1) out.add(i)
    }
    return [...out]
  }
  const span = (b: GeneratedBlock) => {
    const legs = blockLegs(b)
    return legs.length ? legs[legs.length - 1].arrivalMinutes - legs[0].departureMinutes : 0
  }

  const result = new Array<string>(blocks.length)
  const order  = blocks.map((b, i) => ({ i, covered: bandsOf(b), span: span(b) })).sort((a, b) => b.span - a.span)
  for (const { i, covered } of order) {
    let best = keys[0]
    let bestScore = -Infinity
    for (const key of keys) {
      const score = covered.length > 0 ? Math.min(...covered.map(c => room[c][key] ?? 0)) : 0
      const total = room.reduce((s, r) => s + (r[key] ?? 0), 0)
      const rank  = score * 10_000 + total
      if (rank > bestScore) { bestScore = rank; best = key }
    }
    result[i] = best
    for (const c of covered) room[c][best] = (room[c][best] ?? 0) - 1
  }
  return result
}

/** `count` depots spread over the weighted ones (largest remainder), in a stable order. */
export function distributeDepots(count: number, weights: { depotId: string; count: number }[]): (string | null)[] {
  const total = weights.reduce((s, w) => s + w.count, 0)
  if (count <= 0) return []
  if (total === 0) return new Array(count).fill(null)
  const exact = weights.map(w => ({ depotId: w.depotId, v: count * w.count / total }))
  const take  = new Map(exact.map(e => [e.depotId, Math.floor(e.v)]))
  let given   = [...take.values()].reduce((s, v) => s + v, 0)
  const byRemainder = [...exact].sort((a, b) => (b.v - Math.floor(b.v)) - (a.v - Math.floor(a.v)) || a.depotId.localeCompare(b.depotId))
  for (let k = 0; given < count; k++, given++) take.set(byRemainder[k % byRemainder.length].depotId, take.get(byRemainder[k % byRemainder.length].depotId)! + 1)
  return weights.flatMap(w => new Array(take.get(w.depotId) ?? 0).fill(w.depotId))
}

// ── the generated blocks as a diff ───────────────────────────────────────────

export interface GoalRouteRef {
  routeId:               string
  originLocalityId:      string
  destinationLocalityId: string
  homeDepotId:           string | null
}

export interface GoalLineAddsInput {
  blocks:        GeneratedBlock[]
  // the route the generator uses for each direction (primary, else any active)
  routes:        Partial<Record<Direction, GoalRouteRef>>
  // per block, aligned with `blocks`
  blockDepots:   (string | null)[]
  blockBranches: (string | null)[]
  // localities by id, for the deadruns' references
  localityName:  (id: string) => string
  // TravelTimeMatrix minutes (round(base × speedRatio)) — undefined when the pair isn't mapped
  travel:        (from: string, to: string) => number | undefined
  // where the vehicle may wait and where it may be left (vehicleStandRule)
  stand:         StandRule
  // the general default interval type — an interval over a stop within its min..max
  intervalType:  { id: string; minMinutes: number | null; maxMinutes: number | null } | null
  depotIds:      string[]
}

export interface GoalLineAdds {
  adds:         PendingAddEntryDto[]
  blockUpdates: VehiclePlanDiff['blockUpdates']
  trips:        number
  warnings:     string[]
}

/** The block's first trip carries the access from its depot and the last one the return. A stop
 *  between rounds — from the arrival to the next departure, as the block issues measure it
 *  (standDecision) — stays where the vehicle may wait that long (an interval over it where it may
 *  be left, when it fits the default type), else the vehicle recolhe and leaves again, as the solver materializes it: a
 *  RETURN on the trip before (1 min after its arrival) and an ACCESS on the trip after (arriving
 *  1 min before its departure) — at the block's own depot when the round trip fits the stop, else
 *  the route's home depot or the nearest one that fits. */
export function buildGoalLineAdds(input: GoalLineAddsInput): GoalLineAdds {
  const adds: PendingAddEntryDto[] = []
  const blockUpdates: VehiclePlanDiff['blockUpdates'] = []
  const warnings = new Set<string>()
  let trips = 0

  const nearestDepot = (blockDepotId: string | null, homeDepotId: string | null, from: string, to: string, gap: number) => {
    const fits = (depotId: string) => {
      const go = input.travel(from, depotId), back = input.travel(depotId, to)
      return go != null && back != null && go + back + 2 <= gap ? { depotId, go, back } : null
    }
    const own = blockDepotId ? fits(blockDepotId) : null
    if (own) return own
    if (homeDepotId) return fits(homeDepotId)
    let best: { depotId: string; go: number; back: number } | null = null
    for (const depotId of input.depotIds) {
      const f = fits(depotId)
      if (f && (!best || f.go + f.back < best.go + best.back)) best = f
    }
    return best
  }

  input.blocks.forEach((block, bi) => {
    const depotId = input.blockDepots[bi]
    const legs    = blockLegs(block)
    let anchor: string | null = null
    const blockRef = () => (anchor ? `pending:${anchor}` : 'new')
    // the trip entry of each leg, to hang a mid-block return / access on
    const entryOfLeg: (Extract<PendingAddEntryDto, { _kind: 'trip' }> | undefined)[] = []

    legs.forEach((leg, i) => {
      const route = input.routes[leg.direction]
      if (!route) return
      const tempId = crypto.randomUUID()
      const entry: Extract<PendingAddEntryDto, { _kind: 'trip' }> = {
        _kind: 'trip', _tempId: tempId, routeId: route.routeId, blockId: blockRef(),
        departureMinutes: Math.round(leg.departureMinutes), arrivalMinutes: Math.round(leg.arrivalMinutes),
      }
      if (depotId && i === 0) {
        const t = input.travel(depotId, route.originLocalityId)
        if (t != null) entry.access = { localityId: depotId, travelMinutes: t }
        else warnings.add('Tempo até a garagem não mapeado na matriz — acesso não inserido em alguns carros')
      }
      if (depotId && i === legs.length - 1) {
        const t = input.travel(route.destinationLocalityId, depotId)
        if (t != null) entry.return = { localityId: depotId, travelMinutes: t }
        else warnings.add('Tempo até a garagem não mapeado na matriz — recolhida não inserida em alguns carros')
      }
      adds.push(entry)
      entryOfLeg[i] = entry
      trips++
      if (i === 0) anchor = tempId
    })
    if (!anchor) return

    const interval = (from: number, to: number) => {
      const t = input.intervalType
      if (!t) return
      const gap = to - from
      if (gap < (t.minMinutes ?? 0) || gap > (t.maxMinutes ?? Infinity)) return
      adds.push({ _kind: 'break', _tempId: crypto.randomUUID(), intervalTypeId: t.id, departureMinutes: Math.round(from), arrivalMinutes: Math.round(to), blockId: blockRef() })
    }

    let legOffset = 0
    for (let r = 0; r < block.rounds.length - 1; r++) {
      const prev = block.rounds[r], next = block.rounds[r + 1]
      legOffset += prev.legs.length
      const prevEntry = entryOfLeg[legOffset - 1], nextEntry = entryOfLeg[legOffset]
      const gapStart = prev.legs[prev.legs.length - 1].arrivalMinutes
      const gapEnd   = next.legs[0].departureMinutes
      if (gapEnd <= gapStart) continue
      const fromRoute = input.routes[prev.legs[prev.legs.length - 1].direction]
      const toRoute   = input.routes[next.legs[0].direction]
      if (!fromRoute || !toRoute) continue
      const fromLoc = fromRoute.destinationLocalityId, toLoc = toRoute.originLocalityId

      const decision = standDecision(input.stand, gapEnd - gapStart, { routeId: fromRoute.routeId, localityId: fromLoc }, { routeId: toRoute.routeId, localityId: toLoc })
      if (decision === 'INTERVAL') interval(gapStart, gapEnd)
      if (decision !== 'RETURN') continue

      const depot = nearestDepot(depotId, fromRoute.homeDepotId, fromLoc, toLoc, gapEnd - gapStart)
      if (!depot || !prevEntry || !nextEntry) {
        if (!input.stand.allowed(fromRoute.routeId, fromLoc) && !input.stand.allowed(toRoute.routeId, toLoc)) {
          warnings.add('Parada em ponto sem permissão e sem garagem que caiba no intervalo — mantido aguardando no ponto')
        }
        continue
      }
      prevEntry.return = { localityId: depot.depotId, travelMinutes: depot.go }
      nextEntry.access = { localityId: depot.depotId, travelMinutes: depot.back }
    }

    const branch = input.blockBranches[bi]
    if (depotId || (branch && branch !== GOAL_NO_BRANCH)) {
      blockUpdates.push({
        id: `pending:${anchor}`,
        ...(depotId ? { depotId } : {}),
        ...(branch && branch !== GOAL_NO_BRANCH ? { branchId: branch } : {}),
      })
    }
  })

  return { adds, blockUpdates, trips, warnings: [...warnings] }
}

// ── blocks of other lines that lose a regenerated line's trips ───────────────

export interface FragmentTrip {
  blockTripId:           string
  departureMinutes:      number
  arrivalMinutes:        number
  originLocalityId:      string
  destinationLocalityId: string
  // removed by the generation (a regenerated line's trip)
  removed:               boolean
}

export interface FragmentInput {
  blockId:   string
  depotId:   string
  trips:     FragmentTrip[]
  deadruns:  { id: string; type: 'ACCESS' | 'RETURN' | 'DISPLACEMENT'; departureMinutes: number }[]
  intervals: { id: string; departureMinutes: number }[]
  travel:    (from: string, to: string) => number | undefined
  localityName: (id: string) => string
}

export interface FragmentRepair {
  deadrunDeletes:  string[]
  intervalDeletes: string[]
  adds:            PendingAddEntryDto[]
  // a place the vehicle couldn't be taken to (no matrix entry, or no time)
  unresolved:      number
}

/** What a block keeps of itself once the removed trips go, and the deadruns that make it whole
 *  again. Anchoring follows block-deadrun.utils: an ACCESS hangs on the trip right after it, a
 *  RETURN, DISPLACEMENT or interval on the nearest trip before it — removing a trip takes what hangs
 *  on it. Then: a DISPLACEMENT or interval kept but leading to a removed trip goes too; the first
 *  trip left gets an access and the last a return when theirs went; and between two trips left that
 *  had removed ones in between, the vehicle goes back to the depot and out again when it fits the
 *  gap, else straight to the next trip's origin. */
export function repairFragment(input: FragmentInput): FragmentRepair {
  const trips = [...input.trips].sort((a, b) => a.departureMinutes - b.departureMinutes)
  const kept  = trips.filter(t => !t.removed)
  const out: FragmentRepair = { deadrunDeletes: [], intervalDeletes: [], adds: [], unresolved: 0 }
  if (kept.length === 0 || kept.length === trips.length) return out

  const before = (dep: number) => trips.filter(t => t.arrivalMinutes <= dep).at(-1)
  const after  = (dep: number) => trips.find(t => t.departureMinutes >= dep)
  const nextOf = (t: FragmentTrip) => trips[trips.indexOf(t) + 1]
  const ref    = (id: string) => ({ id, name: input.localityName(id) })

  const accessOf = new Set<FragmentTrip>()
  const returnOf = new Set<FragmentTrip>()
  for (const d of input.deadruns) {
    const anchor = d.type === 'ACCESS' ? after(d.departureMinutes) : before(d.departureMinutes)
    if (!anchor || anchor.removed) continue
    if (d.type === 'ACCESS') accessOf.add(anchor)
    else if (d.type === 'RETURN') returnOf.add(anchor)
    else if (nextOf(anchor)?.removed) out.deadrunDeletes.push(d.id)
  }
  for (const it of input.intervals) {
    const anchor = before(it.departureMinutes)
    if (anchor && !anchor.removed && nextOf(anchor)?.removed) out.intervalDeletes.push(it.id)
  }

  const addAccess = (t: FragmentTrip) => {
    const m = input.travel(input.depotId, t.originLocalityId)
    if (m == null) { out.unresolved++; return }
    out.adds.push({
      _kind: 'deadrun', _tempId: crypto.randomUUID(), type: 'ACCESS', blockTripId: t.blockTripId, blockId: input.blockId,
      originLocality: ref(input.depotId), destinationLocality: ref(t.originLocalityId),
      departureMinutes: t.departureMinutes - 1 - m, arrivalMinutes: t.departureMinutes - 1,
    })
  }
  const addReturn = (t: FragmentTrip) => {
    const m = input.travel(t.destinationLocalityId, input.depotId)
    if (m == null) { out.unresolved++; return }
    out.adds.push({
      _kind: 'deadrun', _tempId: crypto.randomUUID(), type: 'RETURN', blockTripId: t.blockTripId, blockId: input.blockId,
      originLocality: ref(t.destinationLocalityId), destinationLocality: ref(input.depotId),
      departureMinutes: t.arrivalMinutes + 1, arrivalMinutes: t.arrivalMinutes + 1 + m,
    })
  }

  if (!accessOf.has(kept[0])) addAccess(kept[0])
  for (let i = 1; i < kept.length; i++) {
    const prev = kept[i - 1], cur = kept[i]
    if (!trips.slice(trips.indexOf(prev) + 1, trips.indexOf(cur)).some(t => t.removed)) continue
    const hasReturn = returnOf.has(prev), hasAccess = accessOf.has(cur)
    if (hasReturn && hasAccess) continue
    if (hasReturn) { addAccess(cur); continue }
    if (hasAccess) { addReturn(prev); continue }

    const gap  = cur.departureMinutes - prev.arrivalMinutes
    const go   = input.travel(prev.destinationLocalityId, input.depotId)
    const back = input.travel(input.depotId, cur.originLocalityId)
    if (go != null && back != null && go + back + 2 <= gap) { addReturn(prev); addAccess(cur); continue }
    if (prev.destinationLocalityId === cur.originLocalityId) continue
    const m = input.travel(prev.destinationLocalityId, cur.originLocalityId)
    if (m == null || m + 1 > gap) { out.unresolved++; continue }
    out.adds.push({
      _kind: 'deadrun', _tempId: crypto.randomUUID(), blockId: input.blockId,
      originLocality: ref(prev.destinationLocalityId), destinationLocality: ref(cur.originLocalityId),
      departureMinutes: prev.arrivalMinutes + 1, arrivalMinutes: prev.arrivalMinutes + 1 + m,
    })
  }
  const last = kept[kept.length - 1]
  if (!returnOf.has(last)) addReturn(last)
  return out
}
