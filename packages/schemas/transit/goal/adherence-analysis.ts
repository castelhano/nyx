// Adherence — supply × demand per line of a plan, no goal: how much supply each band runs above what
// its demand needs (the slack), and how much of it whole-car cuts could take back (the gain). Pure,
// built on the goal analysis context (buildGoalContext) and its line inputs.
//
// The measurement is the slack: per band, the plan's fleet minus the continuous fleet that brings the
// band's busiest hour to the reference occupancy, in vehicle-hours. Cars and km freed are what an
// adjustment would gain, never part of the measurement. A line and its variants (parentLineId) can be
// measured as one unit: supplies added, demand added per hour and direction.

import { z } from 'zod'
import type { Direction } from '../line-generator/line-generator'
import type { GoalBand, GoalContext, GoalLever, GoalLine, GoalLineAlert, GoalLineInput } from './goal-analysis'
import { bandHeadway, bandMinutes, GOAL_PEAK_HOURS } from './goal-analysis'

// the need is sized at a higher occupancy in the peaks than outside them; bands are cut at their limits.
// The default — the user sets them per day type on the page (a Saturday has no afternoon peak)
export const ADHERENCE_PEAK_HOURS: [number, number][] = [[5, 8], [15, 19]]

// the intensity the user picks: how full the need lets a band run (%), in the peaks and outside them,
// and the most of a line's real frequency a band may lose (null: no limit) — in a quiet band the
// occupancy is far from any reference, and only this keeps a light proposal light
export const ADHERENCE_INTENSITIES = ['LIGHT', 'MODERATE', 'INTENSE'] as const
export type AdherenceIntensity = (typeof ADHERENCE_INTENSITIES)[number]
export const ADHERENCE_REFERENCES: Record<AdherenceIntensity, { peak: number; offPeak: number; maxCutShare: number | null }> = {
  LIGHT:    { peak: 80, offPeak: 60, maxCutShare: 1 / 3 },
  MODERATE: { peak: 85, offPeak: 70, maxCutShare: 1 / 2 },
  INTENSE:  { peak: 90, offPeak: 80, maxCutShare: null },
}

export type AdherenceConfidence = 'HIGH' | 'MEDIUM' | 'LOW'

// EXCESS: supply above the need, cut; SHORTAGE: supply below it, reinforced
export const ADHERENCE_MODES = ['EXCESS', 'SHORTAGE'] as const
export type AdherenceMode = (typeof ADHERENCE_MODES)[number]

// confidence: the worst of the unit's peak fleet and its data's issues (how much of the slack whole cars
// take — the usage — is shown, not counted: it's the cost of whole cars, not doubt about the data);
// a unit with slack but no cut at all is low
const FLEET_HIGH   = 3
const FLEET_MEDIUM = 2
// alerts that make the suggestion unreliable whatever else: trips the goal can't change, or a line its
// generation can't rebuild
const HARD_ALERTS: GoalLineAlert[] = ['LOCKED', 'BUNDLED', 'ONE_WAY']
// alerts that lower it one step each (a borrowed demand counts as one too) — IRREGULAR (the blocks' fleet
// off the frequency's) is about how the goal rebuilds the line, not the data: a badge only
const SOFT_ALERTS: GoalLineAlert[] = ['ASYMMETRIC', 'DRIFTED', 'NO_CYCLE']
// the alerts the confidence counts
export const ADHERENCE_CONFIDENCE_ALERTS: GoalLineAlert[] = [...HARD_ALERTS, ...SOFT_ALERTS]
// a cut taking less than this off a line's real frequency (vehicles) is dropped: regenerating the band
// (and diverging from its OSO) for a tenth of a car isn't worth it
const MIN_REAL_CUT = 0.3
const CONFIDENCE_WEIGHT: Record<AdherenceConfidence, number> = { HIGH: 1, MEDIUM: 0.7, LOW: 0.4 }
const CONFIDENCE_RANK:   Record<AdherenceConfidence, number> = { HIGH: 0, MEDIUM: 1, LOW: 2 }

