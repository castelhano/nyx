// Goal planning trunks (docs/architecture/transit/goal-planning.md, Trunks): two lines whose routes
// pass the same registered stops in the same order share a stretch — the planner interleaves them so
// that, there, their departures alternate. Taken from the stops the planner registers on the routes,
// never inferred from the map: the stop order gives the flow's direction.

import type { Direction, GenAnchor, GeneratedLeg, GeneratedRound } from '../line-generator/line-generator'

export interface TrunkRouteInput {
  lineId:    string
  code:      string
  direction: Direction
  // the route's registered stops in order, with where each sits along the trip (routeStopFractions)
  stops:     { localityId: string; name: string; fraction: number }[]
}

/** One shared stretch: `line`'s route in `direction` and `partner`'s in `partnerDirection` pass the
 *  same stops, in order — from the first shared one to the last. */
export interface GoalTrunkStretch {
  direction:        Direction
  partnerDirection: Direction
  stops:            string[]
  // where the first and the last shared stop sit along each line's trip
  fraction:           number
  partnerFraction:    number
  fractionEnd:        number
  partnerFractionEnd: number
}

/** Two lines with at least one shared stretch — lineId < partnerLineId; `stretches` as seen from
 *  `lineId`'s side. */
export interface GoalTrunk {
  lineId:        string
  code:          string
  partnerLineId: string
  partnerCode:   string
  stretches:     GoalTrunkStretch[]
}

// a stretch needs this many shared stops (a stop and the next one shared, in the same order)
const MIN_SHARED_STOPS = 2

/** Longest common subsequence of two stop lists (by locality), as index pairs. */
function commonStops(a: TrunkRouteInput['stops'], b: TrunkRouteInput['stops']): [number, number][] {
  const n = a.length, m = b.length
  const len = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0))
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      len[i][j] = a[i].localityId === b[j].localityId ? len[i + 1][j + 1] + 1 : Math.max(len[i + 1][j], len[i][j + 1])
    }
  }
  const out: [number, number][] = []
  let i = 0, j = 0
  while (i < n && j < m) {
    if (a[i].localityId === b[j].localityId) { out.push([i, j]); i++; j++ }
    else if (len[i + 1][j] >= len[i][j + 1]) i++
    else j++
  }
  return out
}

/** The trunks among the given routes (one per line and direction). Only routes with a registered
 *  stop between origin and destination take part: the lines the planner registered the stops of. */
export function detectGoalTrunks(routes: TrunkRouteInput[]): GoalTrunk[] {
  const eligible = routes.filter(r => r.stops.length > 2)
  const byPair = new Map<string, GoalTrunk>()
  for (const a of eligible) {
    for (const b of eligible) {
      if (a.lineId >= b.lineId) continue
      const shared = commonStops(a.stops, b.stops)
      if (shared.length < MIN_SHARED_STOPS) continue
      const key   = `${a.lineId}|${b.lineId}`
      const trunk = byPair.get(key) ?? { lineId: a.lineId, code: a.code, partnerLineId: b.lineId, partnerCode: b.code, stretches: [] }
      trunk.stretches.push({
        direction:        a.direction,
        partnerDirection: b.direction,
        stops:            shared.map(([i]) => a.stops[i].name),
        fraction:           a.stops[shared[0][0]].fraction,
        partnerFraction:    b.stops[shared[0][1]].fraction,
        fractionEnd:        a.stops[shared[shared.length - 1][0]].fraction,
        partnerFractionEnd: b.stops[shared[shared.length - 1][1]].fraction,
      })
      byPair.set(key, trunk)
    }
  }
  return [...byPair.values()].sort((x, y) => x.code.localeCompare(y.code, 'pt-BR', { numeric: true }) || x.partnerCode.localeCompare(y.partnerCode, 'pt-BR', { numeric: true }))
}

/** Who fits into whom: a line regenerated next to one that isn't fits into its current times; when
 *  both are regenerated, the one with fewer departures fits into the other, generated first. Null:
 *  neither is regenerated. */
export function trunkRoles(
  trunk:       Pick<GoalTrunk, 'lineId' | 'partnerLineId'>,
  regenerated: Set<string>,
  departures:  (lineId: string) => number,
): { aligner: string; base: string } | null {
  const a = regenerated.has(trunk.lineId), b = regenerated.has(trunk.partnerLineId)
  if (!a && !b) return null
  if (a && !b) return { aligner: trunk.lineId, base: trunk.partnerLineId }
  if (b && !a) return { aligner: trunk.partnerLineId, base: trunk.lineId }
  return departures(trunk.lineId) <= departures(trunk.partnerLineId)
    ? { aligner: trunk.lineId, base: trunk.partnerLineId }
    : { aligner: trunk.partnerLineId, base: trunk.lineId }
}

/** A stretch seen from the partner's side. */
const flip = (s: GoalTrunkStretch): GoalTrunkStretch => ({
  direction: s.partnerDirection, partnerDirection: s.direction, stops: s.stops,
  fraction: s.partnerFraction, partnerFraction: s.fraction, fractionEnd: s.partnerFractionEnd, partnerFractionEnd: s.fractionEnd,
})

/** The stretch an aligner uses: the longest one, seen from the aligner's side. */
export function alignerStretch(trunk: GoalTrunk, aligner: string): GoalTrunkStretch {
  const best = [...trunk.stretches].sort((x, y) => y.stops.length - x.stops.length)[0]
  return aligner === trunk.lineId ? best : flip(best)
}

