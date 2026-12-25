// Goal planning analysis (docs/architecture/transit/goal-planning.md) — pure, shared by the API
// (builds the context from the plan and suggests) and the goal screen (re-evaluates the levers
// the user edits). Goals: fleet or productive km, to reduce or to increase.
//
// A line's fleet in a band is measured by frequency, never by blocks: cycle ÷ headway, i.e.
// round(cycle × departures / band minutes) with the band's outbound departures — each one starts a
// round trip that holds a vehicle for a cycle, as the line generator builds them (the inbound legs
// follow half a cycle later). The plan's fleet curve is the sum of the lines' vehicles on the road
// per half hour; a fleet goal is a ceiling over it (reduce) or a cap on how far it may rise
// (increase). A band's productive km comes from the same frequency: round trips × the line's round
// trip km (ida + volta).

// daily outbound and inbound departures this far apart (relative) flag the line ASYMMETRIC — the
// generation rebuilds paired round trips, which loses a one-way peak pattern
const ASYMMETRY_TOLERANCE = 0.15
// this many hours in a row with departures every hour in one direction and none in the other
// flag the line ONE_WAY (e.g. outbound only in the morning, inbound only in the afternoon, the car
// going back empty) — the generation's paired round trips can't rebuild it, so it's left out of
// the suggestion and the generation. A low-frequency line alternating directions hour to hour
// never gets there
const ONE_WAY_HOURS = 3

import type { Direction, GenWindow, LineGenMetrics } from '../line-generator/line-generator'
import { seedLineWindowsByCycle, totalCycleMinutes } from '../line-generator/line-generator'
import type { RangeCriterion } from '../settings-planning.schema'
import type { VehiclePlanGoal, GoalKmWindow, GoalKind } from '../vehicle-plan-goal.schema'
import { isReduceGoal } from '../vehicle-plan-goal.schema'
import type { GoalTrunk } from './goal-trunk'
import { trunkShares } from './goal-trunk'

export const GOAL_SLOT_MINUTES = 30
export const GOAL_SLOTS        = 48
// empresa key of blocks without one (JSON record keys can't be null)
export const GOAL_NO_BRANCH    = ''

// weight of the frequency the band lost from the plan's (cutCost), next to the demandMatch / maxGap
// modifiers — at 35 a frequent line isn't cut past ~1.4× its headway while other lines still have
// cheaper cuts (calibrated on a real plan; 20 still took one from 15' to 25')
const FREQUENCY_WEIGHT = 35
// how much faster the cost grows past a criterion's idealMax than inside it
const OVER_IDEAL_FACTOR = 4
// cycle rows within 3' merge (the generator's former "Baixa" tolerance, which this was calibrated on)
const BAND_CYCLE_TOLERANCE = 3

// the two peaks, decimal hours — mirrors PEAK_HOURS of the plan scoring (plan-scoring.calc.ts);
// a km goal "fora do pico" works on every band outside them
export const GOAL_PEAK_HOURS: [number, number][] = [[5.5, 8], [15.5, 18]]

// ── inputs (built by the API from the plan) ──────────────────────────────────

export interface GoalTripInput {
  lineId:           string
  direction:        Direction
  departureMinutes: number
  arrivalMinutes:   number
}

export interface GoalBlockInput {
  id:       string
  branchId: string | null
  trips:    GoalTripInput[]
}

export interface GoalRequirementInput {
  label:           string
  direction:       Direction
  earliestMinutes: number
  latestMinutes:   number
}

export interface GoalLineInput {
  lineId:       string
  code:         string
  metrics:      LineGenMetrics | null
  // the plan's day type, or the base day type of a special plan without data of its own
  dayTypeCode:  string
  // passengers per vehicle (lineVehicleCapacity)
  capacity:     number
  requirements: GoalRequirementInput[]
  lockedTrips:  number
  bundledTrips: number
  isDrifted:    boolean
  // km of one trip per direction (TransitLine.metrics.extensionKm, else the matrix distance of the
  // primary route) — missing: the line's km can't be measured
  kmByDirection: Partial<Record<Direction, number>>
}

export interface GoalCriteria {
  demandMatch: RangeCriterion
  maxGap:      RangeCriterion
}

// ── context ──────────────────────────────────────────────────────────────────

export interface GoalBand {
  from:         number // decimal hours, [from, to)
  to:           number
  // full round trip (both legs + both stops); 0 when the line has no registered cycle here
  cycleMinutes: number
  // outbound departures of the band, measured by the rate (bandDepartures — fractional); a line
  // without outbound trips: its busiest direction
  departures:   number
  // the part of the band the line runs in, minutes of the day — the band clipped to the line's
  // service (bandDepartures' span), so a band reaching past the last departure isn't read as a
  // lower frequency; rates are per minute of it (bandMinutes)
  serviceFrom:  number
  serviceTo:    number
  // cycle ÷ headway = cycle × departures / band minutes, rounded to the nearest (at least 1) — the
  // band's frequency in cars (what a cut takes from); rounding up would count a car the band doesn't
  // run, and its first cut would only make the real headway whole. 0 when the band can't be measured
  fleet:        number
  // most vehicles of the line on the road at once within the band (lineCurve, rounded up) — below
  // `fleet` when the band is shorter than the cycle
  peak:         number
  // most vehicles in service on the line at once within the band (cross-check)
  inService:    number
  // largest demand of an hour of the band, either direction — null: no demand data
  peakDemand:   number | null
  // the band's trips per empresa (GOAL_NO_BRANCH for blocks without one)
  branchTrips:  Record<string, number>
}

export type GoalLineAlert = 'NO_DEMAND' | 'NO_CYCLE' | 'NO_KM' | 'IRREGULAR' | 'ASYMMETRIC' | 'ONE_WAY' | 'LOCKED' | 'BUNDLED' | 'DRIFTED'

export interface GoalLine {
  lineId:       string
  code:         string
  capacity:     number
  renewal:      number
  hasDemand:    boolean
  bands:        GoalBand[]
  // vehicles in service per half-hour slot and empresa — the curve where the cycle can't measure
  inServiceBySlot: Record<string, number[]>
  // ida + volta km — what one round trip (one outbound departure) runs; 0 when unknown
  roundKm:      number
  // the plan's productive km of the line per empresa (its trips × their direction's km)
  kmByBranch:   Record<string, number>
  requirements: GoalRequirementInput[]
  alerts:       GoalLineAlert[]
}

export interface GoalContext {
  lines:    GoalLine[]
  criteria: GoalCriteria
  // trunks among the lines (stops registered on the routes): on the shared stretch a cut's headway
  // counts with the partner's buses (cutCost)
  trunks?:  GoalTrunk[]
}

// a cut band's headway (cycle ÷ fleet) is made whole by moving the cycle: up to this much up,
// else down when that fits in CYCLE_ROUND_DOWN_MAX, else up anyway
export const CYCLE_ROUND_UP_MAX   = 5
export const CYCLE_ROUND_DOWN_MAX = 3

