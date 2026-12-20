import type { FuDayGroup, FuExtension, FuRegime } from '@nyx/schemas'

// The "fator de utilização" (drivers per vehicle of the operating fleet) by the GEIPOT method, as
// in the managing body's monthly workbook. See docs/architecture/transit/fu-geipot.md. Not the FU of
// DOP's staffing view, which starts from the shifts of a crew plan.

// Minutes of the service day, the end past 1440 when it runs over midnight
export type Span = [start: number, end: number]

// 42 h a week either way
export const FU_REGIMES: Record<FuRegime, { workDays: number; daysOff: number; shiftMinutes: number }> = {
  '5x2': { workDays: 5, daysOff: 2, shiftMinutes: 504 },
  '6x1': { workDays: 6, daysOff: 1, shiftMinutes: 420 },
}

const DAY = 1440

// Vehicles per hour of the day (24 values): each counts in every hour it is out of the depot for
// any part of. What runs past midnight falls on the first hours of the same day type.
export function hourlyFleet(cars: Span[][]): number[] {
  return Array.from({ length: 24 }, (_, h) => {
    const from = h * 60, to = from + 60
    return cars.filter(spans => spans.some(([s, e]) =>
      [-DAY, 0, DAY].some(shift => s + shift < to && e + shift > from))).length
  })
}

// A vehicle's day stretched until each of its pieces of work holds whole shifts. A piece never runs
// into the vehicle's next one — nor the last into the first one of the day after — so it takes no
// other vehicle. `spans` in order and not overlapping; the same spans come back, only ends moved.
export function extendCar(spans: Span[], shiftMinutes: number, { maxGapMinutes, overtimeMinutes }: FuExtension): Span[] {
  const out    = spans.map(([s, e]): Span => [s, e])
  let   worked = 0
  out.forEach((span, i) => {
    worked += span[1] - span[0]
    const next = out[i + 1]
    if (next && next[0] - span[1] <= maxGapMinutes) return

    const drivers = Math.max(1, Math.ceil(worked / (shiftMinutes + overtimeMinutes)))
    const limit   = next ? next[0] : out[0][0] + DAY
    const end     = span[1] + drivers * shiftMinutes - worked
    span[1] = Math.max(span[1], Math.min(end, limit))
    worked  = 0
  })
  return out
}

// hourlyFleet() of each day type
export type FuFleet = Record<FuDayGroup, number[]>

export interface FuResult {
  peak:       number  // weekday
  duration:   number  // (A) hours
  usage:      number  // (C) shifts per vehicle
  overtime:   number  // (D) what passes 2 shifts
  drivers:    number  // (F) with the overtime at 1.5
  restCover:  number  // weekly days off, of which the weekend's smaller fleet already gives part
  coverShare: number  // (G) days off, holidays, vacations and absences
  fu:         number
}

const HOLIDAYS  = 12 / 365
const VACATION  = (1 / 12) / (1 - 1 / 12)
const ABSENCES  = (15 / 365) * 0.12 + 5 / 365

// null when the weekday has no vehicle: every figure is a share of its peak
export function fuGeipot({ DU: weekday, SAB: saturday, DOM: sunday }: FuFleet, regime: FuRegime): FuResult | null {
  const peak = Math.max(...weekday)
  if (peak <= 0) return null
  const { workDays, daysOff, shiftMinutes } = FU_REGIMES[regime]
  const saturdayShare = Math.max(...saturday) / peak
  const sundayShare   = Math.max(...sunday) / peak

  const duration = weekday.reduce((s, n) => s + n, 0) / peak
  const usage    = duration / (shiftMinutes / 60)
  const overtime = Math.max(0, usage - 2)
  const drivers  = usage - overtime + overtime * 1.5

  // Over the days each one works, not over 7: who covers the days off works workDays too
  const restCover  = Math.max(0, daysOff - (1 - saturdayShare) - (1 - sundayShare)) / workDays
  const coverShare = restCover + HOLIDAYS * sundayShare + VACATION + ABSENCES
  return { peak, duration, usage, overtime, drivers, restCover, coverShare, fu: drivers * (1 + coverShare) }
}

// ── a company, from its vehicles ──

export interface FuCar {
  label: string                              // the vehicle's number on its source
  // out of the depot, in order; table: the source's own, else the label and a letter per piece of work
  spans: { span: Span; lines: string[]; table?: string }[]
}
export type FuCars = Record<FuDayGroup, FuCar[]>

const GROUPS:  FuDayGroup[] = ['DU', 'SAB', 'DOM']
const REGIMES = Object.keys(FU_REGIMES) as FuRegime[]

const byGroup  = <T>(f: (group: FuDayGroup) => T) => Object.fromEntries(GROUPS.map(g => [g, f(g)])) as Record<FuDayGroup, T>
const byRegime = <T>(f: (regime: FuRegime) => T) => Object.fromEntries(REGIMES.map(r => [r, f(r)])) as Record<FuRegime, T>

// one row per span: what the workbook's DADOS tab lists
export interface FuRow { group: FuDayGroup; car: string; lines: string[]; table: string; start: number; end: number; extendedEnd: Record<FuRegime, number> | null }

// The fleet differs by regime only when extended, each shift having its own length. `maxGap`: what
// parts a vehicle's pieces of work (A, B…), extended or not.
export function companyFleet(cars: FuCars, extension: FuExtension | null, maxGap: number): { fleet: Record<FuRegime, FuFleet>; rows: FuRow[] } {
  const worked = byRegime(r => byGroup(g => cars[g].map(car => {
    const spans = car.spans.map(s => s.span)
    return extension ? extendCar(spans, FU_REGIMES[r].shiftMinutes, extension) : spans
  })))
  const rows = GROUPS.flatMap(group => cars[group].flatMap((car, c) => {
    let piece = 0
    return car.spans.map(({ span: [start, end], lines, table }, i): FuRow => {
      if (i && start - car.spans[i - 1].span[1] > maxGap) piece++
      return {
        group, car: car.label, lines, start, end, table: table ?? `${car.label}${String.fromCharCode(65 + piece)}`,
        extendedEnd: extension ? byRegime(r => worked[r][group][c][i][1]) : null,
      }
    })
  }))
  return { fleet: byRegime(r => byGroup(g => hourlyFleet(worked[r][g]))), rows }
}

// the whole system: the companies' vehicles hour by hour
export function sumFleets(fleets: Record<FuRegime, FuFleet>[]): Record<FuRegime, FuFleet> {
  return byRegime(r => byGroup(g => Array.from({ length: 24 }, (_, h) => fleets.reduce((s, f) => s + f[r][g][h], 0))))
}

export const fuByRegime = (fleet: Record<FuRegime, FuFleet>) => byRegime(r => fuGeipot(fleet[r], r))
