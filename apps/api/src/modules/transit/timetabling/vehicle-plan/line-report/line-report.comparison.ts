import type { BandDirection } from './line-bands'
import type { LineFigures, LineReportData } from './line-report.data'

// The plan in force against the proposed one, line by line — both sides read from their saved
// plans the same way (loadLineReport), so every figure here matches the report's other pages.

export interface Indicator {
  label:    string
  kind:     'count' | 'share' | 'clock' | 'minutes'
  current:  number | null
  proposed: number | null
}

export interface SupplyComparison {
  direction: BandDirection
  // demand is the line's, the same on both sides
  hours:     { hour: number; current: number; proposed: number; demand: number }[]
}

export interface LineComparison {
  code:       string
  name:       string
  // null on the side where the line doesn't run
  current:    LineFigures | null
  proposed:   LineFigures | null
  unchanged:  boolean
  // the same places in every hour, even if the cars behind them changed
  sameSupply: boolean
  indicators: Indicator[]
  supply:     SupplyComparison[]
}

const DIRECTIONS: BandDirection[] = ['OUTBOUND', 'INBOUND', 'CIRCULAR']

const tripsOf = (l: LineFigures) => l.directions.reduce((n, d) => n + d.trips, 0)
const seatsOf = (l: LineFigures) => l.supply.directions.reduce((n, d) => n + d.hours.reduce((s, h) => s + h.supply, 0), 0)

function longestInterval(l: LineFigures): number | null {
  const longest = l.departures.directions.flatMap(d => (d.maxInterval === null ? [] : [d.maxInterval]))
  return longest.length ? Math.max(...longest) : null
}

function indicatorsOf(current: LineFigures | null, proposed: LineFigures | null): Indicator[] {
  const row = (label: string, kind: Indicator['kind'], value: (l: LineFigures) => number | null): Indicator =>
    ({ label, kind, current: current && value(current), proposed: proposed && value(proposed) })
  return [
    row('Frota',                 'count',   l => l.fleet),
    row('Viagens/dia',           'count',   tripsOf),
    row('Km/dia',                'count',   l => l.km),
    row('Oferta (lugares/dia)',  'count',   seatsOf),
    row('Ocupação média',        'share',   l => l.occupancy),
    row('Maior intervalo (min)', 'minutes', longestInterval),
    row('Primeira partida',      'clock',   l => Math.min(...l.directions.map(d => d.first))),
    row('Última partida',        'clock',   l => Math.max(...l.directions.map(d => d.last))),
  ]
}

// every direction of both sides on the same hours, in the order of the service day
function compareSupply(current: LineFigures | null, proposed: LineFigures | null): SupplyComparison[] {
  const sides = [current, proposed].map(l => l?.supply.directions ?? [])
  const all   = sides.flat()
  if (all.length === 0) return []

  // each side already lists its hours from the start of its day; the earlier start holds for both
  const start = Math.min(3, ...all.map(d => d.hours[0].hour))
  const place = (hour: number) => (hour - start + 24) % 24
  const used  = all.flatMap(d => d.hours.map(h => place(h.hour)))
  const from  = Math.min(...used)
  const hours = Array.from({ length: Math.max(...used) - from + 1 }, (_, i) => (start + from + i) % 24)

  return DIRECTIONS.flatMap(direction => {
    const [now, next] = sides.map(ds => ds.find(d => d.direction === direction))
    if (!now && !next) return []
    return [{
      direction,
      hours: hours.map(hour => {
        const a = now?.hours.find(h => h.hour === hour)
        const b = next?.hours.find(h => h.hour === hour)
        return { hour, current: a?.supply ?? 0, proposed: b?.supply ?? 0, demand: a?.demand ?? b?.demand ?? 0 }
      }),
    }]
  })
}

// what the page shows of a line; equal on both sides, there is nothing to compare. Km as printed: a
// sum in another order differs in the last decimals
const shown = (l: LineFigures) => JSON.stringify([l.vehicles, Math.round(l.km), l.departures, l.bands, l.supply.directions])

export function compareLines(current: LineReportData, proposed: LineReportData): LineComparison[] {
  const codes = [...new Set([...proposed.lines, ...current.lines].map(l => l.code))]
  return codes.map(code => {
    const now  = current.lines.find(l => l.code === code) ?? null
    const next = proposed.lines.find(l => l.code === code) ?? null
    const supply = compareSupply(now, next)
    return {
      code,
      name:       (next ?? now)!.name,
      current:    now,
      proposed:   next,
      unchanged:  now !== null && next !== null && shown(now) === shown(next),
      indicators: indicatorsOf(now, next),
      sameSupply: supply.every(d => d.hours.every(h => h.current === h.proposed)),
      supply,
    }
  })
}