export interface AdherenceOptions {
  // the plan's own day type — a line read with another one (a special plan) has a borrowed demand
  planDayTypeCode: string
  // a special plan's base day type — its demand stands in for a line without demand of its own on the
  // plan's day type (unlike the goal, which reads the base only when the line has no data of its own)
  baseDayTypeCode: string | null
  // each plan line's parentLineId (missing or null: a base line)
  parentOf:        Record<string, string | null | undefined>
  // measure a base line and its variants as one unit
  families:        boolean
  // empresas whose lines are measured — empty: all
  branchIds:       string[]
  intensity:       AdherenceIntensity
  // the peak windows, decimal hours [from, to) — missing: ADHERENCE_PEAK_HOURS
  peaks?:          [number, number][]
  // missing: EXCESS
  mode?:           AdherenceMode
}

export interface AdherenceBandLine {
  lineId:       string
  // the plan's real frequency in vehicles: cycle × departures ÷ minutes (fractional)
  fleet:        number
  // the goal's fleet of the band: the real one rounded up — what a goal lever cuts from
  planFleet:    number
  // whole vehicles proposed — null: no change
  proposed:     number | null
  // planFleet − proposed: the goal lever (0: no change; negative: cars added)
  cut:          number
  // the plan's real headway, and with the proposal
  headway:      number
  headwayAfter: number
}

export interface AdherenceBand {
  from:          number // decimal hours, [from, to)
  to:            number
  isPeak:        boolean
  // occupancy (%) the need is sized at
  reference:     number
  // the lines running in the band, the unit's lines order
  lines:         AdherenceBandLine[]
  // the lines' real frequency added up, and with the proposal
  fleet:         number
  // continuous: the fleet that brings the busiest hour to the reference — null: no demand data
  neededFleet:   number | null
  occupancy:     number | null
  // with the proposal
  occupancyAfter: number | null
  // supply above the need (down to the service floor), and below it — vehicle-hours
  slackVehHours: number
  shortVehHours: number
  // the lines' frequency with the proposal
  cutFleet:      number
}

/** A band's real frequency in vehicles: cycle × departures ÷ the minutes it runs. */
export function bandRealFleet(band: GoalBand): number {
  const minutes = bandMinutes(band)
  return minutes > 0 && band.departures > 0 && band.cycleMinutes > 0 ? band.cycleMinutes * band.departures / minutes : band.fleet
}

export interface AdherenceUnit {
  // the base line first, then its variants by code
  lineIds:        string[]
  codes:          string[]
  hasDemand:      boolean
  // the day type the demand was borrowed from — null: the plan's own
  demandFrom:     string | null
  alerts:         GoalLineAlert[]
  bands:          AdherenceBand[]
  // the largest real frequency of a band (fractional)
  peakFleet:      number
  slackVehHours:  number
  shortVehHours:  number
  // the vehicle-hours the proposal takes off (EXCESS) or adds (SHORTAGE)
  gainVehHours:   number
  // gain ÷ the mode's measure (slack or shortage), at most 1
  usage:          number
  // how much the peak frequency drops (EXCESS) or rises (SHORTAGE), fractional — and the daily km
  vehiclesChanged: number
  kmChanged:       number
  occupancyPeak:    number | null
  occupancyOffPeak: number | null
  // null: nothing to suggest (no demand data, or no slack)
  confidence:     AdherenceConfidence | null
  // the mode's measure × the confidence's weight — the list's order
  score:          number
}

type DemandByDirection = Partial<Record<Direction, Record<string, number>>>

interface Member {
  line:   GoalLine
  input:  GoalLineInput
  demand: DemandByDirection | null
  // the day type the demand was read from
  demandDayType: string | null
}

const hasHours = (d: DemandByDirection | undefined): d is DemandByDirection =>
  !!d && Object.values(d).some(h => h && Object.keys(h).length > 0)

/** The demand the line is measured with: the day type its context was built with, else the plan's
 *  base day type. */
function demandOf(input: GoalLineInput, baseCode: string | null): { demand: DemandByDirection | null; dayType: string | null } {
  for (const code of [input.dayTypeCode, baseCode]) {
    const d = code ? input.metrics?.demand?.[code] : undefined
    if (hasHours(d)) return { demand: d, dayType: code }
  }
  return { demand: null, dayType: null }
}

const measurable = (b: GoalBand) => b.fleet > 0 && b.cycleMinutes > 0


/** The band's headway: the plan's real one (`proposed` null), or with whole `proposed` vehicles. */
const headwayOf = (band: GoalBand, proposed: number | null) =>
  proposed == null ? band.cycleMinutes / bandRealFleet(band) : bandHeadway(band, proposed)