/** The cycle that makes cycle ÷ fleet a whole number of minutes, by the rule above. */
export function integerHeadwayCycle(cycle: number, fleet: number): number {
  if (fleet <= 0 || cycle <= 0) return cycle
  const headway = cycle / fleet
  if (Math.abs(headway - Math.round(headway)) < 1e-6) return Math.round(cycle)
  const up = Math.ceil(headway) * fleet - cycle
  if (up <= CYCLE_ROUND_UP_MAX + 1e-6) return Math.round(cycle + up)
  const down = cycle - Math.floor(headway) * fleet
  if (Math.floor(headway) > 0 && down <= CYCLE_ROUND_DOWN_MAX + 1e-6) return Math.round(cycle - down)
  return Math.round(cycle + up)
}

const slotOfMinute = (m: number) => Math.floor((((m % 1440) + 1440) % 1440) / GOAL_SLOT_MINUTES)
const bandSlots    = (b: GoalBand) => {
  const out: number[] = []
  for (let s = Math.round(b.from * 2); s < Math.round(b.to * 2) && s < GOAL_SLOTS; s++) out.push(s)
  return out
}

/** Slots [from, to) a span touches, the operational day folded onto 24 h. */
function spanSlots(from: number, to: number): number[] {
  const out = new Set<number>()
  const end = Math.max(to, from + 1)
  for (let m = Math.floor(from / GOAL_SLOT_MINUTES) * GOAL_SLOT_MINUTES; m < end; m += GOAL_SLOT_MINUTES) out.add(slotOfMinute(m))
  return [...out]
}

/** The hours a goal's bands are cut at: always the peaks' limits (so the plan's peak measures the
 *  same whatever the goal), plus a km goal's range and the goal's own splits — the analysis and the
 *  generation build the bands with the same splits, so a band index means the same in both. */
export function goalBandSplits(goal: Pick<VehiclePlanGoal, 'kind' | 'kmWindow'> & { splits?: number[] }): number[] {
  const w = goal.kmWindow
  const range = (goal.kind === 'KM_REDUCE' || goal.kind === 'KM_INCREASE') && w.mode === 'RANGE' && w.from != null && w.to != null
    ? [w.from, w.to]
    : []
  return [...GOAL_PEAK_HOURS.flat(), ...range, ...(goal.splits ?? [])]
}

/** The band lies in the km window (after goalBandSplits, a band is never partly in it). */
export function bandInKmWindow(band: Pick<GoalBand, 'from' | 'to'>, window: GoalKmWindow): boolean {
  const mid = (band.from + band.to) / 2
  if (window.mode === 'OFF_PEAK') return !GOAL_PEAK_HOURS.some(([a, b]) => mid >= a && mid < b)
  if (window.mode === 'RANGE') return window.from != null && window.to != null && mid >= window.from && mid < window.to
  return true
}

/** Departures of a band, measured by the rate: each departure counts 1 spread evenly from half the
 *  gap before it to half the gap after it (the first and last mirror their one gap), and a band gets
 *  the share of each that falls in it. Counting the departures inside the band instead breaks on a
 *  low-frequency line: a 100-min headway puts 1 or 2 departures in a 3 h band depending on where the
 *  band edges fall, and a half hour holds 1 or none — read back as headways of 180 or 30 min.
 *  `departures` are minutes of the folded day, sorted; the total over the day is their count. */
/** Minutes of the band the line runs in. */
export const bandMinutes = (band: Pick<GoalBand, 'serviceFrom' | 'serviceTo'>) => Math.max(0, band.serviceTo - band.serviceFrom)

/** The span bandDepartures spreads the departures over: half the first gap before the first one,
 *  half the last gap after the last one. */
export function serviceSpan(departures: number[]): [number, number] {
  if (departures.length === 0) return [0, 0]
  const n = departures.length
  const first = n > 1 ? departures[1] - departures[0] : 0
  const last  = n > 1 ? departures[n - 1] - departures[n - 2] : 0
  return [departures[0] - first / 2, departures[n - 1] + last / 2]
}

export function bandDepartures(departures: number[], lo: number, hi: number): number {
  let total = 0
  departures.forEach((d, i) => {
    const before = i > 0 ? d - departures[i - 1] : departures.length > 1 ? departures[1] - d : 0
    const after  = i < departures.length - 1 ? departures[i + 1] - d : before
    const from = d - before / 2, to = d + after / 2
    if (to <= from) { if (d >= lo && d < hi) total += 1; return }
    total += Math.max(0, Math.min(hi, to) - Math.max(lo, from)) / (to - from)
  })
  return total
}

