// Pure helpers for multi-line delta-aware generation (Fase 4 — see
// docs/proposal/plan_generate_multiline_delta_v1.md).

import { assignRoundsToBlocks, DEFAULT_MANEUVER_MARGIN_MINUTES } from '@nyx/schemas'
import type { Direction, GeneratedRound } from '@nyx/schemas'

// One RouteLocality row, in the shape needed here (ordered stop/waypoint
// sequence for a single route/direction). `localityId` null = OSRM waypoint,
// not a real stop — ignored when comparing stop sequences (4.1), but its
// deltaMinutes still counts toward the leg cost (4.2).
export interface RouteLegRef {
  localityId:   string | null
  sequence:     number
  deltaMinutes: number | null
}

// ── 4.1 — detect the delta point between a pair of routes ──────────────────

/** First shared stop (walking from the end) between two same-direction stop
 *  sequences — the point past which the two lines run the same trunk. Only
 *  real stops are compared (waypoints ignored); returns null when the routes
 *  don't share a destination at all, *or* when the only thing they share is
 *  the destination itself with nothing before it in common — that's not a
 *  trunk, just where both trips happen to end. A rider can't be waiting to
 *  board either line there; the ride is already over, so it isn't a delta
 *  (contrast with commonPrefixLocality, where a single shared point — the
 *  origin — still is one, since it's about simultaneous dispatch, not
 *  boarding). */
export function commonSuffixLocality(routeA: RouteLegRef[], routeB: RouteLegRef[]): string | null {
  const realA = [...routeA].filter(r => r.localityId != null).sort((a, b) => a.sequence - b.sequence)
  const realB = [...routeB].filter(r => r.localityId != null).sort((a, b) => a.sequence - b.sequence)

  let i = realA.length - 1
  let j = realB.length - 1
  let commonStart: string | null = null
  let matchCount = 0

  while (i >= 0 && j >= 0 && realA[i].localityId === realB[j].localityId) {
    commonStart = realA[i].localityId
    matchCount++
    i--
    j--
  }

  return matchCount >= 2 ? commonStart : null
}

/** Mirror of commonSuffixLocality for a shared *origin* instead of a shared
 *  destination — two lines dispatched from the same terminal that diverge
 *  from there (never reconverging) are just as real a delta as two lines
 *  converging onto a common destination (see "origem e/ou destino iguais" in
 *  the plan doc — origin-in-common is the other degenerate case, not a
 *  lesser one). Walks forward from the start, returning the last stop still
 *  shared before the routes diverge. */
export function commonPrefixLocality(routeA: RouteLegRef[], routeB: RouteLegRef[]): string | null {
  const realA = [...routeA].filter(r => r.localityId != null).sort((a, b) => a.sequence - b.sequence)
  const realB = [...routeB].filter(r => r.localityId != null).sort((a, b) => a.sequence - b.sequence)

  let i = 0
  let j = 0
  let commonEnd: string | null = null

  // A route's final stop is never a delta — when one route is a prefix of the
  // other, the walk stops one short so the shared point is somewhere a rider
  // can still board, not where one of the lines ends.
  while (i < realA.length - 1 && j < realB.length - 1 && realA[i].localityId === realB[j].localityId) {
    commonEnd = realA[i].localityId
    i++
    j++
  }

  return commonEnd
}

/** Either kind of shared point between two routes — destination-anchored
 *  (commonSuffixLocality) checked first since a passenger waiting mid-trunk
 *  is the primary scenario the plan describes, falling back to an
 *  origin-anchored match (commonPrefixLocality) when the destinations
 *  differ. A pair can only ever contribute one delta candidate, never both,
 *  to keep 4.5's "one delta per direction" grouping well-defined. */
export function commonDeltaLocality(routeA: RouteLegRef[], routeB: RouteLegRef[]): string | null {
  return commonSuffixLocality(routeA, routeB) ?? commonPrefixLocality(routeA, routeB)
}

