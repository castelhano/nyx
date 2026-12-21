// Line demand review — the reconciliation itself, pure (no Prisma, no HTTP).
// docs/architecture/transit/line-demand.md
//
// A Prodata boarding gets the vehicle and the time right; the line and the direction are what
// the driver left set on the validator. A vehicle runs one trip at a time, so a boarding that
// falls in a Cittati trip of its vehicle takes that trip's line and direction ("GPS wins").
//
// Times are minutes from midnight of the reviewed operational day D: D+1 01:00 = 1500, and a
// trip of D-1 has negative times.

export type Direction = 'OUTBOUND' | 'INBOUND'

export interface CalcValidation {
  id:        string
  t:         number
  vehicle:   string
  line:      string
  direction: Direction | null
}

export interface CalcTrip {
  id:           string
  dayOffset:    number            // -1, 0, +1 from D
  line:         string
  direction:    Direction
  vehicle:      string
  slot:         string
  route:        string
  endPoint:     string
  plannedStart: number | null
  plannedEnd:   number | null
  start:        number | null
  end:          number | null
  done:         boolean
  extra:        boolean
  reason:       string | null
}

// what the review screen and the confirmation work from (stored as DemandReview.result)
export interface ReviewTrip {
  id:           string
  line:         string
  direction:    Direction
  vehicle:      string
  slot:         string
  plannedStart: number | null
  from:         number          // window used to match boardings
  to:           number
  done:         boolean
  extra:        boolean
  cut:          boolean
  reason:       string | null
  boardings:    number          // assigned by the automatic stages
}

export interface Suggestion {
  tripId:     string
  confidence: number
  premarked:  boolean
  // the boardings fit a timetable slot whose planned vehicle didn't run it: the trips were made
  // by this vehicle instead (carro trocado). The planned vehicle of the slot.
  swapFor?:   string
}

export interface Block {
  id:          string           // first validation's id
  vehicle:     string
  from:        number
  to:          number
  validations: Array<[string, number]>   // [id, t]
  line:        string           // Prodata's, most frequent in the block
  direction:   Direction | null
  suggestion:  Suggestion | null
}

export interface CountRow {
  line:      string
  direction: Direction
  hour:      number
  n:         number
  noGps:     boolean
}

export interface DemandReviewResult {
  day:       string
  counts:    CountRow[]         // automatic stages, by line / direction / hour
  summary: {
    total:         number       // boardings that belong to D
    stageA:        number
    stageB:        number
    noGps:         number
    divergentLine: number       // A/B boardings whose Prodata line wasn't the trip's
    inCutTrip:     number
    suggested:     number
    pending:       number       // left over with no suggestion
    otherDay:      number       // read but belonging to D-1 / D+1
  }
  lines:     Array<{ line: string; trips: number; omitted: number; cut: number }>
  trips:     ReviewTrip[]       // trips of D
  blocks:    Block[]
}

// ── parameters (the outside tool's, flow/pax_consolidar settings.js) ────────

export const TOLERANCE_BEFORE   = 20    // stage B: before the GPS departure (terminal boarding)
export const TOLERANCE_AFTER    = 20    // stage B: after the recorded arrival
// turning point: whoever boards in the last stretch of an outbound trip is already travelling back
// (Cittati often ends the outbound only as the inbound leaves). The stretch is a share of the trip,
// so a short feeder and a long line are both covered
export const TURN_SHARE         = 0.1
export const TURN_MIN           = 1     // minutes
export const TURN_MAX           = 5
export const SUGGEST_RADIUS     = 30    // stage C: candidate trips this close to the window
export const SUGGEST_SHORT      = 15
export const MIN_CONFIDENCE     = 50
export const PREMARK_CONFIDENCE = 70
export const BLOCK_GAP          = 10    // minutes between two boardings of a vehicle that split a block
export const DAY_CUT            = 180   // a boarding with no trip before 03:00 belongs to the day before
export const CUT_TRIP_MAX_SHARE = 0.25  // end point used by at most this share of the route's trips
const WEIGHTS = { vehicle: 45, line: 20, direction: 10, short: 20, long: 15 }
// the operator's "it ran" reasons (Cittati README → motivo)
const RAN_REASON = /^#0[1-4]/
// swapped vehicle: a slot is taken when at least this many of the vehicle's leftovers fall in its
// missed trips, and those trips hold at least this share of the vehicle's leftovers on that line
export const SWAP_MIN_BOARDINGS = 5
export const SWAP_MIN_SHARE     = 0.6