export function buildGoalContext(blocks: GoalBlockInput[], lines: GoalLineInput[], criteria: GoalCriteria, splits: number[] = []): GoalContext {
  // vehicles in service per line × empresa × slot: a trip, plus the layover up to the block's next
  // trip when that one is of the same line (a vehicle standing between two lines counts for neither)
  const inService = new Map<string, Map<string, number[]>>()
  const tripsByLine = new Map<string, { trip: GoalTripInput; branch: string }[]>()

  for (const block of blocks) {
    const branch = block.branchId ?? GOAL_NO_BRANCH
    const trips  = [...block.trips].sort((a, b) => a.departureMinutes - b.departureMinutes)
    const seen   = new Set<string>()
    trips.forEach((t, i) => {
      const list = tripsByLine.get(t.lineId) ?? []
      list.push({ trip: t, branch })
      tripsByLine.set(t.lineId, list)

      const next = trips[i + 1]
      const end  = next && next.lineId === t.lineId ? next.departureMinutes : t.arrivalMinutes
      for (const slot of spanSlots(t.departureMinutes, end)) {
        const key = `${t.lineId}:${slot}`
        if (seen.has(key)) continue
        seen.add(key)
        const byBranch = inService.get(t.lineId) ?? new Map<string, number[]>()
        const counts   = byBranch.get(branch) ?? new Array(GOAL_SLOTS).fill(0)
        counts[slot]++
        byBranch.set(branch, counts)
        inService.set(t.lineId, byBranch)
      }
    })
  }

  return {
    criteria,
    lines: lines.map(input => {
      const trips      = tripsByLine.get(input.lineId) ?? []
      const byBranch   = inService.get(input.lineId) ?? new Map<string, number[]>()
      const demand     = input.metrics?.demand?.[input.dayTypeCode]
      const hasDemand  = !!demand && Object.values(demand).some(h => h && Object.keys(h).length > 0)
      const renewal    = input.metrics?.renewalIndex?.overall ?? 0
      const totalInService = (slot: number) => [...byBranch.values()].reduce((s, c) => s + c[slot], 0)
      const outboundTrips  = trips.filter(t => t.trip.direction === 'OUTBOUND').length
      const inboundTrips   = trips.filter(t => t.trip.direction === 'INBOUND').length
      const hasOutbound    = outboundTrips > 0
      const perHour = new Map<number, [number, number]>()
      for (const { trip } of trips) {
        if (trip.direction !== 'OUTBOUND' && trip.direction !== 'INBOUND') continue
        const h = Math.floor((((trip.departureMinutes % 1440) + 1440) % 1440) / 60)
        const c = perHour.get(h) ?? [0, 0]
        c[trip.direction === 'OUTBOUND' ? 0 : 1]++
        perHour.set(h, c)
      }
      let oneWay = false
      for (const dir of [0, 1]) {
        let run = 0
        for (let h = 0; h < 24 && !oneWay; h++) {
          const c = perHour.get(h) ?? [0, 0]
          run = c[dir] > 0 && c[1 - dir] === 0 ? run + 1 : 0
          if (run >= ONE_WAY_HOURS) oneWay = hasOutbound
        }
      }

      const folded = (t: GoalTripInput) => ((t.departureMinutes % 1440) + 1440) % 1440
      const busiestDir: Direction | null = hasOutbound ? 'OUTBOUND'
        : ([...new Set(trips.map(t => t.trip.direction))].sort((a, b) =>
          trips.filter(t => t.trip.direction === b).length - trips.filter(t => t.trip.direction === a).length)[0] ?? null)
      const rateDeps = trips.filter(t => t.trip.direction === busiestDir).map(t => folded(t.trip)).sort((a, b) => a - b)
      const [svcFrom, svcTo] = serviceSpan(rateDeps)

      const bands: GoalBand[] = goalSeedWindows(input.metrics, input.dayTypeCode, input.capacity, splits)
        .map(w => {
          const lo = w.from * 60, hi = w.to * 60
          const inBand = trips.filter(({ trip }) => {
            const dep = ((trip.departureMinutes % 1440) + 1440) % 1440
            return dep >= lo && dep < hi
          })
          const branchTrips: Record<string, number> = {}
          for (const { branch } of inBand) branchTrips[branch] = (branchTrips[branch] ?? 0) + 1
          const departures   = bandDepartures(rateDeps, lo, hi)
          const serviceFrom  = Math.min(hi, Math.max(lo, svcFrom))
          const serviceTo    = Math.max(serviceFrom, Math.min(hi, svcTo))
          const cycleMinutes = w.outboundKnown && w.inboundKnown ? totalCycleMinutes(w) : 0
          const fleet = cycleMinutes > 0 && departures > 1e-6 && serviceTo > serviceFrom
            ? Math.max(1, Math.round(cycleMinutes * departures / (serviceTo - serviceFrom)))
            : 0

          let peakDemand: number | null = null
          if (hasDemand) {
            peakDemand = 0
            for (let h = Math.floor(w.from); h < Math.ceil(w.to); h++) {
              for (const dir of Object.values(demand!)) peakDemand = Math.max(peakDemand, dir?.[String(h)] ?? 0)
            }
          }

          const band: GoalBand = { from: w.from, to: w.to, cycleMinutes, departures, serviceFrom, serviceTo, fleet, peak: 0, inService: 0, peakDemand, branchTrips }
          band.inService = Math.max(0, ...bandSlots(band).map(totalInService))
          return band
        })

      const km = input.kmByDirection
      const roundKm = hasOutbound
        ? (km.OUTBOUND ?? 0) + (km.INBOUND ?? 0)
        : Math.max(km.CIRCULAR ?? 0, km.OUTBOUND ?? 0, km.INBOUND ?? 0)
      const kmByBranch: Record<string, number> = {}
      for (const { trip, branch } of trips) kmByBranch[branch] = (kmByBranch[branch] ?? 0) + (km[trip.direction] ?? 0)

      const line: GoalLine = {
        lineId: input.lineId, code: input.code, capacity: input.capacity, renewal, hasDemand, bands,
        inServiceBySlot: Object.fromEntries(byBranch), roundKm, kmByBranch, requirements: input.requirements, alerts: [],
      }
      const curve = lineCurve(line, new Map(), null)
      for (const band of bands) {
        if (measurable(band)) band.peak = Math.max(0, ...bandSlots(band).map(s => Math.ceil(curve[s] - 1e-6)))
      }

      if (!hasDemand) line.alerts.push('NO_DEMAND')
      if (bands.some(b => Object.keys(b.branchTrips).length > 0 && b.cycleMinutes === 0) || (bands.length === 0 && trips.length > 0)) line.alerts.push('NO_CYCLE')
      if (roundKm === 0 && trips.length > 0) line.alerts.push('NO_KM')
      if (bands.some(b => measurable(b) && Math.abs(b.inService - b.peak) > 1)) line.alerts.push('IRREGULAR')
      if (hasOutbound && Math.abs(outboundTrips - inboundTrips) > ASYMMETRY_TOLERANCE * Math.max(outboundTrips, inboundTrips)) line.alerts.push('ASYMMETRIC')
      if (oneWay)                 line.alerts.push('ONE_WAY')
      if (input.lockedTrips > 0)  line.alerts.push('LOCKED')
      if (input.bundledTrips > 0) line.alerts.push('BUNDLED')
      if (input.isDrifted)        line.alerts.push('DRIFTED')
      return line
    }),
  }
}

// ── fleet per empresa ────────────────────────────────────────────────────────

/** Splits a band's fleet among its empresas in proportion to their trips (largest remainder). */
export function splitBandFleet(band: GoalBand, fleet: number): Record<string, number> {
  const keys  = Object.keys(band.branchTrips).sort()
  const total = keys.reduce((s, k) => s + band.branchTrips[k], 0)
  const out: Record<string, number> = {}
  if (total === 0 || fleet <= 0) { for (const k of keys) out[k] = 0; return out }
  const exact = keys.map(k => ({ k, v: fleet * band.branchTrips[k] / total }))
  let given = 0
  for (const e of exact) { out[e.k] = Math.floor(e.v); given += out[e.k] }
  exact.sort((a, b) => (b.v - Math.floor(b.v)) - (a.v - Math.floor(a.v)) || a.k.localeCompare(b.k))
  for (let i = 0; given < fleet; i++, given++) out[exact[i % exact.length].k]++
  return out
}

// the empresas a goal counts — null: all
const branchFilterOf = (goal: Pick<VehiclePlanGoal, 'branchIds'>): Set<string> | null =>
  goal.branchIds.length > 0 ? new Set(goal.branchIds) : null

const sumFiltered = (byBranch: Record<string, number>, filter: Set<string> | null) =>
  Object.entries(byBranch).reduce((s, [k, v]) => (!filter || filter.has(k) ? s + v : s), 0)

// ── levers and the curve ─────────────────────────────────────────────────────

// a change of a line's band: cut > 0 takes `cut` cars out, cut < 0 adds −cut cars
export interface GoalLever {
  lineId:    string
  bandIndex: number
  cut:       number
}

const leverKey = (lineId: string, bandIndex: number) => `${lineId}#${bandIndex}`

type CutMap = Map<string, number>
const cutMapOf = (levers: GoalLever[]): CutMap => new Map(levers.filter(l => l.cut !== 0).map(l => [leverKey(l.lineId, l.bandIndex), l.cut]))

const slotTime = (slot: number) => slot * GOAL_SLOT_MINUTES + GOAL_SLOT_MINUTES / 2

/** Minutes of [a, b] inside the band — a window reaching back past 00:00 wraps to the day's end. */
function overlapMinutes(band: GoalBand, a: number, b: number): number {
  const lo = band.serviceFrom, hi = band.serviceTo
  let m = 0
  for (const shift of [0, -1440]) m += Math.max(0, Math.min(b, hi + shift) - Math.max(a, lo + shift))
  return m
}