export interface DeltaGroup {
  direction:       Direction
  deltaLocalityId: string
  lineIds:         string[] // 2+ — every line sharing this exact delta point in this direction
}

/** 4.5 — groups the given lines per direction by whether they share one exact
 *  delta point. Per direction: picks the line with the longest real-stop
 *  sequence as the anchor (most likely the trunk+ramal "parent"), computes
 *  commonDeltaLocality against every other line with a route in that
 *  direction, then keeps only the largest cluster that agrees on the same
 *  locality — per the resolved doubt, a direction always closes on a single
 *  delta, never a chain of several. Lines that disagree, or have no route in
 *  that direction, simply aren't part of that direction's group (they still
 *  generate normally, ungrouped). */
export function detectDeltaGroups(
  routesByLine: Map<string, Partial<Record<Direction, RouteLegRef[]>>>,
): DeltaGroup[] {
  const groups: DeltaGroup[] = []
  const lineIds = [...routesByLine.keys()]

  for (const direction of ['OUTBOUND', 'INBOUND', 'CIRCULAR'] as Direction[]) {
    const withRoute = lineIds.filter(id => (routesByLine.get(id)?.[direction]?.length ?? 0) > 0)
    if (withRoute.length < 2) continue

    const realStopCount = (id: string) => (routesByLine.get(id)![direction] ?? []).filter(r => r.localityId != null).length
    const anchor = withRoute.reduce((best, id) => realStopCount(id) > realStopCount(best) ? id : best, withRoute[0])

    const votes = new Map<string, string[]>()
    for (const id of withRoute) {
      if (id === anchor) continue
      const delta = commonDeltaLocality(routesByLine.get(anchor)![direction]!, routesByLine.get(id)![direction]!)
      if (!delta) continue
      const list = votes.get(delta) ?? []
      list.push(id)
      votes.set(delta, list)
    }

    let bestDelta: string | null = null
    let bestMembers: string[] = []
    for (const [delta, members] of votes) {
      if (members.length > bestMembers.length) { bestDelta = delta; bestMembers = members }
    }

    if (bestDelta) groups.push({ direction, deltaLocalityId: bestDelta, lineIds: [anchor, ...bestMembers] })
  }

  return groups
}

// ── 4.2 — anchor the crossing instant at the delta ──────────────────────────

export interface DeltaOffset { minutes: number; complete: boolean }

/** Sum of deltaMinutes for every leg between the route's origin and
 *  `targetLocalityId` (inclusive). `complete: false` means at least one leg
 *  in between has no registered deltaMinutes — caller should fall back to a
 *  single TravelTimeMatrix origin↔delta lookup instead (same pattern as
 *  resolveNearestDepot), rather than trust a partial sum. Returns null when
 *  the target isn't even in this route's stop sequence. */
export function sumDeltaMinutesToLocality(routeLocalities: RouteLegRef[], targetLocalityId: string): DeltaOffset | null {
  const sorted = [...routeLocalities].sort((a, b) => a.sequence - b.sequence)
  const targetIdx = sorted.findIndex(r => r.localityId === targetLocalityId)
  if (targetIdx < 0) return null
  if (targetIdx === 0) return { minutes: 0, complete: true }

  let sum = 0
  for (let i = 1; i <= targetIdx; i++) {
    const dm = sorted[i].deltaMinutes
    if (dm == null) return { minutes: 0, complete: false }
    sum += dm
  }
  return { minutes: sum, complete: true }
}

/** Resolves the crossing-instant offset (4.2) for every line in a group: the
 *  per-leg sum when complete, falling back to a single origin↔delta
 *  TravelTimeMatrix lookup otherwise (same pattern as resolveNearestDepot).
 *  Shared between the generator modal and the read-only frequency panels so
 *  the two never drift apart on how an offset is derived. A line silently
 *  drops out of the returned map when neither source can resolve it. */
