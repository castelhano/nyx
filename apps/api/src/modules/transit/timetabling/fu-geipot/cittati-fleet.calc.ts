import type { FuCar, Span } from './fu-geipot.calc'

// The vehicles behind a day of the Cittati timetable. It has the trips with their table (slot) and
// vehicle, but neither the depot runs nor the pauses. See docs/architecture/transit/fu-geipot.md.

export interface TimetableTrip { line: string; slot: string; vehicle: string; start: number; end: number }

// what fits the plans best: out of the depot this long before the first trip and after the last
const DEPOT_MINUTES = 15
// up to this between two trips, the vehicle is still out
const MAX_LAYOVER   = 120

// 01A, 01C: the vehicle 01 of the line. A slot without a number (NOT, the night service) is its own
const tableNumber = (slot: string) => /^\d+/.exec(slot)?.[0] ?? slot

// overlaps: trips of a table starting before its previous one ends, which take another vehicle
export function timetableCars(trips: TimetableTrip[]): { cars: FuCar[]; overlaps: number } {
  const byTable = new Map<string, TimetableTrip[]>()
  for (const t of [...trips].sort((a, b) => a.start - b.start || a.end - b.end)) {
    const key = `${t.line}|${tableNumber(t.slot)}`
    byTable.set(key, [...(byTable.get(key) ?? []), t])
  }
  let overlaps = 0
  const tables = [...byTable.values()].flatMap(table => {
    const chains: TimetableTrip[][] = []
    for (const t of table) {
      const free  = chains.filter(c => c[c.length - 1].end <= t.start)
      const chain = free.find(c => c[c.length - 1].slot === t.slot) ?? free[0]
      if (chain) chain.push(t)
      else {
        if (chains.length) overlaps++
        chains.push([t])
      }
    }
    return chains
  })

  // a vehicle that changes line is on a table of each: joined when the same one runs both
  const cars: { vehicle: string; trips: TimetableTrip[] }[] = []
  for (const table of tables.sort((a, b) => a[0].start - b[0].start)) {
    const vehicle = mainVehicle(table)
    const car     = cars.find(c => vehicle && c.vehicle === vehicle && !clash(c.trips, table))
    if (car) car.trips.push(...table)
    else cars.push({ vehicle, trips: [...table] })
  }
  return { cars: cars.map(({ trips: t }, i) => ({ label: String(i + 1), spans: spansOf(t) })), overlaps }
}

// the one with most minutes on the table; '' when no trip has any
function mainVehicle(trips: TimetableTrip[]): string {
  const minutes = new Map<string, number>()
  for (const t of trips) if (t.vehicle) minutes.set(t.vehicle, (minutes.get(t.vehicle) ?? 0) + t.end - t.start)
  return [...minutes].sort((a, b) => b[1] - a[1])[0]?.[0] ?? ''
}

const clash = (a: TimetableTrip[], b: TimetableTrip[]) => a.some(x => b.some(y => x.start < y.end && y.start < x.end))

function spansOf(trips: TimetableTrip[]): FuCar['spans'] {
  const out: { span: Span; trips: TimetableTrip[] }[] = []
  for (const t of [...trips].sort((a, b) => a.start - b.start)) {
    const last = out[out.length - 1]
    if (last && t.start - last.span[1] <= MAX_LAYOVER) {
      last.span[1] = Math.max(last.span[1], t.end)
      last.trips.push(t)
    } else out.push({ span: [t.start, t.end], trips: [t] })
  }
  return out.map(({ span: [start, end], trips: own }) => {
    const lines = [...new Set(own.map(t => t.line))]
    return {
      span:  [start - DEPOT_MINUTES, end + DEPOT_MINUTES],
      lines,
      table: [...new Set(own.map(t => (lines.length > 1 ? `${t.line}-${t.slot}` : t.slot)))].join(' / '),
    }
  })
}