const measurable = (band: GoalBand) => band.fleet > 0 && band.cycleMinutes > 0

/** Vehicles the band puts on the road per minute of it, counted for the goal's empresas — the same
 *  frequency the generation produces: a band without a change keeps the plan's own departures (its
 *  real, possibly fractional, cycle × departures / minutes), a changed band runs `fleet − cut` whole
 *  vehicles per cycle. The empresas' part follows splitBandFleet, as the generation splits them. */
function bandRate(band: GoalBand, cut: number, filter: Set<string> | null): number {
  if (cut === 0) {
    const real    = band.departures / bandMinutes(band)
    const counted = filter ? sumFiltered(splitBandFleet(band, band.fleet), filter) / band.fleet : 1
    return real * counted
  }
  const after = band.fleet - cut
  if (after <= 0) return 0
  const counted = filter ? sumFiltered(splitBandFleet(band, after), filter) : after
  return counted / integerHeadwayCycle(band.cycleMinutes, after)
}

/** The line's generation bands, cut at `splits` (goalBandSplits) — buildGoalContext's GoalBand
 *  list is this, index for index, and the goal generation rebuilds it the same way to apply the
 *  changes. */
export function goalSeedWindows(metrics: LineGenMetrics | null, dayTypeCode: string, capacity: number, splits: number[] = []): GenWindow[] {
  return seedLineWindowsByCycle(metrics, dayTypeCode, BAND_CYCLE_TOLERANCE, capacity)
    .filter(w => w.to > w.from)
    .flatMap(w => {
      const cuts = [...new Set(splits)].filter(h => h > w.from && h < w.to).sort((a, b) => a - b)
      if (cuts.length === 0) return [w]
      const edges = [w.from, ...cuts, w.to]
      return edges.slice(1).map((to, i) => ({ ...w, id: `${w.id}:${i}`, from: edges[i], to }))
    })
}

/** The line's productive km with the given changes, counted for the goal's empresas: per band,
 *  round trips (bandRate × minutes) × the round trip km. Bands the cycle can't measure keep theirs,
 *  so only the difference against no change is meaningful. */
function lineKm(line: GoalLine, cuts: CutMap, filter: Set<string> | null): number {
  if (line.roundKm === 0) return 0
  let km = 0
  line.bands.forEach((band, i) => {
    if (!measurable(band)) return
    km += bandRate(band, cuts.get(leverKey(line.lineId, i)) ?? 0, filter) * bandMinutes(band) * line.roundKm
  })
  return km
}

/** The line's vehicles on the road at each half hour (its midpoint), fractional: the round trips
 *  started within the last cycle — in a band longer than the cycle, exactly cycle ÷ headway; at a
 *  peak shorter than the cycle, the vehicles still out from the lower frequency before it count
 *  instead of a full cycle of peak headway. Where the line has no registered cycle, the vehicles
 *  in service on its blocks. */
function lineCurve(line: GoalLine, cuts: CutMap, filter: Set<string> | null): number[] {
  const curve = new Array(GOAL_SLOTS).fill(0)
  for (let s = 0; s < GOAL_SLOTS; s++) {
    const t  = slotTime(s)
    const at = line.bands.find(b => t >= b.from * 60 && t < b.to * 60)
    if (!at || at.cycleMinutes === 0) {
      for (const [branch, counts] of Object.entries(line.inServiceBySlot)) {
        if (!filter || filter.has(branch)) curve[s] += counts[s]
      }
      continue
    }
    line.bands.forEach((band, i) => {
      if (!measurable(band)) return
      const minutes = overlapMinutes(band, t - at.cycleMinutes, t)
      if (minutes > 0) curve[s] += bandRate(band, cuts.get(leverKey(line.lineId, i)) ?? 0, filter) * minutes
    })
  }
  return curve
}

function planCurve(context: GoalContext, cuts: CutMap, filter: Set<string> | null): number[] {
  const curve = new Array(GOAL_SLOTS).fill(0)
  for (const line of context.lines) lineCurve(line, cuts, filter).forEach((v, s) => { curve[s] += v })
  return curve
}

// the plan's curve in whole vehicles — only for display: the goal is measured on the fractional curve
const roundCurve = (curve: number[]) => curve.map(v => Math.round(v))
// how far (vehicles) the fractional peak may pass the goal's ceiling and still meet it. Rounding the
// peak before and after instead let a goal of 4 be met with 3.1 cars off (44.58 → 45, 41.43 → 41)
// or ask for almost 5
export const FLEET_TOLERANCE = 0.1
const excessOf   = (value: number, ceiling: number) => Math.max(0, value - (ceiling + FLEET_TOLERANCE))

/** The plan's peak (fractional) meets the goal's ceiling: a reduce or km goal at most the ceiling; an
 *  increase never past it and within half a car of it (cars come whole, so it can't land exactly). */
export function goalPeakReached(kind: GoalKind, peak: number, ceiling: number): boolean {
  if (peak > ceiling + FLEET_TOLERANCE) return false
  return kind !== 'FLEET_INCREASE' || peak >= ceiling - 0.5
}

// ── cost of a cut ────────────────────────────────────────────────────────────

// 1 = lines with demand inside the occupancy ceiling, 2 = lines without demand data,
// 3 = cuts past the occupancy ceiling — the suggestion exhausts each tier before the next
export type GoalLeverTier = 1 | 2 | 3

export interface GoalCutCost {
  blocked:    boolean
  tier:       GoalLeverTier
  cost:       number
  headway:    number
  occupancy:  number | null
  components: { occupancy: number | null; headway: number; frequency: number }
  // the headway the line's passengers see with the trunk partners' buses — on the shared part of
  // the trip the combined one, elsewhere the line's own; null: no trunk
  trunkHeadway: number | null
}

/** A trunk partner of a band: the share of the line's trip in the trunk and the partner's
 *  departures per minute over the band (with its own changes). */
export interface TrunkPartner {
  share: number
  rate:  number
}

/** Grows slowly up to idealMax (the more slack, the cheaper), then OVER_IDEAL_FACTOR times
 *  faster up to the ceiling and beyond. */
function criterionCost(value: number, c: RangeCriterion): number {
  const ideal = Math.max(c.idealMax, 1)
  return Math.min(value, ideal) / ideal + OVER_IDEAL_FACTOR * Math.max(0, value - c.idealMax) / Math.max(c.ceiling - c.idealMax, 1)
}

/** Occupancy (%) of the band's busiest hour with `fleet` vehicles — null without demand data. */
export function bandOccupancy(line: GoalLine, band: GoalBand, fleet: number): number | null {
  if (band.peakDemand == null || band.cycleMinutes === 0 || fleet <= 0) return null
  const supplyPerHour = 60 / bandHeadway(band, fleet) * line.capacity * (1 + line.renewal / 100)
  return supplyPerHour > 0 ? band.peakDemand / supplyPerHour * 100 : null
}

/** The headway `fleet` whole vehicles run in the band: the cycle the generation makes whole for
 *  them (integerHeadwayCycle) ÷ the fleet. */