/** Passengers per hour the line's band carries (occupancy 100%). */
const seatsPerHour = (m: Member, band: GoalBand, proposed: number | null) =>
  60 / headwayOf(band, proposed) * m.line.capacity * (1 + m.line.renewal / 100)

/** Measures every unit of the plan, most slack (weighted by confidence) first; units without demand
 *  data last, by code. */
export function analyzeAdherence(context: GoalContext, inputs: GoalLineInput[], options: AdherenceOptions): AdherenceUnit[] {
  const inputOf = new Map(inputs.map(i => [i.lineId, i]))
  const filter  = options.branchIds.length > 0 ? new Set(options.branchIds) : null
  const members: Member[] = context.lines
    .filter(line => !filter || Object.keys(line.kmByBranch).some(b => filter.has(b)))
    .flatMap(line => {
      const input = inputOf.get(line.lineId)
      if (!input) return []
      const { demand, dayType } = demandOf(input, options.baseDayTypeCode)
      return [{ line, input, demand, demandDayType: dayType }]
    })

  const units = groupUnits(members, options)
  const measured = units.map(u => measureUnit(u, context, options))
  const measureOf = (u: AdherenceUnit) => (options.mode === 'SHORTAGE' ? u.shortVehHours : u.slackVehHours)
  return measured.sort((a, b) =>
    Number(b.hasDemand) - Number(a.hasDemand)
    || b.score - a.score
    || measureOf(b) - measureOf(a)
    || a.codes[0].localeCompare(b.codes[0], 'pt-BR', { numeric: true }))
}

/** A base line and its variants in the plan form a unit when `families` is on. A member without
 *  demand data, or without a band its cycle measures, stands alone: added to the family it would
 *  bring supply without its passengers, or passengers without its buses. */
function groupUnits(members: Member[], options: AdherenceOptions): Member[][] {
  if (!options.families) return members.map(m => [m])
  const inPlan = new Set(members.map(m => m.line.lineId))
  const groups = new Map<string, Member[]>()
  const alone: Member[][] = []
  for (const m of members) {
    const parent = options.parentOf[m.line.lineId]
    const key    = parent && inPlan.has(parent) ? parent : m.line.lineId
    groups.set(key, [...(groups.get(key) ?? []), m])
  }
  const out: Member[][] = []
  for (const [key, group] of groups) {
    const joins  = group.filter(m => m.demand && m.line.bands.some(measurable))
    const family = joins.length > 0 ? joins : group
    for (const m of group) if (!family.includes(m)) alone.push([m])
    out.push(family.sort((a, b) =>
      Number(b.line.lineId === key) - Number(a.line.lineId === key)
      || a.line.code.localeCompare(b.line.code, 'pt-BR', { numeric: true })))
  }
  return [...out, ...alone]
}