export async function resolveGroupOffsets(
  group:               Pick<DeltaGroup, 'direction' | 'deltaLocalityId' | 'lineIds'>,
  legsByLineDirection: Map<string, Partial<Record<Direction, RouteLegRef[]>>>,
  getOriginLocalityId: (lineId: string, direction: Direction) => string | null,
  getTravelTimeFn:     (originId: string, destinationId: string) => Promise<number | null>,
): Promise<Map<string, number>> {
  const offsets = new Map<string, number>()
  for (const lineId of group.lineIds) {
    const legs = legsByLineDirection.get(lineId)?.[group.direction] ?? []
    const sum  = sumDeltaMinutesToLocality(legs, group.deltaLocalityId)
    if (sum?.complete) { offsets.set(lineId, sum.minutes); continue }
    const originId = getOriginLocalityId(lineId, group.direction)
    if (!originId) continue
    const fallback = await getTravelTimeFn(originId, group.deltaLocalityId)
    if (fallback != null) offsets.set(lineId, fallback)
  }
  return offsets
}

// ── 4.3 — interleave without recolliding ────────────────────────────────────

export type PriorityMode = 'base' | 'delta'

// The round's passenger leg in `direction` — a reserved-counterflow deadrun runs empty and
// serves nobody on the trunk, so it never counts as a crossing at the delta.
function productiveLeg(round: GeneratedRound, direction: Direction) {
  return round.legs.find(l => l.direction === direction && !l.isDeadrun)
}

export interface InterleaveParams {
  perLineRounds:          Map<string, GeneratedRound[]> // already generated independently per line (Fase 3, unchanged)
  crossingOffsetMinutes:  Map<string, number>            // 4.2 offset, per line, for this direction's delta
  direction:               Direction
  minTrunkHeadwayMinutes: number
  // Cap on how far a round can move, as a fraction of its own "natural
  // headway" (distance to its nearest same-line neighbor at the crossing,
  // before any adjustment) — default proposal was half; exposed as a
  // configurable field in the modal.
  maxShiftFraction:        number
  mode:                    PriorityMode
  // Required when mode === 'delta': that line's rounds never move — every
  // needed adjustment against it is absorbed entirely by the other line.
  principalLineId?:        string
  // per line, the maneuver margin its block assignment runs with (assignRoundsToBlocks) —
  // used to learn which round follows which on the same vehicle before any shift
  maneuverMarginByLineId?: Map<string, number>
}

// A vehicle link between two rounds of the same line, as the line's own block assignment
// (unshifted rounds) chains them: `next` runs on the vehicle that just ran `prev`, `idle`
// minutes after it is ready again. A shift must keep shift(next) - shift(prev) >= -idle, or
// the vehicle is not back in time and the block assignment after the interleave opens one more.
interface VehicleLink { prev: number; next: number; idle: number }

function vehicleLinks(rounds: GeneratedRound[], maneuverMarginMinutes: number): VehicleLink[] {
  const indexById = new Map(rounds.map((r, i) => [r.id, i]))
  const links: VehicleLink[] = []
  for (const block of assignRoundsToBlocks(rounds, maneuverMarginMinutes)) {
    for (let k = 1; k < block.rounds.length; k++) {
      const prev = block.rounds[k - 1], next = block.rounds[k]
      const prevIdx = indexById.get(prev.id), nextIdx = indexById.get(next.id)
      if (prevIdx == null || nextIdx == null) continue
      // placed rounds: a round the margin delayed already starts at its vehicle's ready time
      links.push({ prev: prevIdx, next: nextIdx, idle: Math.max(0, next.legs[0].departureMinutes - prev.readyAgainMinutes) })
    }
  }
  return links
}

interface CrossingEntry { lineId: string; roundIndex: number; crossingMinutes: number; naturalHeadway: number }