type Window = { from: number; to: number }

interface Ready extends CalcTrip { win: Window; cut: boolean }

// `only`: keep the result to these lines. Everything is still matched against every trip — a
// boarding of another line's trip must not end up here — and then what isn't theirs is dropped:
// what stays is the boardings placed on a trip of theirs, and the leftovers suggested to one or
// registered as theirs.
export function reconcile(day: string, validations: CalcValidation[], trips: CalcTrip[], only?: string[]): DemandReviewResult {
  const mine = (...lines: string[]) => !only || lines.some(l => only.includes(l))
  const ready = trips.map(t => ({ ...t, win: windowOf(t), cut: false })).filter((t): t is Ready => t.win !== null)
  markCutTrips(ready)

  const byVehicle = new Map<string, Ready[]>()
  for (const t of ready) if (t.vehicle) push(byVehicle, t.vehicle, t)
  for (const list of byVehicle.values()) list.sort((a, b) => a.win.from - b.win.from)
  const gpsLines = new Set(ready.map(t => t.line))

  const summary = { total: 0, stageA: 0, stageB: 0, noGps: 0, divergentLine: 0, inCutTrip: 0, suggested: 0, pending: 0, otherDay: 0 }
  const counts  = new Map<string, CountRow>()
  const tripN   = new Map<string, number>()
  const left: CalcValidation[] = []

  const count = (line: string, direction: Direction, t: number, noGps: boolean) => {
    const hour = hourOf(t)
    const key  = `${line}|${direction}|${hour}|${noGps ? 1 : 0}`
    const row  = counts.get(key)
    if (row) row.n++
    else counts.set(key, { line, direction, hour, n: 1, noGps })
  }

  for (const v of validations) {
    const done   = (byVehicle.get(v.vehicle) ?? []).filter(t => t.done)
    const inside = turning(v.t, matchInside(v.t, done), done)
    const trip   = inside ?? matchTolerance(v.t, done)

    if (trip) {
      if (!mine(trip.line)) continue
      if (trip.dayOffset !== 0) { summary.otherDay++; continue }
      summary.total++
      if (inside) summary.stageA++
      else summary.stageB++
      if (v.line !== trip.line) summary.divergentLine++
      if (trip.cut) summary.inCutTrip++
      tripN.set(trip.id, (tripN.get(trip.id) ?? 0) + 1)
      count(trip.line, trip.direction, v.t, false)
      continue
    }

    if (!gpsLines.has(v.line) && v.direction) {
      if (!mine(v.line)) continue
      if (!ownsDay(v.t)) { summary.otherDay++; continue }
      summary.total++
      summary.noGps++
      count(v.line, v.direction, v.t, true)
      continue
    }
    left.push(v)
  }

  // ── stage C: suggestions for what's left, grouped into blocks per vehicle ──
  const swaps     = swappedVehicles(left, ready, validations)
  const suggested: Array<{ v: CalcValidation; s: Suggestion | null }> = []
  for (const v of left) {
    const best = swaps.get(v.id) ?? suggest(v, ready)
    if (!mine(v.line, best?.trip.line ?? v.line)) continue
    if (best && best.trip.dayOffset !== 0) { summary.otherDay++; continue }
    if (!best && !ownsDay(v.t)) { summary.otherDay++; continue }
    summary.total++
    if (best) summary.suggested++
    else summary.pending++
    suggested.push({ v, s: best ? best.suggestion : null })
  }

  // a vehicle left for review keeps all its trips: the person decides by what it was doing
  const inReview = new Set(suggested.map(({ v }) => v.vehicle))
  const pointed  = new Set(suggested.map(({ s }) => s?.tripId))
  const dayTrips = ready.filter(t => t.dayOffset === 0 && (mine(t.line) || inReview.has(t.vehicle) || pointed.has(t.id)))
  return {
    day,
    counts: [...counts.values()].sort((a, b) => a.line.localeCompare(b.line) || a.direction.localeCompare(b.direction) || a.hour - b.hour),
    summary,
    lines:  lineStats(dayTrips.filter(t => mine(t.line))),
    trips:  dayTrips
      .sort((a, b) => a.vehicle.localeCompare(b.vehicle) || a.win.from - b.win.from)
      .map(t => ({
        id: t.id, line: t.line, direction: t.direction, vehicle: t.vehicle, slot: t.slot, plannedStart: t.plannedStart,
        from: t.win.from, to: t.win.to, done: t.done, extra: t.extra, cut: t.cut, reason: t.reason, boardings: tripN.get(t.id) ?? 0,
      })),
    blocks: blocksOf(suggested),
  }
}