function measureUnit(members: Member[], context: GoalContext, options: AdherenceOptions): AdherenceUnit {
  const hasDemand  = members.some(m => m.demand)
  const borrowed   = members.find(m => m.demand && m.demandDayType !== options.planDayTypeCode)
  // the context's NO_DEMAND only knows its own day type — the unit's is hasDemand
  const alerts     = [...new Set(members.flatMap(m => m.line.alerts))].filter(a => a !== 'NO_DEMAND' || !hasDemand)
  // the ideal headway, not the ceiling: past it a cut thins a quiet band (dawn, night) down to one car
  const maxHeadway = context.criteria.maxGap.idealMax

  const refs  = ADHERENCE_REFERENCES[options.intensity]
  const mode  = options.mode ?? 'EXCESS'
  const peaks = options.peaks ?? ADHERENCE_PEAK_HOURS
  const bands = segments(members, peaks).map(([from, to]) => {
    const mid       = (from + to) / 2
    const isPeak    = peaks.some(([a, b]) => mid >= a && mid < b)
    const reference = isPeak ? refs.peak : refs.offPeak
    // each member's band holding the segment, with the minutes it runs inside it
    const running = members.flatMap(m => {
      const band = m.line.bands.find(b => measurable(b) && b.from <= from + 1e-9 && b.to >= to - 1e-9)
      if (!band) return []
      const minutes = Math.max(0, Math.min(to * 60, band.serviceTo) - Math.max(from * 60, band.serviceFrom))
      return minutes > 0 ? [{ m, band, minutes, real: bandRealFleet(band) }] : []
    })
    return { from, to, isPeak, reference, running }
  }).filter(s => s.running.length > 0).map(({ from, to, isPeak, reference, running }) => {
    const minutes = Math.max(...running.map(r => r.minutes))
    const fleet   = running.reduce((s, r) => s + r.real, 0)
    const demand  = hasDemand ? peakDemand(members, from, to) : null
    const occupancyWith = (proposed: (number | null)[]) => {
      const seats = running.reduce((s, r, k) => s + seatsPerHour(r.m, r.band, proposed[k]), 0)
      return demand == null || seats <= 0 ? null : demand / seats * 100
    }
    const occupancy   = occupancyWith(running.map(() => null))
    const neededFleet = occupancy == null ? null : fleet * occupancy / reference
    // the service floor: each line keeps one car and its headway within the ideal — supply down to it
    // is service, not slack
    const serviceFloor = running.reduce((s, r) => s + Math.max(1, r.band.cycleMinutes / maxHeadway), 0)

    const proposed: (number | null)[] = running.map(() => null)
    const current = (k: number) => proposed[k] ?? running[k].real
    const order   = () => running.map((_, k) => k).sort((a, b) => current(b) - current(a) || a - b)
    if (occupancy != null && mode === 'EXCESS') {
      // one whole car at a time from the line running the most (ties: the unit's order, the base
      // first), starting from the goal's fleet (the real one rounded up, so the first car off is below
      // the plan), each line keeping one car and its headway within the ideal, the occupancy within the
      // reference, and the cut within the intensity's share
      for (;;) {
        const pick = order().find(k => {
          const next = (proposed[k] ?? running[k].band.fleet) - 1
          if (next < 1 || bandHeadway(running[k].band, next) > maxHeadway + 1e-9) return false
          if (refs.maxCutShare != null && running[k].real - next > refs.maxCutShare * running[k].real + 1e-9) return false
          const occ = occupancyWith(proposed.map((p, j) => j === k ? next : p))
          return occ != null && occ <= reference + 1e-9
        })
        if (pick == null) break
        proposed[pick] = (proposed[pick] ?? running[pick].band.fleet) - 1
      }
      // dropping one only adds seats: the others stay within the reference
      running.forEach((r, k) => { if (proposed[k] != null && r.real - proposed[k]! < MIN_REAL_CUT) proposed[k] = null })
    }
    if (occupancy != null && mode === 'SHORTAGE' && occupancy > reference + 1e-9) {
      // whole cars on the goal's fleets (the real ones rounded up — a goal lever can't land between),
      // then one at a time on the line running the most (the base first) until the occupancy is back
      // within the reference; a band that the rounding up already brings there has nothing to add
      const atPlan = running.map(r => r.band.fleet)
      if ((occupancyWith(atPlan) ?? 0) > reference + 1e-9) {
        atPlan.forEach((f, k) => { proposed[k] = f })
        for (let guard = 0; guard < 500 && (occupancyWith(proposed) ?? 0) > reference + 1e-9; guard++) {
          const k = order()[0]
          proposed[k] = proposed[k]! + 1
        }
        running.forEach((r, k) => { if (proposed[k] === r.band.fleet) proposed[k] = null })
      }
    }

    const cutFleet = running.reduce((s, r, k) => s + current(k), 0)
    const band: AdherenceBand & { minutes: number; km: number } = {
      from, to, isPeak, reference,
      lines: running.map((r, k) => ({
        lineId: r.m.line.lineId, fleet: r.real, planFleet: r.band.fleet, proposed: proposed[k],
        cut: proposed[k] == null ? 0 : r.band.fleet - proposed[k]!,
        headway: headwayOf(r.band, null), headwayAfter: headwayOf(r.band, proposed[k]),
      })),
      fleet, neededFleet, occupancy, occupancyAfter: occupancyWith(proposed),
      slackVehHours: neededFleet == null ? 0 : Math.max(0, fleet - Math.max(neededFleet, serviceFloor)) * minutes / 60,
      shortVehHours: neededFleet == null ? 0 : Math.max(0, neededFleet - fleet) * minutes / 60,
      cutFleet,
      minutes,
      // round trips no longer run (or added) × the line's round trip km
      km: Math.abs(running.reduce((s, r, k) => s + (1 / headwayOf(r.band, null) - 1 / headwayOf(r.band, proposed[k])) * r.minutes * r.m.line.roundKm, 0)),
    }
    return band
  })

  const slackVehHours = bands.reduce((s, b) => s + b.slackVehHours, 0)
  const shortVehHours = bands.reduce((s, b) => s + b.shortVehHours, 0)
  const measure       = mode === 'EXCESS' ? slackVehHours : shortVehHours
  const gainVehHours  = bands.reduce((s, b) => s + Math.abs(b.fleet - b.cutFleet) * b.minutes / 60, 0)
  // at most 1: a cut can reach below the need into the service floor's share, a whole car past it
  const usage         = measure > 1e-9 ? Math.min(1, gainVehHours / measure) : 0
  const peakFleet     = Math.max(0, ...bands.map(b => b.fleet))
  const peakAfter     = Math.max(0, ...bands.map(b => b.cutFleet))
  const vehiclesChanged = Math.max(0, mode === 'EXCESS' ? peakFleet - peakAfter : peakAfter - peakFleet)
  const occupancyOf   = (peak: boolean) => {
    const values = bands.filter(b => b.isPeak === peak && b.occupancy != null).map(b => b.occupancy!)
    return values.length > 0 ? Math.max(...values) : null
  }

  const confidence = !hasDemand || measure <= 1e-9 ? null : gainVehHours <= 1e-9 ? 'LOW' : worst(
    Math.round(peakFleet) >= FLEET_HIGH ? 'HIGH' : Math.round(peakFleet) >= FLEET_MEDIUM ? 'MEDIUM' : 'LOW',
    dataConfidence(alerts, !!borrowed),
  )

  return {
    lineIds:    members.map(m => m.line.lineId),
    codes:      members.map(m => m.line.code),
    hasDemand,
    demandFrom: borrowed?.demandDayType ?? null,
    alerts,
    bands:      bands.map(({ minutes: _m, km: _k, ...b }) => b),
    peakFleet,
    slackVehHours,
    shortVehHours,
    gainVehHours,
    usage,
    vehiclesChanged,
    kmChanged:  bands.reduce((s, b) => s + b.km, 0),
    occupancyPeak:    occupancyOf(true),
    occupancyOffPeak: occupancyOf(false),
    confidence,
    score:      confidence ? measure * CONFIDENCE_WEIGHT[confidence] : 0,
  }
}

