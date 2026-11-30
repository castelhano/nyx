import { PrismaService } from '../../../../../prisma/prisma.service'
import type { OsoAssembled, OsoCarro, OsoDirection, OsoEvent, OsoTripEvent } from './oso-assembler'
import { hasSeveralRoutesPerDirection, operatingMinutes as carroOperatingMinutes } from './oso-carro-roles'

// Layer 4 of the OSO export pipeline (docs/proposal/plan_oso_export_v1.md) — recomputes in
// TS the RESUMO aggregates the legacy spreadsheet did with Excel formulas (COUNT, MAX-MIN,
// SUMIF...). Takes the assembler's per-family view model plus a couple of extra lookups
// (TransitLine.metrics, TravelTimeMatrix, VehicleBlock.depotId) needed for extension km.

export interface OsoOperatorSummary {
  operatorLabel:    string
  // "Viagens Programadas" counts round-trip cycles, not one-way legs — confirmed against a
  // real OSO (A22B): 54 one-way BlockTrips printed as V=27,0, and a carro with a single
  // unpaired leg (a single-trip reinforcement carro) printed as V=0,5. Can be fractional.
  trips:            number
  fleet:            number // distinct carros for this operator
  operatingMinutes: number // sum of each carro's H, the periods the sheet shows (oso-carro-roles.ts)
  km:               number // revenue km (per-trip extensionKm by direction) + deadhead km (fleet x line's own average)
}

export interface OsoSummary {
  operators: OsoOperatorSummary[]
  totals:    { trips: number; fleet: number; operatingMinutes: number; km: number }
  // rule 10 — deduped full cycle times (ida+folga+volta+folga, or a one-way leg plus its
  // reserved return), up to the 6 most frequent per line of the family (computeCycleTimes)
  cycleTimesMinutes: number[]
  // the "Extensão Útil" figure: the root line's ida + volta (TransitLine.metrics.extensionKm)
  // on a plain single-line sheet, the average of kmDetail otherwise
  extensionUtilKm: number
  // how the RESUMO's km is reached, printed beside it (oso-workbook.renderer.ts) — only when
  // extensionUtilKm is an average: several lines, or reserved returns
  kmDetail: OsoKmDetail | null
  // rule 9 — average deadhead km per carro, PER OPERATOR (the real doc reserves 3 rows for
  // up to 3 companies running the same line, each with its own figure — not one line-wide
  // average). Modeled from each carro's own depot and the canonical terminal of whichever
  // direction it starts/ends on within the recorte — not a sum of the family's actual
  // BlockDeadrun rows (rule 8: those are anchored to the block's whole day, which may belong
  // to another line on an aproveitamento block)
  extensionOciosaKm: { operatorLabel: string; km: number }[]
}

// one "km × quantity = total" line of the detail, every figure as printed (2 decimals), so the
// sheet's own arithmetic closes
export interface OsoKmDetailRow {
  label:    string
  // null when the row lumps differing distances together — only the total then
  km:       number | null
  quantity: number
  unit:     'viagens' | 'trechos' | 'retornos' | 'carros'
  total:    number
}

// The managing body checks Km Rodada = Viagens × Extensão Útil + Frota × Extensão Ociosa. With
// several lines (308 + 308B) or reserved returns there's no single extension to multiply, so
// Extensão Útil is the average that makes it close — productive km over the family's
// viagens — and the detail shows where it comes from.
//
// NOTE: the reserved return (DISPLACEMENT) runs empty, yet its km is summed into the
// productive side here, because the managing body multiplies Extensão Útil by the viagens and
// applies the ociosa once per carro (one access + one recolhida). Should productive and
// unproductive ever need to be told apart, this has to be revisited.
export interface OsoKmDetail {
  productive:      OsoKmDetailRow[]
  productiveTotal: number
  trips:           number
  ociosa:          OsoKmDetailRow[]
}

const NO_OPERATOR = 'SEM OPERADORA'

const round2 = (n: number) => Math.round(n * 100) / 100
const DIRECTION_LABELS: Record<OsoDirection, string> = { OUTBOUND: 'ida', INBOUND: 'volta', CIRCULAR: 'circular' }

