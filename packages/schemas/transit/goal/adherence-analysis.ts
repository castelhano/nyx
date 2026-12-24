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
import { bandHeadway, GOAL_PEAK_HOURS } from './goal-analysis'

// the need is sized at a higher occupancy in the peaks than outside them; bands are cut at these hours
export const ADHERENCE_PEAK_HOURS: [number, number][] = [[5, 8], [15, 19]]
export const ADHERENCE_REFERENCE_PEAK     = 90
export const ADHERENCE_REFERENCE_OFF_PEAK = 80

export type AdherenceConfidence = 'HIGH' | 'MEDIUM' | 'LOW'

// confidence: the worst of three factors — how much of the slack whole cars can take (usage), the
// unit's peak fleet, and the data's issues
const USAGE_HIGH   = 0.7
const USAGE_MEDIUM = 0.3
const FLEET_HIGH   = 3
const FLEET_MEDIUM = 2
// alerts that make the suggestion unreliable whatever else: trips the goal can't change, or a line its
// generation can't rebuild
const HARD_ALERTS: GoalLineAlert[] = ['LOCKED', 'BUNDLED', 'ONE_WAY']
// alerts that lower it one step each (a borrowed demand counts as one too)
const SOFT_ALERTS: GoalLineAlert[] = ['IRREGULAR', 'ASYMMETRIC', 'DRIFTED', 'NO_CYCLE']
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
}