export const wholeFleetHeadway = (band: GoalBand, fleet: number) =>
  fleet <= 0 ? Infinity : integerHeadwayCycle(band.cycleMinutes, fleet) / fleet

/** The band's headway with `fleet` vehicles — at the plan's own fleet (no change), the real one (its
 *  minutes ÷ departures; band.fleet is rounded); with another fleet (a change), wholeFleetHeadway. */
export const bandHeadway = (band: GoalBand, fleet: number) => {
  if (fleet === band.fleet && band.departures > 0 && bandMinutes(band) > 0) return bandMinutes(band) / band.departures
  return wholeFleetHeadway(band, fleet)
}

/** Cost of leaving the band with `fleetAfter` vehicles (one less than the step before): the state the
 *  band is left in (headway, occupancy) and how much of the plan's frequency it lost — the loss is
 *  counted from the plan's headway, not from the step before, so cutting the same band again costs
 *  more the further it already is from the plan (a frequent line isn't cut to twice its headway
 *  just because the doubled headway is still a good one). Negative for a car added. With trunk
 *  `partners`, the headway criterion weighs the headway the passengers see: on the trunk's share of
 *  the trip the combined one (the line's and the partners' departures), elsewhere the line's own —
 *  so a cut the partner covers costs less, and cutting both lines of a trunk costs more. The
 *  occupancy stays the line's (its demand isn't split by stretch), and the maximum headway is the
 *  line's own. */
export function cutCost(
  line: GoalLine, band: GoalBand, fleetAfter: number, criteria: GoalCriteria, maxHeadway: number,
  partners: TrunkPartner[] = [],
): GoalCutCost {
  const headway   = bandHeadway(band, fleetAfter)
  const before    = bandHeadway(band, band.fleet)
  const occupancy = bandOccupancy(line, band, fleetAfter)
  // the share of the plan's departures the band lost (1 − its frequency now ÷ the plan's)
  let frequency = Number.isFinite(headway) ? 1 - before / headway : 1
  let trunkHeadway: number | null = null
  if (partners.length > 0 && Number.isFinite(headway)) {
    const total = partners.reduce((s, p) => s + p.share, 0)
    const scale = total > 1 ? 1 / total : 1
    trunkHeadway = (1 - Math.min(1, total)) * headway
      + partners.reduce((s, p) => s + p.share * scale / (1 / headway + p.rate), 0)
    // the frequency loss too: on the shared part the partner's buses count with the line's
    frequency = (1 - Math.min(1, total)) * frequency
      + partners.reduce((s, p) => s + p.share * scale * (1 - (1 / headway + p.rate) / (1 / before + p.rate)), 0)
  }
  const headwayC  = criterionCost(trunkHeadway ?? headway, criteria.maxGap)
  const occC      = occupancy == null ? null : criterionCost(occupancy, criteria.demandMatch)

  let weighted = criteria.maxGap.modifier * headwayC + FREQUENCY_WEIGHT * frequency
  let weights  = criteria.maxGap.modifier + FREQUENCY_WEIGHT
  if (occC != null) { weighted += criteria.demandMatch.modifier * occC; weights += criteria.demandMatch.modifier }

  const tier: GoalLeverTier = occupancy == null ? 2 : occupancy > criteria.demandMatch.ceiling ? 3 : 1
  return {
    blocked:    fleetAfter < 1 || headway > maxHeadway,
    tier,
    cost:       weights > 0 ? weighted / weights : 0,
    headway,
    occupancy,
    components: { occupancy: occC, headway: headwayC, frequency },
    trunkHeadway,
  }
}

// trunk shares per line, once per context
const sharesCache = new WeakMap<GoalContext, Map<string, { partnerLineId: string; share: number }[]>>()

/** The band's trunk partners with their departures per minute over it, as `cuts` leave them. */
export function trunkPartners(context: GoalContext, line: GoalLine, band: GoalBand, cuts: CutMap): TrunkPartner[] {
  if (!context.trunks?.length) return []
  let byLine = sharesCache.get(context)
  if (!byLine) {
    byLine = new Map(context.lines.map(l => [l.lineId, trunkShares(context.trunks!, l.lineId)]))
    sharesCache.set(context, byLine)
  }
  const shares = byLine.get(line.lineId) ?? []
  if (shares.length === 0) return []
  const minutes = bandMinutes(band)
  if (minutes <= 0) return []
  const out: TrunkPartner[] = []
  for (const { partnerLineId, share } of shares) {
    const partner = context.lines.find(l => l.lineId === partnerLineId)
    if (!partner) continue
    let departures = 0
    partner.bands.forEach((pb, i) => {
      if (!measurable(pb)) return
      const overlap = Math.max(0, Math.min(band.serviceTo, pb.serviceTo) - Math.max(band.serviceFrom, pb.serviceFrom))
      if (overlap > 0) departures += bandRate(pb, cuts.get(leverKey(partnerLineId, i)) ?? 0, null) * overlap
    })
    out.push({ share, rate: departures / minutes })
  }
  return out
}

const maxHeadwayOf = (goal: VehiclePlanGoal, criteria: GoalCriteria) => goal.maxHeadwayMinutes ?? criteria.maxGap.ceiling

// ── suggestion ───────────────────────────────────────────────────────────────

// FEWEST_LINES deepens a line already taken only while the cut stays "within ideal": occupancy up
// to the demandMatch idealMax and the headway at most this much longer than the band's original
const WITHIN_IDEAL_HEADWAY_GROWTH = 1.5

interface GoalTargets {
  // the plan's peak as it is (fractional — the curve isn't rounded for the goal)
  reference: number
  // FLEET_REDUCE: no half hour above it; FLEET_INCREASE: none above it (reference + amount);
  // KM_*: the peak can't grow (reference)
  ceiling:   number
  // the plan's productive km counted for the goal's empresas, and the km goal (null: fleet goal)
  kmBefore:  number
  kmTarget:  number | null
}

function goalTargets(context: GoalContext, goal: VehiclePlanGoal, filter: Set<string> | null): GoalTargets {
  const reference = Math.max(...planCurve(context, new Map(), filter))
  const kmBefore  = context.lines.reduce((s, l) => s + sumFiltered(l.kmByBranch, filter), 0)
  switch (goal.kind) {
    case 'FLEET_REDUCE':   return { reference, ceiling: reference - goal.amount, kmBefore, kmTarget: null }
    case 'FLEET_INCREASE': return { reference, ceiling: reference + goal.amount, kmBefore, kmTarget: null }
    case 'KM_REDUCE':      return { reference, ceiling: reference, kmBefore, kmTarget: kmBefore * (1 - goal.amount / 100) }
    case 'KM_INCREASE':    return { reference, ceiling: reference, kmBefore, kmTarget: kmBefore * (1 + goal.amount / 100) }
  }
}

interface GreedyOptions {
  targets:    GoalTargets
  filter:     Set<string> | null
  // lines a change may go to — null: any line in the goal's scope
  allowed:    Set<string> | null
  // FEWEST_LINES: a change on a line already taken goes before any other of its tier (a cut only
  // while within ideal)
  preferTaken: boolean
  // consolidation: only within-ideal cuts
  onlyWithinIdeal: boolean
}