/** Entrelaçamento por deslocamento (4.3, abordagem A). Runs a single
 *  left-to-right sweep over every round's crossing instant at the delta,
 *  sorted chronologically across the whole group: whenever two consecutive
 *  crossings from different lines are closer than minTrunkHeadwayMinutes,
 *  nudges them apart. In `base` mode both sides give way, proportionally to
 *  their own slack (a line with more room to move absorbs more of the
 *  adjustment) — so no single line always eats the correction. In `delta`
 *  mode the Principal line's rounds are the fixed reference: the other lines are
 *  first spread evenly across each gap between two Principal crossings (giving up
 *  their own frequency for the trunk's), then absorb whatever adjustment the sweep
 *  still needs (still capped by their own slack). Whenever the
 *  cap isn't enough to fully resolve a pair, it degrades silently (partial
 *  intercalation) rather than warning — the user reviews and adjusts
 *  manually what matters.
 *
 *  Known simplification: this is one forward sweep, not an iterative
 *  equilibrium — a round nudged here can end up closer to its own next
 *  same-line round than before (that pair is never itself checked, since
 *  same-line pairs aren't a trunk collision). The natural-headway cap bounds
 *  how bad this can get, but doesn't eliminate it; see the risk noted in the
 *  plan doc for very uneven group frequencies. */
