import type { CsvData, Direction, RawTrip } from './types'

// Groups trips from any source into what the page works on: per line, per direction.
// lineCode is the key the page uses; rawCodes keeps how the source spelled it.
export function groupTrips(trips: RawTrip[], rawCodes: Map<string, string>, discarded: CsvData['discarded'] = []): CsvData {
  const byLine = new Map<string, Map<Direction, RawTrip[]>>()
  const days   = new Set<string>()
  for (const t of trips) {
    let dm = byLine.get(t.lineCode)
    if (!dm) byLine.set(t.lineCode, dm = new Map())
    const list = dm.get(t.direction)
    if (list) list.push(t); else dm.set(t.direction, [t])
    if (t.day) days.add(t.day)
  }
  return {
    lines: Array.from(byLine.keys()).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })),
    byLine,
    rawCodes,
    days:  Array.from(days).sort(),
    discarded,
  }
}

// ── Cittati BI ────────────────────────────────────────────────────────────────

// as GET /transit/transit-line/cittati/trips returns it
export interface CittatiTrip {
  day:        string
  line:       string
  direction:  'OUTBOUND' | 'INBOUND'
  departure:  string
  minutes:    number
  vehicle:    string
  driver:     string
  startPoint: string
  endPoint:   string
  reason:     string | null
}

// A trip counts only when it runs the line's usual itinerary that day: the most frequent start
// and end point of its (day, line, direction). Anything else is left out — a trip the operator
// cut short (its end point moved to the last stop served) and, on a line with several routes
// (A02), every route but the most common one: their mix would average into a cycle that fits
// none of them. Trips with a `motivo` are left out too. A tie for the most frequent point
// (few trips that day) leaves that end unchecked.
export function cittatiData(trips: CittatiTrip[]): CsvData {
  const groups = new Map<string, CittatiTrip[]>()
  for (const t of trips) {
    const k = `${t.day}|${t.line}|${t.direction}`
    const g = groups.get(k)
    if (g) g.push(t); else groups.set(k, [t])
  }

  const kept: RawTrip[] = []
  let offRoute = 0, withReason = 0
  for (const g of groups.values()) {
    const start = mostFrequent(g.map(t => t.startPoint))
    const end   = mostFrequent(g.map(t => t.endPoint))
    for (const t of g) {
      if (t.reason) { withReason++; continue }
      if ((start != null && t.startPoint !== start) || (end != null && t.endPoint !== end)) { offRoute++; continue }
      kept.push({
        date:          `${t.day.slice(8, 10)}/${t.day.slice(5, 7)}/${t.day.slice(0, 4)}`,
        day:           t.day,
        lineCode:      t.line,
        direction:     t.direction,
        departureHour: Number(t.departure.slice(0, 2)),
        departureTime: t.departure,
        cycleMinutes:  t.minutes,
        vehicle:       t.vehicle || '-',
        driver:        t.driver  || '-',
        edited:        false,
      })
    }
  }

  const discarded = [
    { label: 'ponto inicial ou final fora do padrão', count: offRoute },
    { label: 'com motivo informado',                  count: withReason },
  ].filter(d => d.count > 0)
  return groupTrips(kept, new Map(kept.map(t => [t.lineCode, t.lineCode])), discarded)
}

// null when two or more values tie for the top
function mostFrequent(values: string[]): string | null {
  const freq = new Map<string, number>()
  for (const v of values) freq.set(v, (freq.get(v) ?? 0) + 1)
  let best: string | null = null, bestN = 0, tie = false
  for (const [v, n] of freq) {
    if (n > bestN) { best = v; bestN = n; tie = false }
    else if (n === bestN) tie = true
  }
  return tie ? null : best
}