/** The unit's segments: its lines' band limits together with the peak limits, so that in each
 *  segment every line has a single fleet, the reference is a single one, and the goal has a single
 *  band. */
function segments(members: Member[], peaks: [number, number][]): [number, number][] {
  const edges = new Set<number>()
  for (const m of members) {
    for (const b of m.line.bands) {
      if (measurable(b)) { edges.add(b.from); edges.add(b.to) }
    }
  }
  if (edges.size === 0) return []
  const lo = Math.min(...edges), hi = Math.max(...edges)
  // the goal's peak limits too: each segment then lies inside one goal band (mapAdherenceCuts)
  for (const h of [...peaks.flat(), ...GOAL_PEAK_HOURS.flat()]) if (h > lo && h < hi) edges.add(h)
  const sorted = [...edges].sort((a, b) => a - b)
  return sorted.slice(1).map((to, i) => [sorted[i], to])
}

/** The busiest hour of [from, to) in the busiest direction, the members' demands added per hour and
 *  direction (the morning's outbound and the afternoon's inbound each count where they happen). */
function peakDemand(members: Member[], from: number, to: number): number {
  let peak = 0
  for (let h = Math.floor(from); h < Math.ceil(to); h++) {
    const byDirection = new Map<string, number>()
    for (const m of members) {
      for (const [dir, hours] of Object.entries(m.demand ?? {})) {
        byDirection.set(dir, (byDirection.get(dir) ?? 0) + (hours?.[String(h)] ?? 0))
      }
    }
    for (const v of byDirection.values()) peak = Math.max(peak, v)
  }
  return peak
}

function dataConfidence(alerts: GoalLineAlert[], borrowedDemand: boolean): AdherenceConfidence {
  if (alerts.some(a => HARD_ALERTS.includes(a))) return 'LOW'
  const issues = alerts.filter(a => SOFT_ALERTS.includes(a)).length + (borrowedDemand ? 1 : 0)
  return issues === 0 ? 'HIGH' : issues === 1 ? 'MEDIUM' : 'LOW'
}