/** How much of the line's round trip runs in a trunk with each partner (0–1): per direction, the
 *  longest shared stretch's part of the trip, averaged over the two directions — the part of the
 *  line's passengers who also have the partner's buses. */
export function trunkShares(trunks: GoalTrunk[], lineId: string): { partnerLineId: string; share: number }[] {
  const out: { partnerLineId: string; share: number }[] = []
  for (const t of trunks) {
    if (t.lineId !== lineId && t.partnerLineId !== lineId) continue
    const mine = t.lineId === lineId
    const byDirection = new Map<Direction, number>()
    for (const raw of t.stretches) {
      const s = mine ? raw : flip(raw)
      byDirection.set(s.direction, Math.max(byDirection.get(s.direction) ?? 0, Math.max(0, s.fractionEnd - s.fraction)))
    }
    const share = [...byDirection.values()].reduce((a, b) => a + b, 0) / 2
    if (share > 0) out.push({ partnerLineId: mine ? t.partnerLineId : t.lineId, share: Math.min(1, share) })
  }
  return out
}

/** The leg is the one an anchor holds (first/last trip, a marco): same direction, its time at the
 *  anchor's point inside the anchor's window. */
export function legHeldBy(anchors: GenAnchor[]): (leg: GeneratedLeg) => boolean {
  return leg => anchors.some(a => {
    if (a.direction !== leg.direction || leg.isDeadrun) return false
    const t = leg.departureMinutes + a.fraction * (leg.arrivalMinutes - leg.departureMinutes)
    return t >= a.from - 1e-6 && t <= a.to + 1e-6
  })
}

/** Shifts the aligner's rounds so that, at the stretch's first shared stop, its passages spread
 *  evenly over the base's gaps — alternating when the frequencies match. `basePassages`: the base's
 *  times at that stop (several bases: their union). A round moves whole when no leg of it is held
 *  (`held`: first/last trip, marcos); when only its first leg is, its second can still be delayed
 *  (a longer stand at the terminal — never shorter). A move is at most half the gap to the next
 *  passage; past the base's first and last passages only the nearest one moves. */
export function interleaveRounds(
  rounds:       GeneratedRound[],
  direction:    Direction,
  fraction:     number,
  basePassages: number[],
  held:         (leg: GeneratedLeg) => boolean = () => false,
): { rounds: GeneratedRound[]; moved: number } {
  const sorted = [...basePassages].sort((a, b) => a - b)
  // a gap before the base's first passage and after its last: there only the passage nearest the
  // base's moves (to the middle), so it doesn't run along with it — the rest is past the trunk
  const extended = sorted.length >= 2
  const base = extended
    ? [sorted[0] - (sorted[1] - sorted[0]), ...sorted, sorted[sorted.length - 1] + (sorted[sorted.length - 1] - sorted[sorted.length - 2])]
    : sorted
  const passageOf = (r: GeneratedRound) => {
    const leg = r.legs.find(l => l.direction === direction && !l.isDeadrun)
    return leg ? leg.departureMinutes + fraction * (leg.arrivalMinutes - leg.departureMinutes) : null
  }
  const items = rounds
    .map((round, i) => ({ i, passage: passageOf(round) }))
    .filter((x): x is { i: number; passage: number } => x.passage != null)
    .sort((a, b) => a.passage - b.passage)

  const out = [...rounds]
  let moved = 0
  for (let g = 0; g + 1 < base.length; g++) {
    const lo = base[g], hi = base[g + 1]
    // a passage right on the base's (the worst case) counts in the gap it opens
    let inGap = items.filter(x => x.passage >= lo - 0.5 && x.passage < hi - 0.5)
    if (extended && g === 0)               inGap = inGap.slice(-1)
    if (extended && g === base.length - 2) inGap = inGap.slice(0, 1)
    if (inGap.length === 0) continue
    const edge = extended && (g === 0 || g === base.length - 2)
    inGap.forEach((x, k) => {
      const round  = rounds[x.i]
      const target = edge ? (lo + hi) / 2 : lo + (k + 1) * (hi - lo) / (inGap.length + 1)
      const at     = items.indexOf(x)
      const gaps   = [items[at - 1], items[at + 1]].filter(Boolean).map(y => Math.abs(y.passage - x.passage))
      const limit  = gaps.length > 0 ? Math.min(...gaps) / 2 : Infinity
      const shift  = target - x.passage
      if (Math.abs(shift) < 0.5 || Math.abs(shift) > limit) return

      const heldLegs = round.legs.map(held)
      const at2      = round.legs.findIndex(l => l.direction === direction && !l.isDeadrun)
      const move = (l: GeneratedLeg) => ({ ...l, departureMinutes: l.departureMinutes + shift, arrivalMinutes: l.arrivalMinutes + shift })
      if (!heldLegs.some(Boolean)) {
        out[x.i] = { ...round, legs: round.legs.map(move), readyAgainMinutes: round.readyAgainMinutes + shift }
      } else if (shift > 0 && at2 === round.legs.length - 1 && at2 > 0 && !heldLegs[at2] && heldLegs.slice(0, at2).every(Boolean)) {
        out[x.i] = { ...round, legs: round.legs.map((l, i) => (i === at2 ? move(l) : l)), readyAgainMinutes: round.readyAgainMinutes + shift }
      } else return
      moved++
    })
  }
  // assignRoundsToBlocks walks the rounds by departure
  out.sort((a, b) => a.legs[0].departureMinutes - b.legs[0].departureMinutes)
  return { rounds: out, moved }
}