function mode(values: number[]): number {
  const counts = new Map<number, number>()
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1)
  let best = values[0]
  let bestCount = 0
  for (const [v, c] of counts) {
    if (c > bestCount) { best = v; bestCount = c }
  }
  return best
}

const CLUSTER_GAP_MINUTES = 4
const CLUSTER_MIN_TRIPS   = 3

// density/seed clustering, not single-linkage chaining — a first version merged each value
// into the cluster of its immediate sorted neighbor, which chains transitively: a line whose
// cycle time drifts gradually through the day (84,84,84,84,88,92,92,96 - each step <=
// CLUSTER_GAP_MINUTES from the last) collapsed into one giant cluster dominated by 84,
// silently swallowing the real 92' peak even though it had enough samples on its own
// (confirmed against line 250: the peak-hour 92' cycle, 7 samples across 2 carros, vanished
// entirely). Seeding each cluster on the mode of what's left and absorbing only points within
// the gap of THAT seed (not of the previous point) keeps 84 and 92 apart since 92 is farther
// than CLUSTER_GAP_MINUTES from the 84 seed, even though the two are connected by intermediate
// values once those are removed from the pool.
function clusterDurations(durations: number[]): { value: number; count: number }[] {
  const pool     = [...durations]
  const clusters: { value: number; count: number }[] = []
  while (pool.length > 0) {
    const seed = mode(pool)
    const near = pool.filter(v => Math.abs(v - seed) <= CLUSTER_GAP_MINUTES)
    for (const v of near) pool.splice(pool.indexOf(v), 1)
    if (near.length >= CLUSTER_MIN_TRIPS) clusters.push({ value: mode(near), count: near.length })
  }
  return clusters
}

// rule 9 — modeled, not measured: for each carro, the ACCESS leg is depot -> origin of
// whichever direction the carro's FIRST trip within the recorte runs, and the RETURN leg is
// destination of whichever direction its LAST trip runs -> depot. Averaged over the family's
// carros. Deliberately ignores the block's actual BlockDeadrun rows, which are anchored to
// the block's whole-day first/last trip (possibly a different line on an aproveitamento
// block) rather than to this line's own recorte.
async function computeExtensionOciosaKm(prisma: PrismaService, assembled: OsoAssembled): Promise<Map<string, number>> {
  const db = prisma as any
  if (assembled.carros.length === 0) return new Map()

  const [routes, blocks] = await Promise.all([
    db.transitRoute.findMany({
      where:  { lineId: { in: assembled.family.map(l => l.id) } },
      select: { direction: true, originLocalityId: true, destinationLocalityId: true },
    }),
    db.vehicleBlock.findMany({
      where:  { id: { in: assembled.carros.map(c => c.blockId) } },
      select: { id: true, depotId: true },
    }),
  ])
  // one representative route per direction — good enough for a modeled average, this isn't
  // trying to match the exact route variant each trip used
  const routeByDirection = new Map<OsoDirection, { originLocalityId: string; destinationLocalityId: string }>()
  for (const r of routes) if (!routeByDirection.has(r.direction)) routeByDirection.set(r.direction, r)
  const depotByBlock = new Map<string, string>(blocks.map((b: any) => [b.id, b.depotId]))

  const legsByOperator = new Map<string, { depotId: string; accessOriginId: string; returnDestId: string }[]>()
  for (const carro of assembled.carros) {
    // a REFORÇO doesn't leave the depot for this line — it's already out on another one
    if (carro.ordinal === null) continue
    const tripEvents = carro.events.filter(e => e.kind === 'trip')
    const depotId = depotByBlock.get(carro.blockId)
    if (tripEvents.length === 0 || !depotId) continue

    const accessRoute = routeByDirection.get(tripEvents[0].direction)
    const returnRoute  = routeByDirection.get(tripEvents[tripEvents.length - 1].direction)
    if (!accessRoute || !returnRoute) continue

    const key = carro.operatorLabel ?? NO_OPERATOR
    if (!legsByOperator.has(key)) legsByOperator.set(key, [])
    legsByOperator.get(key)!.push({ depotId, accessOriginId: accessRoute.originLocalityId, returnDestId: returnRoute.destinationLocalityId })
  }
  const allLegs = [...legsByOperator.values()].flat()
  if (allLegs.length === 0) return new Map()

  const pairs = new Set<string>()
  for (const l of allLegs) {
    pairs.add(`${l.depotId}:${l.accessOriginId}`)
    pairs.add(`${l.returnDestId}:${l.depotId}`)
  }
  const matrix = await db.travelTimeMatrix.findMany({
    where:  { OR: [...pairs].map(p => { const [originId, destinationId] = p.split(':'); return { originId, destinationId } }) },
    select: { originId: true, destinationId: true, distanceKm: true },
  })
  const kmByPair = new Map<string, number>(matrix.map((m: any) => [`${m.originId}:${m.destinationId}`, m.distanceKm]))

  const ociosaByOperator = new Map<string, number>()
  for (const [operatorLabel, legs] of legsByOperator) {
    let totalKm = 0
    for (const l of legs) {
      totalKm += kmByPair.get(`${l.depotId}:${l.accessOriginId}`) ?? 0
      totalKm += kmByPair.get(`${l.returnDestId}:${l.depotId}`) ?? 0
    }
    ociosaByOperator.set(operatorLabel, totalKm / legs.length)
  }
  return ociosaByOperator
}