// hour bucket of a boarding: after-midnight boardings of D's trips fall in 0, 1…
export function hourOf(t: number): number {
  return ((Math.floor(t / 60) % 24) + 24) % 24
}

// a boarding with no trip belongs to D from 03:00 of D to 03:00 of D+1
function ownsDay(t: number): boolean {
  return t >= DAY_CUT && t < 1440 + DAY_CUT
}

// done trip: its GPS times; a trip with one actual time: that side + the planned duration;
// otherwise (missed, no times): the planned window
export function windowOf(t: CalcTrip): Window | null {
  const planned = t.plannedStart != null && t.plannedEnd != null ? Math.max(0, t.plannedEnd - t.plannedStart) : null
  let from: number | null, to: number | null
  if (t.start != null && t.end != null)          { from = t.start; to = t.end }
  else if (t.start != null)                      { from = t.start; to = planned != null ? t.start + planned : t.start }
  else if (t.end != null)                        { to = t.end;     from = planned != null ? t.end - planned : t.end }
  else                                           { from = t.plannedStart; to = t.plannedEnd }
  if (from == null || to == null) return null
  return { from, to: Math.max(from, to) }
}

// stage A: inside the trip's window; overlapping windows → the trip started last
function matchInside(t: number, trips: Ready[]): Ready | null {
  let best: Ready | null = null
  for (const trip of trips) if (t >= trip.win.from && t <= trip.win.to && (!best || trip.win.from > best.win.from)) best = trip
  return best
}

// a boarding in the last stretch of an outbound trip goes to the vehicle's next trip, when that is
// the same line's inbound leaving soon after; a trip cut short doesn't reach the turning point
function turning(t: number, trip: Ready | null, trips: Ready[]): Ready | null {
  if (!trip || trip.direction !== 'OUTBOUND' || trip.end == null || trip.cut) return trip
  const stretch = Math.min(TURN_MAX, Math.max(TURN_MIN, Math.round((trip.win.to - trip.win.from) * TURN_SHARE)))
  if (t < trip.win.to - stretch) return trip
  const next = trips.find(n => n.win.from > trip.win.from)   // sorted by start
  const turns = next && next.line === trip.line && next.direction === 'INBOUND' && next.win.from <= trip.win.to + TOLERANCE_BEFORE
  return turns ? next : trip
}

// stage B: within the tolerance; the trip whose start is closest wins, so a boarding at the
// terminal goes to the trip leaving, not to the one that just arrived
function matchTolerance(t: number, trips: Ready[]): Ready | null {
  let best: Ready | null = null, bestDelta = Infinity
  for (const trip of trips) {
    if (t < trip.win.from - TOLERANCE_BEFORE || t > trip.win.to + TOLERANCE_AFTER) continue
    const delta = Math.abs(t - trip.win.from)
    if (delta < bestDelta) { best = trip; bestDelta = delta }
  }
  return best
}

