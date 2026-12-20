// What the managing body's monthly "Km Atual" workbook needs from a day of the plans. That sheet
// works on its own conventions — km = viagens × extensão + frota × extensão ociosa, a viagem being
// ida + volta — so the extensions here are the ones that make its product close on the plan's km,
// not the registered ones.

export interface KmSheetLineDay {
  lineId: string
  code:   string
  // TransitLine.type SPECIAL: charters and the like
  isSpecial: boolean
  trips:  number   // one-way
  kmProdutiva: number
  kmOciosa:    number
  fleet:   number  // vehicles on the line at the plan's peak, each on one line only
  minutes: number  // see lineWorkMinutes
}

export interface KmSheetCell {
  fleet:  number
  trips:  number   // round trips
  minutes: number
  extProdutiva: number | null
  extOciosa:    number | null
  // km the product can't reach: typed straight into the total
  direct: { kmProdutiva: number; kmOciosa: number } | null
}

// A line with no vehicle at the peak has nothing to multiply its idle km by. A special line keeps
// its km typed in the total, as the sheet always did with the charters; any other one's idle km
// (a night service's few km) is spread over the company's lines that do have vehicles.
export function kmSheetCells(lines: KmSheetLineDay[]): Map<string, KmSheetCell> {
  const withFleet = lines.filter(l => l.fleet > 0)
  const base      = withFleet.reduce((s, l) => s + l.kmOciosa, 0)
  const isDirect  = (l: KmSheetLineDay) => l.fleet === 0 && l.kmOciosa > 0 && (l.isSpecial || base === 0)
  const spread    = lines.filter(l => l.fleet === 0 && !isDirect(l)).reduce((s, l) => s + l.kmOciosa, 0)
  const factor    = base > 0 ? 1 + spread / base : 1

  return new Map(lines.map(l => {
    const trips  = l.trips / 2
    const direct = isDirect(l)
    return [l.lineId, {
      fleet: l.fleet, trips, minutes: l.minutes,
      extProdutiva: !direct && trips > 0 ? l.kmProdutiva / trips : null,
      extOciosa:    l.fleet > 0 ? (l.kmOciosa * factor) / l.fleet : null,
      direct:       direct ? { kmProdutiva: l.kmProdutiva, kmOciosa: l.kmOciosa } : null,
    }]
  }))
}

export interface WorkBlockInput {
  trips:     { departureMinutes: number; arrivalMinutes: number; lineId: string }[]
  deadruns:  { type: string; departureMinutes: number; arrivalMinutes: number }[]
  intervals: { departureMinutes: number; arrivalMinutes: number }[]
}

// The sheet's "horas trabalhadas" per line: its trips plus the layover up to the vehicle's next
// trip on the same line — none of it when the vehicle pauses or goes to the depot in between.
export function lineWorkMinutes(blocks: WorkBlockInput[]): Map<string, number> {
  const out = new Map<string, number>()
  for (const b of blocks) {
    const trips = [...b.trips].sort((x, y) => x.departureMinutes - y.departureMinutes)
    const stops = [...b.intervals, ...b.deadruns.filter(d => d.type !== 'DISPLACEMENT')]
    trips.forEach((t, i) => {
      const next    = trips[i + 1]
      const layover = next?.lineId === t.lineId
        && !stops.some(s => s.departureMinutes >= t.arrivalMinutes && s.arrivalMinutes <= next.departureMinutes)
      const end = layover ? next.departureMinutes : t.arrivalMinutes
      out.set(t.lineId, (out.get(t.lineId) ?? 0) + end - t.departureMinutes)
    })
  }
  return out
}

// The sheet has one column per day type: of its days, one standing for the assignment of plans
// most of them share (ties → the latest). `signature` tells two days with the same plans apart
// from two with different ones.
export function mostCommonDay<D extends { signature: string }>(days: D[]): D | null {
  const count = new Map<string, number>()
  for (const d of days) count.set(d.signature, (count.get(d.signature) ?? 0) + 1)
  let best: D | null = null
  for (const d of days) if (!best || count.get(d.signature)! >= count.get(best.signature)!) best = d
  return best
}