export async function computeOsoSummary(
  prisma:    PrismaService,
  assembled: OsoAssembled,
): Promise<OsoSummary> {
  const db = prisma as any

  const trips        = assembled.carros.flatMap(c => c.events.filter((e): e is OsoTripEvent => e.kind === 'trip'))
  const runningLines = assembled.family.filter(l => trips.some(t => t.lineId === l.id))

  // a reserved return belongs to the line of the trip it follows
  const displacements = assembled.carros.flatMap(carro => carro.events.flatMap((e, i) => {
    if (e.kind !== 'deadrun' || e.type !== 'DISPLACEMENT' || !e.originLocalityId || !e.destinationLocalityId) return []
    const before = carro.events.slice(0, i).filter((x): x is OsoTripEvent => x.kind === 'trip').at(-1)
    return before ? [{ carro, lineId: before.lineId, originId: e.originLocalityId, destinationId: e.destinationLocalityId }] : []
  }))

  const [lines, matrix, extensionOciosaByOperator] = await Promise.all([
    db.transitLine.findMany({ where: { id: { in: assembled.family.map(l => l.id) } }, select: { id: true, metrics: true } }),
    displacements.length === 0 ? [] : db.travelTimeMatrix.findMany({
      where:  { OR: displacements.map(d => ({ originId: d.originId, destinationId: d.destinationId })) },
      select: { originId: true, destinationId: true, distanceKm: true },
    }),
    computeExtensionOciosaKm(prisma, assembled),
  ])
  const extensionOf = new Map<string, Partial<Record<OsoDirection, number>>>(lines.map((l: any) => [l.id, l.metrics?.extensionKm ?? {}]))
  const tripKm = (t: OsoTripEvent) => extensionOf.get(t.lineId)?.[t.direction] ?? 0
  const kmByPair = new Map<string, number>(matrix.map((m: any) => [`${m.originId}:${m.destinationId}`, round2(m.distanceKm)]))
  const displacementKm = (d: { originId: string; destinationId: string }) => kmByPair.get(`${d.originId}:${d.destinationId}`) ?? 0
  const ociosaOf = (operatorLabel: string) => round2(extensionOciosaByOperator.get(operatorLabel) ?? 0)

  const byOperator = new Map<string, typeof assembled.carros>()
  for (const carro of assembled.carros) {
    const key = carro.operatorLabel ?? NO_OPERATOR
    if (!byOperator.has(key)) byOperator.set(key, [])
    byOperator.get(key)!.push(carro)
  }

  const operators: OsoOperatorSummary[] = []
  for (const [operatorLabel, carros] of byOperator) {
    let tripCount = 0
    let operatingMinutes = 0
    let km = 0

    for (const carro of carros) {
      const tripEvents = carro.events.filter((e): e is OsoTripEvent => e.kind === 'trip')
      tripCount += tripEvents.length / 2
      operatingMinutes += carroOperatingMinutes(carro)
      for (const e of tripEvents) km += tripKm(e)
    }
    for (const d of displacements) if (carros.includes(d.carro)) km += displacementKm(d)
    const fleet = carros.filter(c => c.ordinal !== null).length
    km += fleet * ociosaOf(operatorLabel)

    operators.push({ operatorLabel, trips: tripCount, fleet, operatingMinutes, km })
  }
  const extensionOciosaKm = operators.map(o => ({ operatorLabel: o.operatorLabel, km: ociosaOf(o.operatorLabel) }))

  const totals = operators.reduce(
    (acc, o) => ({
      trips:            acc.trips + o.trips,
      fleet:            acc.fleet + o.fleet,
      operatingMinutes: acc.operatingMinutes + o.operatingMinutes,
      km:               acc.km + o.km,
    }),
    { trips: 0, fleet: 0, operatingMinutes: 0, km: 0 },
  )

  const cycleTimesMinutes = computeCycleTimes(assembled.carros)

  const kmDetail = runningLines.length > 1 || displacements.length > 0
    ? buildKmDetail(runningLines, trips, displacements.map(d => ({ lineId: d.lineId, km: displacementKm(d) })), tripKm, operators, ociosaOf)
    : null
  const root = extensionOf.get(assembled.family[0].id) ?? {}
  const extensionUtilKm = kmDetail
    ? (kmDetail.trips > 0 ? round2(kmDetail.productiveTotal / kmDetail.trips) : 0)
    : (root.OUTBOUND ?? 0) + (root.INBOUND ?? 0) + (root.CIRCULAR ?? 0)

  return { operators, totals, cycleTimesMinutes, extensionUtilKm, kmDetail, extensionOciosaKm }
}