export function interleaveDeltaGroup(params: InterleaveParams): Map<string, GeneratedRound[]> {
  const { perLineRounds, crossingOffsetMinutes, direction, minTrunkHeadwayMinutes, maxShiftFraction, mode, principalLineId, maneuverMarginByLineId } = params

  const perLineCrossings = new Map<string, (number | null)[]>()
  for (const [lineId, rounds] of perLineRounds) {
    const offset = crossingOffsetMinutes.get(lineId)
    perLineCrossings.set(lineId, rounds.map(r => {
      if (offset == null) return null
      const leg = productiveLeg(r, direction)
      return leg ? leg.departureMinutes + offset : null
    }))
  }

  const entries: CrossingEntry[] = []
  for (const [lineId, list] of perLineCrossings) {
    const known = list.filter((v): v is number => v != null)
    list.forEach((crossingMinutes, roundIndex) => {
      if (crossingMinutes == null) return
      const idx  = known.indexOf(crossingMinutes)
      const prev = known[idx - 1]
      const next = known[idx + 1]
      const gaps = [prev != null ? crossingMinutes - prev : null, next != null ? next - crossingMinutes : null]
        .filter((g): g is number => g != null)
      const naturalHeadway = gaps.length > 0 ? Math.min(...gaps) : Infinity
      entries.push({ lineId, roundIndex, crossingMinutes, naturalHeadway })
    })
  }
  entries.sort((a, b) => a.crossingMinutes - b.crossingMinutes)

  const shift = new Map<string, number>()
  const key = (e: { lineId: string; roundIndex: number }) => `${e.lineId}:${e.roundIndex}`
  const currentTime = (e: CrossingEntry) => e.crossingMinutes + (shift.get(key(e)) ?? 0)

  // The interleave only sees the trunk; these bounds keep every move within what the line's
  // own vehicles can run (see VehicleLink), so it never costs a vehicle the line didn't need.
  const linksIn  = new Map<string, VehicleLink>()
  const linksOut = new Map<string, VehicleLink>()
  for (const [lineId, rounds] of perLineRounds) {
    for (const link of vehicleLinks(rounds, maneuverMarginByLineId?.get(lineId) ?? DEFAULT_MANEUVER_MARGIN_MINUTES)) {
      linksIn.set(`${lineId}:${link.next}`, link)
      linksOut.set(`${lineId}:${link.prev}`, link)
    }
  }
  const shiftOf = (lineId: string, roundIndex: number) => shift.get(`${lineId}:${roundIndex}`) ?? 0
  const lowestShift = (e: CrossingEntry) => {
    const link = linksIn.get(key(e))
    return link ? shiftOf(e.lineId, link.prev) - link.idle : -Infinity
  }
  const highestShift = (e: CrossingEntry) => {
    const link = linksOut.get(key(e))
    return link ? shiftOf(e.lineId, link.next) + link.idle : Infinity
  }

  // delta mode: the Principal stays put and every other line gives up its own frequency
  // for the trunk's — the crossings falling between two consecutive Principal crossings
  // are spread evenly across that gap (one alone lands on its middle). Still capped by
  // maxShiftFraction and a service requirement's window; crossings before the
  // Principal's first or after its last have no gap to share and are left to the sweep.
  if (mode === 'delta' && principalLineId) {
    const principal = entries.filter(e => e.lineId === principalLineId).map(e => e.crossingMinutes)
    for (let k = 0; k < principal.length - 1; k++) {
      const from = principal[k]
      const to   = principal[k + 1]
      const inGap = entries.filter(e => e.lineId !== principalLineId && e.crossingMinutes >= from && e.crossingMinutes < to)
      if (inGap.length === 0) continue
      const step = (to - from) / (inGap.length + 1)
      inGap.forEach((e, j) => {
        const want  = from + step * (j + 1) - e.crossingMinutes
        const cap   = e.naturalHeadway === Infinity ? Math.abs(want) : e.naturalHeadway * maxShiftFraction
        const slack = perLineRounds.get(e.lineId)![e.roundIndex].slack
        const free  = Math.max(-Math.min(cap, slack?.early ?? Infinity), Math.min(Math.min(cap, slack?.late ?? Infinity), want))
        const moved = Math.max(Math.min(0, lowestShift(e)), Math.min(Math.max(0, highestShift(e)), free))
        if (moved !== 0) shift.set(key(e), moved)
      })
    }
    entries.sort((a, b) => currentTime(a) - currentTime(b))
  }

  for (let i = 0; i < entries.length - 1; i++) {
    const a = entries[i]
    const b = entries[i + 1]
    if (a.lineId === b.lineId) continue // same line — its own frequency, not a trunk collision

    const gap = currentTime(b) - currentTime(a)
    if (gap >= minTrunkHeadwayMinutes) continue
    const needed = minTrunkHeadwayMinutes - gap

    const capA   = a.naturalHeadway === Infinity ? needed : a.naturalHeadway * maxShiftFraction
    const capB   = b.naturalHeadway === Infinity ? needed : b.naturalHeadway * maxShiftFraction
    // a round covering a service requirement (GeneratedRound.slack) never leaves its window
    const roundA = perLineRounds.get(a.lineId)![a.roundIndex]
    const roundB = perLineRounds.get(b.lineId)![b.roundIndex]
    const pinA   = roundA.slack ? Math.max(0, roundA.slack.early + (shift.get(key(a)) ?? 0)) : Infinity
    const pinB   = roundB.slack ? Math.max(0, roundB.slack.late  - (shift.get(key(b)) ?? 0)) : Infinity
    const slackA = Math.min(pinA, Math.max(0, capA - Math.abs(shift.get(key(a)) ?? 0)), Math.max(0, (shift.get(key(a)) ?? 0) - lowestShift(a)))
    const slackB = Math.min(pinB, Math.max(0, capB - Math.abs(shift.get(key(b)) ?? 0)), Math.max(0, highestShift(b) - (shift.get(key(b)) ?? 0)))

    let backA = 0 // a moves earlier
    let fwdB  = 0 // b moves later

    if (mode === 'delta' && principalLineId && a.lineId === principalLineId) {
      fwdB = Math.min(needed, slackB)
    } else if (mode === 'delta' && principalLineId && b.lineId === principalLineId) {
      backA = Math.min(needed, slackA)
    } else {
      const totalSlack = slackA + slackB
      backA = totalSlack > 0 ? Math.min(slackA, needed * (slackA / totalSlack)) : 0
      fwdB  = Math.min(slackB, needed - backA)
    }

    if (backA > 0) shift.set(key(a), (shift.get(key(a)) ?? 0) - backA)
    if (fwdB  > 0) shift.set(key(b), (shift.get(key(b)) ?? 0) + fwdB)
  }

  const result = new Map<string, GeneratedRound[]>()
  for (const [lineId, rounds] of perLineRounds) {
    result.set(lineId, rounds.map((r, roundIndex) => {
      const delta = shift.get(`${lineId}:${roundIndex}`)
      if (!delta) return r
      return {
        ...r,
        legs: r.legs.map(l => ({ ...l, departureMinutes: l.departureMinutes + delta, arrivalMinutes: l.arrivalMinutes + delta })),
        readyAgainMinutes: r.readyAgainMinutes + delta,
      }
    }))
  }
  return result
}