const worst = (...levels: AdherenceConfidence[]) =>
  levels.reduce((a, b) => CONFIDENCE_RANK[b] > CONFIDENCE_RANK[a] ? b : a)

// ── the API's query ──────────────────────────────────────────────────────────

// GET …/adherence?branches=<id>,<id>&families=false&intensity=LIGHT&peaks=5-12&mode=SHORTAGE — all optional
export const adherenceQuerySchema = z.object({
  branches: z.string().optional()
    .transform(v => (v ?? '').split(',').map(s => s.trim()).filter(Boolean))
    .pipe(z.array(z.uuid())),
  families: z.enum(['true', 'false']).optional().transform(v => v !== 'false'),
  intensity: z.enum(ADHERENCE_INTENSITIES).default('MODERATE'),
  mode:      z.enum(ADHERENCE_MODES).default('EXCESS'),
  // "5-12,16.5-18" — missing: the default; empty: no peak
  peaks: z.string().optional().transform((v, ctx) => {
    if (v == null) return ADHERENCE_PEAK_HOURS
    const out: [number, number][] = []
    for (const part of v.split(',').map(p => p.trim()).filter(Boolean)) {
      const [a, b] = part.split('-').map(Number)
      if (!Number.isFinite(a) || !Number.isFinite(b) || a < 0 || b > 30 || b <= a) {
        ctx.addIssue({ code: 'custom', message: `Pico inválido: ${part}` })
        return z.NEVER
      }
      out.push([a, b])
    }
    return out
  }),
})
export type AdherenceQuery = z.output<typeof adherenceQuerySchema>

// ── to the goal ──────────────────────────────────────────────────────────────

// one line's proposed cut over [from, to) — what "Ajustar" hands the goal planning
export interface AdherenceCut {
  lineId: string
  from:   number
  to:     number
  cut:    number
  /** the fleet the band runs after the change (planFleet − cut); absent in cuts stored before it */
  target?: number
}

/** The units' cuts, every band of every line (a band without a cut too: it holds its goal band). */
export function adherenceCuts(units: AdherenceUnit[]): AdherenceCut[] {
  return units.flatMap(u => u.bands.flatMap(b => b.lines.map(l => ({ lineId: l.lineId, from: b.from, to: b.to, cut: l.cut, target: l.planFleet - l.cut }))))
}

/** The cuts as the goal's levers, on the goal's own bands: each adherence band's target fleet, so a
 *  goal band split smaller than the adherence's (a lower fleet) isn't cut by the whole band's count.
 *  A goal band takes the smallest change of the adherence bands inside it (never cutting or adding
 *  past the proposal anywhere; cuts and additions mixed: none), keeping one car. */
export function mapAdherenceCuts(context: GoalContext, cuts: AdherenceCut[]): GoalLever[] {
  const levers: GoalLever[] = []
  for (const line of context.lines) {
    const own = cuts.filter(c => c.lineId === line.lineId)
    if (own.length === 0) continue
    line.bands.forEach((band, bandIndex) => {
      if (band.fleet <= 0 || band.cycleMinutes <= 0) return
      const inside = own.filter(c => Math.min(c.to, band.to) - Math.max(c.from, band.from) > 1e-9)
      if (inside.length === 0) return
      const cuts = inside.map(c => c.target == null || c.cut === 0 ? c.cut
        : c.cut > 0 ? Math.max(0, band.fleet - c.target) : Math.min(0, band.fleet - c.target))
      const cut  = cuts.every(c => c >= 0) ? Math.min(band.fleet - 1, ...cuts) : cuts.every(c => c <= 0) ? Math.max(...cuts) : 0
      if (cut !== 0) levers.push({ lineId: line.lineId, bandIndex, cut })
    })
  }
  return levers
}

// where "Ajustar" leaves the cuts for the goal page (sessionStorage) — too long for the URL
export const adherenceCutsStorageKey = (planId: string) => `nyx:adherence-cuts:${planId}`

/** The units' band limits — handed to the goal as its splits, so its bands are the adherence's. */
export function adherenceSplits(units: AdherenceUnit[]): number[] {
  return [...new Set(units.flatMap(u => u.bands.flatMap(b => [b.from, b.to])))].sort((a, b) => a - b)
}