// A line running as many idas as voltas shows one ida + volta extension times its viagens
// (308B: the morning ida and the afternoon volta, 12,03 + 12,22 = 24,25 × 9,0). One that
// doesn't (206C: a lone ida) shows each direction times its trechos instead. Reserved returns
// go one line per distance, so no average of differing distances needs rounding — up to
// MAX_RETURN_DISTANCE_ROWS of them; past that (F01: nine) they're lumped into one total.
const MAX_RETURN_DISTANCE_ROWS = 2

export function buildKmDetail(
  runningLines:  { id: string; code: string }[],
  trips:         OsoTripEvent[],
  displacements: { lineId: string; km: number }[],
  tripKm:        (t: OsoTripEvent) => number,
  operators:     OsoOperatorSummary[],
  ociosaOf:      (operatorLabel: string) => number,
): OsoKmDetail {
  const row = (label: string, km: number, quantity: number, unit: OsoKmDetailRow['unit']): OsoKmDetailRow =>
    ({ label, km: round2(km), quantity, unit, total: round2(round2(km) * quantity) })

  const productive: OsoKmDetailRow[] = []
  for (const line of runningLines) {
    const lineTrips = trips.filter(t => t.lineId === line.id)
    const count = (direction: OsoDirection) => lineTrips.filter(t => t.direction === direction).length
    const kmOf  = (direction: OsoDirection) => tripKm(lineTrips.find(t => t.direction === direction)!)

    if (count('CIRCULAR') === 0 && count('OUTBOUND') === count('INBOUND')) {
      productive.push(row(`Extensão produtiva ${line.code}`, kmOf('OUTBOUND') + kmOf('INBOUND'), count('OUTBOUND'), 'viagens'))
    } else {
      for (const direction of ['OUTBOUND', 'INBOUND', 'CIRCULAR'] as OsoDirection[]) {
        if (count(direction) > 0) productive.push(row(`Extensão produtiva ${line.code} (${DIRECTION_LABELS[direction]})`, kmOf(direction), count(direction), 'trechos'))
      }
    }

    const returnsByKm = new Map<number, number>()
    for (const d of displacements) if (d.lineId === line.id) returnsByKm.set(d.km, (returnsByKm.get(d.km) ?? 0) + 1)
    if (returnsByKm.size > MAX_RETURN_DISTANCE_ROWS) {
      const lineReturns = displacements.filter(d => d.lineId === line.id)
      productive.push({ label: `Retorno reservado ${line.code}`, km: null, quantity: lineReturns.length, unit: 'retornos', total: round2(lineReturns.reduce((sum, d) => sum + d.km, 0)) })
    } else {
      for (const [km, n] of returnsByKm) productive.push(row(`Retorno reservado ${line.code}`, km, n, 'retornos'))
    }
  }

  return {
    productive,
    productiveTotal: round2(productive.reduce((sum, r) => sum + r.total, 0)),
    trips:           operators.reduce((sum, o) => sum + o.trips, 0),
    ociosa:          operators.filter(o => o.fleet > 0).map(o => row(`Extensão ociosa ${o.operatorLabel}`, ociosaOf(o.operatorLabel), o.fleet, 'carros')),
  }
}