/** The band with `fleetAfter` vehicles still has slack: occupancy (when known) up to idealMax and a
 *  headway at most WITHIN_IDEAL_HEADWAY_GROWTH × the band's original. */
function withinIdeal(line: GoalLine, band: GoalBand, fleetAfter: number, criteria: GoalCriteria): boolean {
  const occupancy = bandOccupancy(line, band, fleetAfter)
  if (occupancy != null && occupancy > criteria.demandMatch.idealMax) return false
  return bandHeadway(band, fleetAfter) <= bandHeadway(band, band.fleet) * WITHIN_IDEAL_HEADWAY_GROWTH + 1e-9
}

/** The band with `fleet` vehicles is short of supply — 1: occupancy past the demandMatch idealMax,
 *  2: only its headway past the maxGap idealMax, null: neither. */
function shortage(line: GoalLine, band: GoalBand, fleet: number, criteria: GoalCriteria): 1 | 2 | null {
  const occupancy = bandOccupancy(line, band, fleet)
  if (occupancy != null && occupancy > criteria.demandMatch.idealMax) return 1
  return bandHeadway(band, fleet) > criteria.maxGap.idealMax ? 2 : null
}

const kmOf = (context: GoalContext, cuts: CutMap, filter: Set<string> | null, base: number, zero: Map<string, number>) =>
  base + context.lines.reduce((s, l) => s + (l.roundKm > 0 ? lineKm(l, cuts, filter) - (zero.get(l.lineId) ?? 0) : 0), 0)

function goalMet(kind: GoalKind, curve: number[], km: number, t: GoalTargets): boolean {
  switch (kind) {
    case 'FLEET_REDUCE':   return curve.every(v => excessOf(v, t.ceiling) === 0)
    case 'FLEET_INCREASE': return false   // goes on while some band is short and fits under the ceiling
    case 'KM_REDUCE':      return km <= t.kmTarget! + 1e-6
    case 'KM_INCREASE':    return km >= t.kmTarget! - 1e-6
  }
}

/** The bands a FLEET_REDUCE step takes one car of the line out of: for each run of half hours above
 *  the ceiling (`runs`, slot ranges), the line's measurable bands from a cycle before the run to its
 *  end. A vehicle is on the road for a whole cycle, so a half hour has one car of the line less only
 *  when its frequency drops by one car over the cycle before it — the planner's "one car less on the
 *  line from 5h30 to 15h". Single bands shorter than the cycle took only part of a car off and were
 *  cut deeper to make up for it (7 → 5 → 6 cars as the demand rose); spans placed side by side left
 *  seams half relieved. The excess is measured again after each step, so the next runs are what is
 *  left. Without runs (the other goals), band by band. */
function lineSpans(line: GoalLine, runs: [number, number][] | null): { window: number[]; core: number[] }[] {
  const idx = line.bands.flatMap((b, i) => (measurable(b) ? [i] : []))
  if (!runs) return idx.map(i => ({ window: [i], core: [i] }))
  const spans: { window: number[]; core: number[] }[] = []
  for (const [first, last] of runs) {
    const from = slotTime(first), to = slotTime(last)
    const overlaps = (i: number, lo: number) => line.bands[i].from * 60 <= to && line.bands[i].to * 60 > lo
    const core  = idx.filter(i => overlaps(i, from))
    const cycle = Math.max(0, ...core.map(i => line.bands[i].cycleMinutes))
    const window = idx.filter(i => overlaps(i, from - cycle))
    if (core.length > 0) spans.push({ window, core })
  }
  return spans
}

/** The runs of half hours above the ceiling, as [first, last] slots. */
function excessRuns(excess: number[]): [number, number][] {
  const runs: [number, number][] = []
  excess.forEach((e, s) => {
    if (e <= 0) return
    const last = runs[runs.length - 1]
    if (last && last[1] === s - 1) last[1] = s
    else runs.push([s, s])
  })
  return runs
}

/** A reduction step in the line's own terms: the line that runs with N cars where the excess is
 *  (`core`, its most there) runs with N − 1 — the bands of `window` (the core and the cycle before
 *  it) above N − 1 come down to it, the ones already at or below it stay. A shoulder band with more
 *  cars than the peak doesn't set N: it comes down to N − 1 too. A quieter neighbor (demand at most the band's) left with more cars than N − 1 comes down
 *  too, so the profile keeps following the demand (no 7 cars at 5h when 5h30–8h, busier, runs 6) —
 *  among the bands `allowed` (a km goal's window).
 *  Taking one car off every band instead cut bands that already ran fewer, and left the line's
 *  profile against its demand. Null when the line would be left without a car. */
function capStep(line: GoalLine, window: number[], core: number[], cuts: CutMap, allowed: (band: GoalBand) => boolean): { span: number[]; nexts: number[] } | null {
  const cutOf = (i: number) => cuts.get(leverKey(line.lineId, i)) ?? 0
  const now   = (i: number) => line.bands[i].fleet - cutOf(i)
  const cap   = Math.max(...core.map(now)) - 1
  if (cap < 1) return null
  const span = new Set(window.filter(i => now(i) > cap))
  for (let grew = true; grew;) {
    grew = false
    for (const i of [...span]) {
      const band = line.bands[i]
      for (const j of [i - 1, i + 1]) {
        const n = line.bands[j]
        if (!n || span.has(j) || !measurable(n) || !allowed(n) || now(j) <= cap) continue
        if (band.peakDemand == null || n.peakDemand == null || n.peakDemand > band.peakDemand) continue
        if (Math.abs(j < i ? n.to - band.from : band.to - n.from) > 1e-9) continue
        span.add(j)
        grew = true
      }
    }
  }
  const sorted = [...span].sort((a, b) => a - b)
  return { span: sorted, nexts: sorted.map(i => line.bands[i].fleet - cap) }
}

/** Greedy, one car at a time, recalculating after each pick — the cheapest step per what it does
 *  for the goal, tier by tier:
 *  - FLEET_REDUCE: a car of a line out of its bands over a run of half hours above the ceiling,
 *    from a cycle before it (lineSpans), by cost per excess relieved;
 *  - KM_REDUCE: a car out of a band in the km window, by cost per km taken (the peak can't grow);
 *  - FLEET_INCREASE: a car into a band short of supply (shortage) whose trips are on the road
 *    while the plan is at its peak, the most cost relieved first, as long as no half hour goes
 *    past the ceiling;
 *  - KM_INCREASE: a car into a band in the km window, the most cost relieved per km added — bands
 *    short of supply first — as long as the peak doesn't grow.
 *  A reduction is the line running one car less where it runs the most (capStep). Cutting (adding to)
 *  the same band again weighs more by itself: occupancy and headway move. */