function suggest(v: CalcValidation, trips: Ready[]): { trip: Ready; suggestion: Suggestion } | null {
  let best: Ready | null = null, bestScore = -1
  for (const trip of trips) {
    if (v.t < trip.win.from - SUGGEST_RADIUS || v.t > trip.win.to + SUGGEST_RADIUS) continue
    const short = v.t >= trip.win.from - SUGGEST_SHORT && v.t <= trip.win.to + SUGGEST_SHORT
    const score = Math.min(100,
      (v.vehicle && v.vehicle === trip.vehicle ? WEIGHTS.vehicle : 0) +
      (v.line === trip.line ? WEIGHTS.line : 0) +
      (v.direction === trip.direction ? WEIGHTS.direction : 0) +
      (short ? WEIGHTS.short : WEIGHTS.long))
    if (score > bestScore) { best = trip; bestScore = score }
  }
  if (!best || bestScore < MIN_CONFIDENCE) return null
  // a missed trip the operator says ran (#01–#04), boarded on its own vehicle, comes pre-marked
  const ranMissed = !best.done && v.vehicle === best.vehicle && !!best.reason && RAN_REASON.test(best.reason)
  return { trip: best, suggestion: { tripId: best.id, confidence: bestScore, premarked: bestScore >= PREMARK_CONFIDENCE || ranMissed } }
}

// Carro trocado: a vehicle with boardings and no trip to match them (often none at all that day)
// ran the trips of another vehicle, which Cittati keeps as missed under the planned vehicle. A
// timetable slot (line + posicao, one per shift: 02A, 02C…) is a candidate when its planned vehicle
// boarded nobody on that line in its missed trips (boarding on another line, it was elsewhere). Greedy over every vehicle × slot pair: the pair with most
// boardings inside the slot's missed trips wins, if they are enough and hold most of the vehicle's
// leftovers on that line during the slot's hours. A slot goes to one vehicle; a vehicle can take
// several slots, never two at the same time nor over a trip it really did.
function swappedVehicles(left: CalcValidation[], trips: Ready[], all: CalcValidation[]): Map<string, { trip: Ready; suggestion: Suggestion }> {
  const out = new Map<string, { trip: Ready; suggestion: Suggestion }>()

  const times = new Map<string, number[]>()
  for (const v of all) if (v.vehicle) push(times, `${v.vehicle}|${v.line}`, v.t)
  for (const list of times.values()) list.sort((a, b) => a - b)
  const boardedIn = (vehicle: string, line: string, from: number, to: number) => {
    const list = times.get(`${vehicle}|${line}`)
    if (!list) return false
    let lo = 0, hi = list.length
    while (lo < hi) { const mid = (lo + hi) >> 1; if (list[mid] < from) lo = mid + 1; else hi = mid }
    return lo < list.length && list[lo] <= to
  }

  const slots = new Map<string, Ready[]>()
  for (const t of trips) {
    if (t.done || !t.slot) continue
    if (t.vehicle && boardedIn(t.vehicle, t.line, t.win.from - SUGGEST_SHORT, t.win.to + SUGGEST_SHORT)) continue
    push(slots, `${t.dayOffset}|${t.line}|${t.slot}`, t)
  }
  if (slots.size === 0) return out
  const slotsByLine = new Map<string, Array<[string, Ready[]]>>()
  for (const entry of slots) push(slotsByLine, entry[1][0].line, entry)

  // what each vehicle is busy with: its done trips, then the slot trips it takes
  const busy = new Map<string, Window[]>()
  for (const t of trips) if (t.done && t.vehicle) push(busy, t.vehicle, t.win)

  const rest = new Map<string, CalcValidation[]>()
  for (const v of left) if (v.vehicle) push(rest, v.vehicle, v)
  const taken  = new Set<string>()
  const inside = (t: number, w: Window) => t >= w.from - SUGGEST_SHORT && t <= w.to + SUGGEST_SHORT

  for (;;) {
    let best: { vehicle: string; key: string; hits: Array<[CalcValidation, Ready]> } | null = null
    for (const [vehicle, list] of rest) {
      const lines = new Set(list.map(v => v.line))
      const own   = busy.get(vehicle) ?? []
      for (const line of lines) {
        const onLine = list.filter(v => v.line === line)
        for (const [key, slotTrips] of slotsByLine.get(line) ?? []) {
          if (taken.has(key)) continue
          const free = slotTrips.filter(t => t.vehicle !== vehicle && !own.some(w => w.from < t.win.to && t.win.from < w.to))
          if (free.length === 0) continue
          const hits: Array<[CalcValidation, Ready]> = []
          for (const v of onLine) {
            const trip = free.find(t => inside(v.t, t.win))
            if (trip) hits.push([v, trip])
          }
          if (hits.length < SWAP_MIN_BOARDINGS || (best && hits.length <= best.hits.length)) continue
          const from = Math.min(...free.map(t => t.win.from)) - SUGGEST_SHORT
          const to   = Math.max(...free.map(t => t.win.to)) + SUGGEST_SHORT
          const span = onLine.filter(v => v.t >= from && v.t <= to).length
          if (hits.length / span < SWAP_MIN_SHARE) continue
          best = { vehicle, key, hits }
        }
      }
    }
    if (!best) break

    taken.add(best.key)
    const used = new Set<string>()
    for (const [v, trip] of best.hits) {
      const confidence = Math.min(100, WEIGHTS.vehicle + WEIGHTS.line + (v.direction === trip.direction ? WEIGHTS.direction : 0) + WEIGHTS.short)
      out.set(v.id, { trip, suggestion: { tripId: trip.id, confidence, premarked: true, swapFor: trip.vehicle } })
      used.add(v.id)
    }
    for (const t of new Set(best.hits.map(([, trip]) => trip))) push(busy, best.vehicle, t.win)
    const remaining = (rest.get(best.vehicle) ?? []).filter(v => !used.has(v.id))
    if (remaining.length > 0) rest.set(best.vehicle, remaining)
    else rest.delete(best.vehicle)
  }
  return out
}