// rule 10 — cycle time: ida departure -> the departure of the carro's next trip after its
// volta (ida + folga + volta + folga antes da próxima partida). Two earlier attempts each
// got half of this wrong: measuring the gap to the carro's own *next same-direction* trip
// needs 2 trips in one direction from a single carro, so a carro doing exactly one round
// trip in a window contributed zero samples despite running one real cycle (confirmed: line
// 302 lost 4 of its real clusters this way); measuring ida-departure -> volta-arrival alone
// fixed that but dropped the trailing folga, undercounting every sample by however long that
// layover is (confirmed against line 250: 37' one-way leg, ~79' without the folga, ~85'-92'
// real cycle). This version pairs each ida with the very next trip (so a lone round trip
// still counts), then extends to the departure of whatever trip follows the volta when one
// exists in this carro — only the carro's last cycle of the day (nothing scheduled after)
// falls back to volta-arrival, since there's no next departure to measure against. CIRCULAR
// has no separate legs, so its own trip duration already is the full cycle.
//
// A one-way service (308B) has no volta: the carro goes back empty on a DISPLACEMENT, the
// slot reserved in the counterflow. Its cycle is the leg plus that reserved return, up to
// the next departure the same way — the same "up to the next departure" measure as a round
// trip, with the DISPLACEMENT standing in for the volta. It's a pattern of its own, apart from
// the route's round trips: a lone repositioning on a round-trip line (340) is then an outlier
// dropped by CLUSTER_MIN_TRIPS instead of shifting the round trips' clusters.
//
// A cycle whose volta is followed by a RECO or an INTERV before the next trip isn't measured
// to that trip, the pause isn't folga. Ending it at the volta's arrival would leave it without
// its folga instead, so it's set aside and only used by the fallback below. An ida and a volta
// with such a pause between them aren't one cycle at all (the last morning ida and the first
// afternoon volta of a peak-only carro; 032/033 at night: ida, INTERV, volta), and neither are
// an ida and a volta with a DISPLACEMENT between them (206C's lone ida, displaced, then the
// 206's volta).
//
// A pattern isn't one number — a line can genuinely run more than one cycle time (peak vs.
// off-peak, say), and the OSO is meant to show that (confirmed: a real RESUMO prints "84'
// 92' 80'" for a single-pattern line). So within each pattern, durations are clustered by
// proximity (gap <= CLUSTER_GAP_MINUTES — the kind of rounding noise a human curating this
// by hand would merge on sight) instead of collapsed to one mode; a cluster under
// CLUSTER_MIN_TRIPS is a stray outlier and is dropped, matching how the user does this by
// hand today.
//
// Each line of the family shows its own most frequent clusters, up to
// MAX_CYCLE_TIMES_PER_LINE — a cap shared by the whole family let the parent's clusters crowd
// a child line out (308B), so the cell wraps instead (oso-workbook.renderer.ts). A line with
// too few trips to reach CLUSTER_MIN_TRIPS (R03: three round trips, each ending in
// a RECO) shows the mode of all its samples, set-aside ones included, rather than nothing —
// except a line with several routes per direction (F01), whose mixed routes have no single
// cycle to show. A line without a single cycle — loose legs only (206C: one ida, A22C: feeder
// legs each ending in a RECO) — shows its legs instead: the leg plus its reserved return up to
// the next departure when a DISPLACEMENT follows it, the leg alone otherwise
const MAX_CYCLE_TIMES_PER_LINE = 6