export interface AdherenceBandLine {
  lineId:       string
  // the plan's fleet in the band (cycle ÷ headway) and the cars the band could lose
  fleet:        number
  cut:          number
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
  fleet:         number
  // continuous: the fleet that brings the busiest hour to the reference — null: no demand data
  neededFleet:   number | null
  occupancy:     number | null
  // with the proposed cuts
  occupancyAfter: number | null
  slackVehHours: number
  cutFleet:      number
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
  peakFleet:      number
  slackVehHours:  number
  gainVehHours:   number
  // gain ÷ slack
  usage:          number
  freedVehicles:  number
  freedKm:        number
  occupancyPeak:    number | null
  occupancyOffPeak: number | null
  // null: nothing to suggest (no demand data, or no slack)
  confidence:     AdherenceConfidence | null
  // slack × the confidence's weight — the list's order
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

const isPeakAt = (h: number) => ADHERENCE_PEAK_HOURS.some(([a, b]) => h >= a && h < b)

/** Passengers per hour the line's band carries with `fleet` vehicles (occupancy 100%). */
const seatsPerHour = (m: Member, band: GoalBand, fleet: number) =>
  60 / bandHeadway(band, fleet) * m.line.capacity * (1 + m.line.renewal / 100)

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
  return measured.sort((a, b) =>
    Number(b.hasDemand) - Number(a.hasDemand)
    || b.score - a.score
    || b.slackVehHours - a.slackVehHours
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

  const bands = segments(members).map(([from, to]) => {
    const isPeak    = isPeakAt((from + to) / 2)
    const reference = isPeak ? ADHERENCE_REFERENCE_PEAK : ADHERENCE_REFERENCE_OFF_PEAK
    // each member's band holding the segment, with the minutes it runs inside it
    const running = members.flatMap(m => {
      const band = m.line.bands.find(b => measurable(b) && b.from <= from + 1e-9 && b.to >= to - 1e-9)
      if (!band) return []
      const minutes = Math.max(0, Math.min(to * 60, band.serviceTo) - Math.max(from * 60, band.serviceFrom))
      return minutes > 0 ? [{ m, band, minutes }] : []
    })
    return { from, to, isPeak, reference, running }
  }).filter(s => s.running.length > 0).map(({ from, to, isPeak, reference, running }) => {
    const minutes = Math.max(...running.map(r => r.minutes))
    const fleet   = running.reduce((s, r) => s + r.band.fleet, 0)
    const demand  = hasDemand ? peakDemand(members, from, to) : null
    const occupancyWith = (after: number[]) => {
      const seats = running.reduce((s, r, k) => s + seatsPerHour(r.m, r.band, after[k]), 0)
      return demand == null || seats <= 0 ? null : demand / seats * 100
    }
    const occupancy   = occupancyWith(running.map(r => r.band.fleet))
    const neededFleet = occupancy == null ? null : fleet * occupancy / reference

    // one car at a time from the line with the most cars (ties: the unit's order, the base first),
    // each line keeping one car and its headway within the ideal, the occupancy within the reference
    const after = running.map(r => r.band.fleet)
    if (occupancy != null) {
      for (;;) {
        const order = after.map((f, k) => k).sort((a, b) => after[b] - after[a] || a - b)
        const pick  = order.find(k => {
          if (after[k] <= 1 || bandHeadway(running[k].band, after[k] - 1) > maxHeadway + 1e-9) return false
          const trial = after.map((f, j) => j === k ? f - 1 : f)
          const occ   = occupancyWith(trial)
          return occ != null && occ <= reference + 1e-9
        })
        if (pick == null) break
        after[pick]--
      }
    }

    const cutFleet = after.reduce((s, f) => s + f, 0)
    const band: AdherenceBand & { minutes: number; km: number } = {
      from, to, isPeak, reference,
      lines: running.map((r, k) => ({
        lineId: r.m.line.lineId, fleet: r.band.fleet, cut: r.band.fleet - after[k],
        headway: bandHeadway(r.band, r.band.fleet), headwayAfter: bandHeadway(r.band, after[k]),
      })),
      fleet, neededFleet, occupancy, occupancyAfter: occupancyWith(after),
      slackVehHours: neededFleet == null ? 0 : Math.max(0, fleet - neededFleet) * minutes / 60,
      cutFleet,
      minutes,
      // round trips no longer run × the line's round trip km
      km: running.reduce((s, r, k) => s + (1 / bandHeadway(r.band, r.band.fleet) - 1 / bandHeadway(r.band, after[k])) * r.minutes * r.m.line.roundKm, 0),
    }
    return band
  })

  const slackVehHours = bands.reduce((s, b) => s + b.slackVehHours, 0)
  const gainVehHours  = bands.reduce((s, b) => s + (b.fleet - b.cutFleet) * b.minutes / 60, 0)
  const usage         = slackVehHours > 1e-9 ? gainVehHours / slackVehHours : 0
  const peakFleet     = Math.max(0, ...bands.map(b => b.fleet))
  const freedVehicles = peakFleet - Math.max(0, ...bands.map(b => b.cutFleet))
  const occupancyOf   = (peak: boolean) => {
    const values = bands.filter(b => b.isPeak === peak && b.occupancy != null).map(b => b.occupancy!)
    return values.length > 0 ? Math.max(...values) : null
  }

  const confidence = !hasDemand || slackVehHours <= 1e-9 ? null : worst(
    usage >= USAGE_HIGH ? 'HIGH' : usage >= USAGE_MEDIUM ? 'MEDIUM' : 'LOW',
    peakFleet >= FLEET_HIGH ? 'HIGH' : peakFleet >= FLEET_MEDIUM ? 'MEDIUM' : 'LOW',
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
    gainVehHours,
    usage,
    freedVehicles,
    freedKm:    bands.reduce((s, b) => s + b.km, 0),
    occupancyPeak:    occupancyOf(true),
    occupancyOffPeak: occupancyOf(false),
    confidence,
    score:      confidence ? slackVehHours * CONFIDENCE_WEIGHT[confidence] : 0,
  }
}

/** The unit's segments: its lines' band limits together with the peak limits, so that in each
 *  segment every line has a single fleet, the reference is a single one, and the goal has a single
 *  band. */
function segments(members: Member[]): [number, number][] {
  const edges = new Set<number>()
  for (const m of members) {
    for (const b of m.line.bands) {
      if (measurable(b)) { edges.add(b.from); edges.add(b.to) }
    }
  }
  if (edges.size === 0) return []
  const lo = Math.min(...edges), hi = Math.max(...edges)
  // the goal's peak limits too: each segment then lies inside one goal band (mapAdherenceCuts)
  for (const h of [...ADHERENCE_PEAK_HOURS.flat(), ...GOAL_PEAK_HOURS.flat()]) if (h > lo && h < hi) edges.add(h)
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

// GET …/adherence?branches=<id>,<id>&families=false — both optional
export const adherenceQuerySchema = z.object({
  branches: z.string().optional()
    .transform(v => (v ?? '').split(',').map(s => s.trim()).filter(Boolean))
    .pipe(z.array(z.uuid())),
  families: z.enum(['true', 'false']).optional().transform(v => v !== 'false'),
})
export type AdherenceQuery = z.output<typeof adherenceQuerySchema>

// ── to the goal ──────────────────────────────────────────────────────────────

// one line's proposed cut over [from, to) — what "Ajustar" hands the goal planning
export interface AdherenceCut {
  lineId: string
  from:   number
  to:     number
  cut:    number
}

/** The units' cuts, every band of every line (a band without a cut too: it holds its goal band). */
export function adherenceCuts(units: AdherenceUnit[]): AdherenceCut[] {
  return units.flatMap(u => u.bands.flatMap(b => b.lines.map(l => ({ lineId: l.lineId, from: b.from, to: b.to, cut: l.cut }))))
}

/** The cuts as the goal's levers, on the goal's own bands: a goal band takes the smallest cut of the
 *  adherence bands inside it (never cutting past the proposal anywhere), keeping one car. */
export function mapAdherenceCuts(context: GoalContext, cuts: AdherenceCut[]): GoalLever[] {
  const levers: GoalLever[] = []
  for (const line of context.lines) {
    const own = cuts.filter(c => c.lineId === line.lineId)
    if (own.length === 0) continue
    line.bands.forEach((band, bandIndex) => {
      if (band.fleet <= 0 || band.cycleMinutes <= 0) return
      const inside = own.filter(c => Math.min(c.to, band.to) - Math.max(c.from, band.from) > 1e-9)
      if (inside.length === 0) return
      const cut = Math.min(band.fleet - 1, ...inside.map(c => c.cut))
      if (cut > 0) levers.push({ lineId: line.lineId, bandIndex, cut })
    })
  }
  return levers
}

// where "Ajustar" leaves the cuts for the goal page (sessionStorage) — too long for the URL
export const adherenceCutsStorageKey = (planId: string) => `nyx:adherence-cuts:${planId}`