// a trip cut short: per day, line, direction and route, the most frequent end point is the
// route's; a trip ending at another one used by a small share of the route's trips was cut
function markCutTrips(trips: Ready[]): void {
  const groups = new Map<string, Ready[]>()
  for (const t of trips) if (t.done && t.endPoint) push(groups, `${t.dayOffset}|${t.line}|${t.direction}|${t.route.toLowerCase()}`, t)
  for (const group of groups.values()) {
    const freq = new Map<string, number>()
    for (const t of group) freq.set(t.endPoint, (freq.get(t.endPoint) ?? 0) + 1)
    const main = [...freq].sort((a, b) => b[1] - a[1])[0][0]
    for (const t of group) if (t.endPoint !== main && (freq.get(t.endPoint) ?? 0) / group.length <= CUT_TRIP_MAX_SHARE) t.cut = true
  }
}

function lineStats(trips: Ready[]): DemandReviewResult['lines'] {
  const stats = new Map<string, { line: string; trips: number; omitted: number; cut: number }>()
  for (const t of trips) {
    const s = stats.get(t.line) ?? { line: t.line, trips: 0, omitted: 0, cut: 0 }
    s.trips++
    if (!t.done) s.omitted++
    if (t.cut) s.cut++
    stats.set(t.line, s)
  }
  return [...stats.values()].sort((a, b) => a.line.localeCompare(b.line))
}

// consecutive leftovers of a vehicle, no more than BLOCK_GAP apart and pointing at the same trip
function blocksOf(items: Array<{ v: CalcValidation; s: Suggestion | null }>): Block[] {
  const byVehicle = new Map<string, Array<{ v: CalcValidation; s: Suggestion | null }>>()
  for (const it of items) push(byVehicle, it.v.vehicle, it)

  const blocks: Block[] = []
  for (const [vehicle, list] of byVehicle) {
    list.sort((a, b) => a.v.t - b.v.t)
    let cur: typeof list = []
    const flush = () => {
      if (cur.length === 0) return
      const lines = new Map<string, number>(), dirs = new Map<Direction, number>()
      for (const { v } of cur) {
        lines.set(v.line, (lines.get(v.line) ?? 0) + 1)
        if (v.direction) dirs.set(v.direction, (dirs.get(v.direction) ?? 0) + 1)
      }
      const s = cur[0].s
      blocks.push({
        id:          cur[0].v.id,
        vehicle,
        from:        cur[0].v.t,
        to:          cur[cur.length - 1].v.t,
        validations: cur.map(({ v }) => [v.id, v.t]),
        line:        mostFrequent(lines) ?? '',
        direction:   mostFrequent(dirs),
        // the weakest confidence of the block speaks for it
        suggestion:  s ? { tripId: s.tripId, confidence: Math.min(...cur.map(c => c.s!.confidence)), premarked: cur.every(c => c.s!.premarked), ...(s.swapFor !== undefined ? { swapFor: s.swapFor } : {}) } : null,
      })
      cur = []
    }
    for (const it of list) {
      const last = cur[cur.length - 1]
      if (last && (it.v.t - last.v.t > BLOCK_GAP || (it.s?.tripId ?? null) !== (last.s?.tripId ?? null))) flush()
      cur.push(it)
    }
    flush()
  }
  return blocks.sort((a, b) => a.vehicle.localeCompare(b.vehicle) || a.from - b.from)
}