export function computeCycleTimes(carros: OsoCarro[]): number[] {
  const byPattern   = new Map<string, number[]>()
  const lineOfPattern = new Map<string, string>()
  const beforePause = new Map<string, number[]>() // by lineId
  const looseLegs   = new Map<string, number[]>() // by lineId
  const addSample = (map: Map<string, number[]>, key: string, minutes: number) => {
    if (!map.has(key)) map.set(key, [])
    map.get(key)!.push(minutes)
  }
  const addCycle = (trip: OsoTripEvent, minutes: number, pattern = trip.routeId) => {
    lineOfPattern.set(pattern, trip.lineId)
    addSample(byPattern, pattern, minutes)
  }

  for (const carro of carros) {
    const tripEvents = carro.events.filter((e): e is OsoTripEvent => e.kind === 'trip')
    const between = (from: OsoEvent, to: OsoEvent) => carro.events.slice(carro.events.indexOf(from) + 1, carro.events.indexOf(to))
    const isPause = (e: OsoEvent) => e.kind === 'interval' || (e.kind === 'deadrun' && e.type === 'RETURN')

    for (const e of tripEvents.filter(e => e.direction === 'CIRCULAR')) addCycle(e, e.arrivalMinutes - e.departureMinutes)

    // one round trip per carro is enough to start (a lone-cycle carro still contributes),
    // starting the pair only from whichever direction this carro's day begins on
    const legs           = tripEvents.filter(e => e.direction !== 'CIRCULAR')
    const anchorDirection = legs.find(e => e.direction === 'OUTBOUND') ? 'OUTBOUND' : 'INBOUND'

    for (const [i, leg] of legs.entries()) {
      const after   = legs[i + 1]
      const gap     = after ? between(leg, after) : []
      const reserved = gap.some(e => e.kind === 'deadrun' && e.type === 'DISPLACEMENT') && !gap.some(isPause)
      addSample(looseLegs, leg.lineId, (reserved ? after.departureMinutes : leg.arrivalMinutes) - leg.departureMinutes)
    }

    for (let i = 0; i < legs.length - 1; i++) {
      const a = legs[i]
      const b = legs[i + 1]
      const gap = between(a, b)
      if (gap.some(isPause)) continue

      if (gap.some(e => e.kind === 'deadrun' && e.type === 'DISPLACEMENT')) {
        if (b.direction === a.direction) addCycle(a, b.departureMinutes - a.departureMinutes, `${a.routeId}:reserved`)
        continue
      }

      if (a.direction !== anchorDirection || b.direction === anchorDirection) continue

      const next = legs[i + 2]
      if (next !== undefined && between(b, next).some(isPause)) {
        addSample(beforePause, a.lineId, b.arrivalMinutes - a.departureMinutes)
        continue
      }

      const cycleEnd = next ? next.departureMinutes : b.arrivalMinutes
      addCycle(a, cycleEnd - a.departureMinutes)
    }
  }

  const clusters = [...byPattern]
    .flatMap(([pattern, durations]) => clusterDurations(durations).map(c => ({ ...c, lineId: lineOfPattern.get(pattern)! })))
    .sort((a, b) => b.count - a.count)

  const shown   = new Set<number>()
  const lineIds = [...new Set(carros.flatMap(c => c.events).flatMap(e => (e.kind === 'trip' ? [e.lineId] : [])))]
  for (const lineId of lineIds) {
    // clusters of different patterns (a route's round trips and its reserved one-way legs, or
    // ida and volta of a one-way service) can land a minute or two apart: the more frequent wins
    const own: number[] = []
    for (const c of clusters) {
      if (c.lineId !== lineId || own.length >= MAX_CYCLE_TIMES_PER_LINE) continue
      if (!own.some(v => Math.abs(v - c.value) <= CLUSTER_GAP_MINUTES)) own.push(c.value)
    }
    if (own.length > 0) { for (const v of own) shown.add(v); continue }

    const cycles = [
      ...[...byPattern].filter(([pattern]) => lineOfPattern.get(pattern) === lineId).flatMap(([, d]) => d),
      ...(beforePause.get(lineId) ?? []),
    ]
    const samples = cycles.length > 0 ? cycles : (looseLegs.get(lineId) ?? [])
    const lineCarros = carros.map(c => ({ ...c, events: c.events.filter(e => e.kind !== 'trip' || e.lineId === lineId) }))
    if (samples.length > 0 && !hasSeveralRoutesPerDirection(lineCarros)) shown.add(mode(samples))
  }

  return [...shown].sort((a, b) => a - b)
}