export const DEFAULT_MIN_TRUNK_HEADWAY_MINUTES = 3
export const DEFAULT_MAX_SHIFT_FRACTION = 0.5

// ── 4.4 — flexible start ─────────────────────────────────────────────────────

/** Cap (minutes, either direction) on how far a "Início flexível" line's
 *  operating start can drift from the informed value while searching for a
 *  better phase against the rest of its delta group(s) — a fixed budget, not
 *  proportional to frequency (unlike interleaveDeltaGroup's per-round
 *  maxShiftFraction), since this is a one-time whole-line rephasing decided
 *  before any interleaving happens, not a per-round nudge. */
export const FLEXIBLE_START_RANGE_MINUTES = 30
export const FLEXIBLE_START_STEP_MINUTES = 1

/** Earliest crossing-instant among a line's generated rounds for one
 *  direction, or null when that direction never appears — used by the
 *  flexible-start search (4.4) to check whether a candidate start would
 *  reorder which group participant reaches the delta first. */
export function earliestCrossingMinutes(
  rounds: GeneratedRound[],
  direction: Direction,
  offsetMinutes: number,
): number | null {
  let earliest: number | null = null
  for (const r of rounds) {
    const leg = productiveLeg(r, direction)
    if (!leg) continue
    const crossing = leg.departureMinutes + offsetMinutes
    if (earliest == null || crossing < earliest) earliest = crossing
  }
  return earliest
}

/** How far a line's crossings sit from the middle of the gap the other lines leave
 *  at the delta (minutes, summed) — 0 when every crossing falls halfway between the
 *  others'. Crossings before the others' first or after their last have no gap and
 *  don't count. The flexible-start search (4.4) scores the interleaved result with
 *  it: the shift alone can't tell a good phase from a stuck one, since a line whose
 *  vehicles have no idle time can't be shifted at all and every start costs 0. */
export function measureTrunkMisfit(
  rounds: Map<string, GeneratedRound[]>,
  lineId: string,
  crossingOffsetMinutes: Map<string, number>,
  direction: Direction,
): number {
  const crossings = (id: string) => {
    const offset = crossingOffsetMinutes.get(id)
    if (offset == null) return []
    return (rounds.get(id) ?? []).flatMap(r => {
      const leg = productiveLeg(r, direction)
      return leg ? [leg.departureMinutes + offset] : []
    })
  }
  const others = [...rounds.keys()].filter(id => id !== lineId).flatMap(crossings).sort((a, b) => a - b)
  let total = 0
  for (const c of crossings(lineId)) {
    const next = others.findIndex(o => o > c)
    if (next <= 0) continue
    total += Math.abs(c - (others[next - 1] + others[next]) / 2)
  }
  return total
}

/** Total absolute movement interleaveDeltaGroup applied to a set of rounds —
 *  compares each round's anchor-leg departure before/after. Part of the
 *  flexible-start search's (4.4) score, next to measureTrunkMisfit: between two
 *  equally good phases, the one that moves less wins. */
export function measureInterleaveShift(
  before: Map<string, GeneratedRound[]>,
  after:  Map<string, GeneratedRound[]>,
): number {
  let total = 0
  for (const [lineId, afterRounds] of after) {
    const beforeRounds = before.get(lineId)
    if (!beforeRounds) continue
    afterRounds.forEach((r, i) => {
      const b = beforeRounds[i]
      if (b) total += Math.abs(r.legs[0].departureMinutes - b.legs[0].departureMinutes)
    })
  }
  return total
}