function mostFrequent<K>(m: Map<K, number>): K | null {
  let best: K | null = null, n = 0
  for (const [k, c] of m) if (c > n) { best = k; n = c }
  return best
}

function push<K, V>(m: Map<K, V[]>, k: K, v: V): void {
  const list = m.get(k)
  if (list) list.push(v)
  else m.set(k, [v])
}

// ── manual decisions over the blocks ────────────────────────────────────────

export interface CalcDecision {
  validationIds: string[]
  action:        'TRIP' | 'LINE' | 'DISCARD'
  cittatiTripId: string | null
  tripVehicle:   string | null
  tripPlannedAt: number | null
  lineCode:      string | null
  direction:     Direction | null
}

export interface DecidedCounts {
  counts:   CountRow[]        // automatic + decided
  decided:  number            // boardings a decision placed
  discarded: number
  pending:  number            // left over, no decision (or a decision whose trip is gone)
  stale:    number[]          // index of decisions whose trip wasn't found again
}

// a TRIP decision finds its trip by id, then by vehicle + line + direction + planned start
export function findTrip(trips: ReviewTrip[], d: CalcDecision): ReviewTrip | null {
  return trips.find(t => t.id === d.cittatiTripId)
    ?? trips.find(t => t.vehicle === d.tripVehicle && t.line === d.lineCode && t.direction === d.direction && t.plannedStart === d.tripPlannedAt)
    ?? null
}

// the day's counts once the decisions are applied: the later decision over a boarding wins
export function applyDecisions(result: DemandReviewResult, decisions: CalcDecision[]): DecidedCounts {
  const rows = new Map<string, CountRow>()
  const add = (line: string, direction: Direction, hour: number, n: number, noGps: boolean) => {
    const key = `${line}|${direction}|${hour}|${noGps ? 1 : 0}`
    const row = rows.get(key)
    if (row) row.n += n
    else rows.set(key, { line, direction, hour, n, noGps })
  }
  for (const c of result.counts) add(c.line, c.direction, c.hour, c.n, c.noGps)

  const target = new Map<string, { line: string; direction: Direction } | 'DISCARD' | null>()
  const stale: number[] = []
  decisions.forEach((d, i) => {
    let to: { line: string; direction: Direction } | 'DISCARD' | null = null
    if (d.action === 'DISCARD') to = 'DISCARD'
    else if (d.action === 'LINE' && d.lineCode && d.direction) to = { line: d.lineCode, direction: d.direction }
    else if (d.action === 'TRIP') {
      const trip = findTrip(result.trips, d)
      if (trip) to = { line: trip.line, direction: trip.direction }
      else stale.push(i)
    }
    for (const id of d.validationIds) target.set(id, to)
  })

  let decided = 0, discarded = 0, pending = 0
  for (const b of result.blocks) {
    for (const [id, t] of b.validations) {
      const to = target.get(id) ?? null
      if (to === 'DISCARD') discarded++
      else if (to) { decided++; add(to.line, to.direction, hourOf(t), 1, false) }
      else pending++
    }
  }
  return { counts: [...rows.values()], decided, discarded, pending, stale }
}