function greedyCuts(context: GoalContext, goal: VehiclePlanGoal, start: CutMap, opts: GreedyOptions): { cuts: CutMap; reached: boolean } {
  const kind       = goal.kind
  const reduce     = isReduceGoal(kind)
  const kmGoal     = kind === 'KM_REDUCE' || kind === 'KM_INCREASE'
  const maxHeadway = maxHeadwayOf(goal, context.criteria)
  const inScope    = new Set(goal.lineIds)
  const locked     = new Set(goal.lockedLineIds)
  const t          = opts.targets
  const cuts: CutMap = new Map(start)
  const zeroKm     = new Map(context.lines.map(l => [l.lineId, lineKm(l, new Map(), opts.filter)]))

  for (let guard = 0; guard < 10_000; guard++) {
    const curve  = planCurve(context, cuts, opts.filter)
    const km     = kmGoal ? kmOf(context, cuts, opts.filter, t.kmBefore, zeroKm) : 0
    if (goalMet(kind, curve, km, t)) return { cuts, reached: true }
    const excess = kind === 'FLEET_REDUCE' ? curve.map(v => excessOf(v, t.ceiling)) : []
    const taken  = new Set([...cuts.keys()].map(k => k.split('#')[0]))
    const runs   = kind === 'FLEET_REDUCE' ? excessRuns(excess) : null

    let best: { keys: string[]; nexts: number[]; tier: number; rank: number; score: number } | null = null
    for (const line of context.lines) {
      if (locked.has(line.lineId) || (inScope.size > 0 && !inScope.has(line.lineId))) continue
      if (opts.allowed && !opts.allowed.has(line.lineId)) continue
      if (kmGoal && line.roundKm === 0) continue
      if (line.alerts.includes('ONE_WAY')) continue
      if (!line.hasDemand && !goal.useLinesWithoutDemand) continue
      const base   = lineCurve(line, cuts, opts.filter)
      const baseKm = kmGoal ? lineKm(line, cuts, opts.filter) : 0

      const consider = ({ window, core }: { window: number[]; core: number[] }) => {
        // a reduction: the line runs one car less where the excess is (capStep); an increase: one
        // car more in the band
        const step = reduce ? capStep(line, window, core, cuts, b => !kmGoal || bandInKmWindow(b, goal.kmWindow)) : { span: core, nexts: core.map(i => (cuts.get(leverKey(line.lineId, i)) ?? 0) - 1) }
        if (!step) return
        const { span, nexts } = step
        const bands = span.map(i => line.bands[i])
        if (kmGoal && !bands.every(b => bandInKmWindow(b, goal.kmWindow))) return
        const keys  = span.map(i => leverKey(line.lineId, i))
        if (goal.maxCutPerBand != null && nexts.some(n => Math.abs(n) > goal.maxCutPerBand!)) return
        if (bands.some((b, k) => b.fleet - nexts[k] < 1)) return

        const nextCuts = new Map(cuts)
        keys.forEach((k, j) => nextCuts.set(k, nexts[j]))
        const after    = lineCurve(line, nextCuts, opts.filter)
        let tier: number, rank: number, score: number

        if (reduce) {
          // the span's cost: its bands' costs weighted by their hours; its tier: the worst band's
          let cost = 0, weight = 0, ideal = true
          tier = 1
          for (let k = 0; k < bands.length; k++) {
            const band = bands[k], fleetAfter = band.fleet - nexts[k]
            const step = cutCost(line, band, fleetAfter, context.criteria, maxHeadway, trunkPartners(context, line, band, cuts))
            if (step.blocked || (step.tier === 2 && !goal.useLinesWithoutDemand)) return
            ideal &&= withinIdeal(line, band, fleetAfter, context.criteria)
            // a cut that leaves the band short (occupancy or headway past idealMax) waits until the
            // cuts that keep the bands with slack run out
            tier = Math.max(tier, step.tier + (shortage(line, band, fleetAfter, context.criteria) != null ? 0.5 : 0))
            const hours = band.to - band.from
            cost += step.cost * hours
            weight += hours
          }
          if (opts.onlyWithinIdeal && !ideal) return
          // 0 = deepen a line already taken while it has slack (FEWEST_LINES), 1 = any other cut
          rank = opts.preferTaken && ideal && taken.has(line.lineId) ? 0 : 1

          let progress = 0
          if (kind === 'FLEET_REDUCE') {
            for (let s = 0; s < GOAL_SLOTS; s++) progress += Math.min(base[s] - after[s], excess[s])
          } else {
            // km per hour of the bands: the cost is a state a band keeps for all its hours, so a
            // long band isn't cheaper per km just because a car there runs more of it
            const minutes = bands.reduce((m, b) => m + bandMinutes(b), 0)
            progress = Math.min(baseKm - lineKm(line, nextCuts, opts.filter), km - t.kmTarget!) / (minutes / 60)
          }
          if (progress <= 1e-9) return
          score = cost / weight / progress
        } else {
          const band = bands[0], fleetNow = band.fleet - (cuts.get(keys[0]) ?? 0), fleetAfter = band.fleet - nexts[0]
          // a car more: never past the ceiling in any half hour; FLEET_INCREASE spends the extra cars
          // at the peak — a car that adds nothing in the half hours the plan is at its peak isn't one
          // of them (more supply off the peak is a km goal)
          let atPeak = false
          for (let s = 0; s < GOAL_SLOTS; s++) {
            if (curve[s] - base[s] + after[s] > t.ceiling + FLEET_TOLERANCE) return
            if (curve[s] >= t.reference - 0.5 && after[s] > base[s] + 1e-9) atPeak = true
          }
          if (kind === 'FLEET_INCREASE' && !atPeak) return
          const short   = shortage(line, band, fleetNow, context.criteria)
          if (kind === 'FLEET_INCREASE' && short == null) return
          const partners = trunkPartners(context, line, band, cuts)
          const benefit = cutCost(line, band, fleetNow, context.criteria, Infinity, partners).cost
            - cutCost(line, band, fleetAfter, context.criteria, Infinity, partners).cost
          tier = short ?? 3
          rank = opts.preferTaken && taken.has(line.lineId) ? 0 : 1
          let progress = 1
          if (kind === 'KM_INCREASE') {
            progress = Math.min(lineKm(line, nextCuts, opts.filter) - baseKm, t.kmTarget! - km) / (bandMinutes(band) / 60)
            if (progress <= 1e-9) return
          }
          score = -benefit / progress
        }

        if (!best || tier < best.tier
          || (tier === best.tier && (rank < best.rank || (rank === best.rank && score < best.score)))) {
          best = { keys, nexts, tier, rank, score }
        }
      }
      for (const span of lineSpans(line, runs)) consider(span)
    }
    if (!best) return { cuts, reached: false }
    const { keys, nexts } = best as { keys: string[]; nexts: number[] }
    keys.forEach((k, j) => cuts.set(k, nexts[j]))
  }
  return { cuts, reached: false }
}

/** FEWEST_LINES, after the greedy of a reduction: the greedy may open a line early for a small cut
 *  that later isn't needed. Tries to drop the lines with the fewest cars cut, covering what they
 *  gave by deepening the other lines already taken — within ideal only, so consolidating never
 *  pushes a line past its slack; keeps a drop only when the goal is still met. `keep` lines (the
 *  user's fixed cuts) are never dropped. */
function consolidateLines(context: GoalContext, goal: VehiclePlanGoal, cuts: CutMap, opts: GreedyOptions, keep: Set<string>): CutMap {
  let current = cuts
  for (let guard = 0; guard < 200; guard++) {
    const byLine = new Map<string, number>()
    for (const [key, cut] of current) {
      const lineId = key.split('#')[0]
      byLine.set(lineId, (byLine.get(lineId) ?? 0) + Math.abs(cut))
    }
    const candidates = [...byLine.entries()].filter(([lineId]) => !keep.has(lineId)).sort((a, b) => a[1] - b[1])

    let dropped = false
    for (const [lineId] of candidates) {
      const without = new Map([...current].filter(([key]) => key.split('#')[0] !== lineId))
      const others  = new Set([...byLine.keys()].filter(id => id !== lineId))
      const result  = greedyCuts(context, goal, without, { ...opts, allowed: others, onlyWithinIdeal: true })
      if (result.reached) { current = result.cuts; dropped = true; break }
    }
    if (!dropped) break
  }
  return current
}

/** The suggested changes for the goal. `fixed` ones are kept and only completed — the screen's
 *  "complete the goal" after the user drops a line (that line goes in goal.lockedLineIds). */
export function suggestGoalLevers(context: GoalContext, goal: VehiclePlanGoal, fixed: GoalLever[] = []): GoalLever[] {
  const filter = branchFilterOf(goal)
  const fewest = goal.strategy === 'FEWEST_LINES'
  const opts: GreedyOptions = {
    // the targets always come from the plan as it is, not from the fixed changes
    targets:         goalTargets(context, goal, filter),
    filter,
    allowed:         null,
    preferTaken:     fewest,
    onlyWithinIdeal: false,
  }
  const first = greedyCuts(context, goal, cutMapOf(fixed), opts)
  const cuts  = fewest && first.reached && isReduceGoal(goal.kind)
    ? consolidateLines(context, goal, first.cuts, opts, new Set(fixed.map(l => l.lineId)))
    : first.cuts

  return [...cuts.entries()].map(([key, cut]) => {
    const [lineId, bandIndex] = key.split('#')
    return { lineId, bandIndex: Number(bandIndex), cut }
  })
}

// ── evaluation (suggested or user-edited levers) ─────────────────────────────

export interface GoalLeverDetail extends GoalLever {
  code:          string
  from:          number
  to:            number
  fleetBefore:   number
  fleetAfter:    number
  headwayBefore: number
  // the trunk headway before any change (cutCost.trunkHeadway) — null: no trunk
  trunkHeadwayBefore: number | null
  occBefore:     number | null
  byBranchBefore: Record<string, number>
  byBranchAfter:  Record<string, number>
  // the goal's empresas lose this many cars in the band (negative: gain; shared lines: the rest
  // falls on the others)
  gain:          number
  // productive km the change takes (negative: adds), counted for the goal's empresas
  kmDelta:       number
  // the band's state after the change (cost of the whole change, its tier)
  after:         GoalCutCost
  // requirement (marco) windows narrower than the new headway — the generator anchors a
  // departure in them, which may shift its neighbors or need a reinforcement
  requirements:  string[]
}

export interface GoalEvaluation {
  kind:        GoalKind
  // peak of the curve before — fractional, like the ceiling and maxAfter (the goal is measured on
  // the fractional curve; goalPeakReached)
  reference:   number
  // FLEET_REDUCE: reference − amount; FLEET_INCREASE: reference + amount; KM_*: reference (the
  // peak can't grow)
  ceiling:     number
  // vehicles on the road per half hour, whole (see lineCurve) — for display
  curveBefore: number[]
  curveAfter:  number[]
  maxAfter:    number
  // productive km of the goal's empresas, before / estimated after / goal (null: fleet goal)
  kmBefore:    number
  kmAfter:     number
  kmTarget:    number | null
  reached:     boolean
  // half hours above the ceiling
  excessSlots: number[]
  levers:      GoalLeverDetail[]
}

export function evaluateGoal(context: GoalContext, goal: VehiclePlanGoal, levers: GoalLever[]): GoalEvaluation {
  const filter      = branchFilterOf(goal)
  const maxHeadway  = maxHeadwayOf(goal, context.criteria)
  const cuts        = cutMapOf(levers)
  const targets     = goalTargets(context, goal, filter)
  const curveBefore = roundCurve(planCurve(context, new Map(), filter))
  const exactAfter  = planCurve(context, cuts, filter)
  const curveAfter  = roundCurve(exactAfter)
  const maxAfter    = Math.max(...exactAfter)
  const zeroKm      = new Map(context.lines.map(l => [l.lineId, lineKm(l, new Map(), filter)]))
  const kmAfter     = kmOf(context, cuts, filter, targets.kmBefore, zeroKm)
  const linesById   = new Map(context.lines.map(l => [l.lineId, l]))

  const details: GoalLeverDetail[] = []
  for (const lever of levers) {
    const line = linesById.get(lever.lineId)
    const band = line?.bands[lever.bandIndex]
    if (!line || !band || lever.cut === 0) continue
    const fleetAfter     = band.fleet - lever.cut
    const byBranchBefore = splitBandFleet(band, band.fleet)
    const byBranchAfter  = splitBandFleet(band, fleetAfter)
    const partners       = trunkPartners(context, line, band, cuts)
    const after          = cutCost(line, band, fleetAfter, context.criteria, maxHeadway, partners)
    const minutes        = bandMinutes(band)
    const kmDelta        = (bandRate(band, 0, filter) - bandRate(band, lever.cut, filter)) * minutes * line.roundKm
    const lo = band.from * 60, hi = band.to * 60
    const requirements = line.requirements
      .filter(r => {
        const e = ((r.earliestMinutes % 1440) + 1440) % 1440
        return e < hi && e + (r.latestMinutes - r.earliestMinutes) >= lo && r.latestMinutes - r.earliestMinutes < after.headway
      })
      .map(r => r.label)
    details.push({
      ...lever,
      code: line.code, from: band.from, to: band.to,
      fleetBefore: band.fleet, fleetAfter,
      headwayBefore: bandHeadway(band, band.fleet),
      trunkHeadwayBefore: cutCost(line, band, band.fleet, context.criteria, Infinity, trunkPartners(context, line, band, new Map())).trunkHeadway,
      occBefore:     bandOccupancy(line, band, band.fleet),
      byBranchBefore, byBranchAfter,
      gain: sumFiltered(byBranchBefore, filter) - sumFiltered(byBranchAfter, filter),
      kmDelta,
      after, requirements,
    })
  }

  let reached = goalPeakReached(goal.kind, maxAfter, targets.ceiling)
  if (goal.kind === 'KM_REDUCE')   reached &&= kmAfter <= targets.kmTarget! + 0.5
  if (goal.kind === 'KM_INCREASE') reached &&= kmAfter >= targets.kmTarget! - 0.5

  return {
    kind: goal.kind,
    reference: targets.reference, ceiling: targets.ceiling,
    curveBefore, curveAfter, maxAfter,
    kmBefore: targets.kmBefore, kmAfter, kmTarget: targets.kmTarget,
    reached,
    excessSlots: exactAfter.flatMap((v, s) => (v > targets.ceiling + FLEET_TOLERANCE ? [s] : [])),
    levers:      details,
  }
}
