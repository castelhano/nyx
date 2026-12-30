import { NotFoundException } from '@nestjs/common'
import { VEHICLE_TYPE_LABELS, type VehiclePlanLineSummary, type VehicleTypeValue } from '@nyx/schemas'
import { PrismaService } from '../../../../../prisma/prisma.service'
import { resolveLineFamily } from '../oso/oso-assembler'
import { toSupplyFigures, type HourlySeries, type SupplyFigures } from './line-report.supply'
import { buildDepartureTables, type DepartureTables, type ScheduledTrip } from './line-report.trips'
import { buildOperationBands, isOneWayService, type BandDirection, type BandTrip, type OperationBand } from './line-bands'

// What the line report shows, read from the saved plan. The line's whole family goes in the same
// file, each line with its own figures — only fleet, trips and km are added up. On a shared line the
// other companies' vehicles count too: the interval is the one the passenger sees.

export interface DirectionFigures {
  direction:   BandDirection
  origin:      string
  destination: string
  extensionKm: number | null
  trips:       number
  first:       number
  last:        number
  // shortest and longest scheduled trip
  minMinutes:  number
  maxMinutes:  number
  km:          number
}

export interface LineFigures {
  code:        string
  name:        string
  approvalRef: string | null
  osoPending:  boolean
  fleet:       number
  // the fleet by type, largest first
  vehicles:    { type: string; fleet: number }[]
  km:          number
  oneWay:      boolean
  occupancy:   number | null
  avgSpeed:    number | null
  directions:  DirectionFigures[]
  bands:       OperationBand[]
  supply:      SupplyFigures
  departures:  DepartureTables
}

export interface OperatorFigures {
  operator:    string
  vehicleType: string
  fleet:       number
  trips:       number
  km:          number
}

export interface LineReportData {
  title:       string
  scope:       string
  dayType:     string
  plan:        string | null
  status:      'DRAFT' | 'ACTIVE' | 'SUPERSEDED'
  validFrom:   Date | null
  validTo:     Date | null
  fleet:       number
  km:          number
  idleKm:      number
  start:       number
  end:         number
  lines:       LineFigures[]
  operators:   OperatorFigures[]
}

interface PlanTrip extends BandTrip, ScheduledTrip {
  lineId:      string
  destination: string
  operator:    string
  vehicleType: VehicleTypeValue
}

const DIRECTIONS: BandDirection[] = ['OUTBOUND', 'INBOUND', 'CIRCULAR']
const sum    = <T>(items: T[], value: (item: T) => number) => items.reduce((total, item) => total + value(item), 0)
const carsOf = (trips: PlanTrip[]) => new Set(trips.map(t => t.carId)).size

// the terminals most of the direction's trips run between — a line may have route variants
function mainRoute(trips: PlanTrip[]): PlanTrip {
  const key    = (t: PlanTrip) => `${t.origin}|${t.destination}`
  const counts = new Map<string, number>()
  for (const t of trips) counts.set(key(t), (counts.get(key(t)) ?? 0) + 1)
  return trips.reduce((best, t) => (counts.get(key(t))! > counts.get(key(best))! ? t : best))
}

// null when neither the line nor its variants run in the plan
export async function loadLineReport(
  prisma:        PrismaService,
  loadHourly:    (vehiclePlanId: string, lineId: string) => Promise<HourlySeries>,
  vehiclePlanId: string,
  lineId:        string,
): Promise<LineReportData | null> {
  const db = prisma as any
  const [plan, family] = await Promise.all([
    db.vehiclePlan.findUnique({
      where:  { id: vehiclePlanId },
      select: { description: true, status: true, scopeId: true, validFrom: true, validTo: true, scope: { select: { name: true } }, dayType: { select: { name: true } } },
    }),
    resolveLineFamily(prisma, lineId),
  ])
  if (!plan) throw new NotFoundException('VehiclePlan not found')

  const familyIds = family.map(l => l.id)
  const [blocks, planLines, lines, scopeOperators] = await Promise.all([
    db.vehicleBlock.findMany({
      where:  { vehiclePlanId, blockTrips: { some: { trip: { route: { lineId: { in: familyIds } } } } } },
      select: {
        id: true, vehicleType: true, branchId: true, branch: { select: { name: true } },
        blockTrips: {
          where:  { trip: { route: { lineId: { in: familyIds } } } },
          select: { trip: { select: { departureMinutes: true, arrivalMinutes: true, stopPattern: true, markings: true, route: { select: {
            id: true, name: true, lineId: true, direction: true, originLocality: { select: { name: true } }, destinationLocality: { select: { name: true } },
          } } } } },
        },
      },
    }),
    db.vehiclePlanLine.findMany({
      where:  { vehiclePlanId, lineId: { in: familyIds } },
      select: { lineId: true, summary: true, isDrifted: true, lineSchedule: { select: { approvalRef: true } } },
    }),
    db.transitLine.findMany({ where: { id: { in: familyIds } }, select: { id: true, metrics: true } }),
    db.scopeOperator.findMany({ where: { scopeId: plan.scopeId }, select: { branchId: true, abbr: true } }),
  ])

  const abbrOf = new Map<string, string>(scopeOperators.map((o: any) => [o.branchId, o.abbr]))
  const trips: PlanTrip[] = blocks.flatMap((b: any) => b.blockTrips.map(({ trip }: any) => ({
    carId:            b.id,
    lineId:           trip.route.lineId,
    direction:        trip.route.direction,
    departureMinutes: trip.departureMinutes,
    arrivalMinutes:   trip.arrivalMinutes,
    stopPattern:      trip.stopPattern,
    markings:         trip.markings,
    routeId:          trip.route.id,
    routeName:        trip.route.name,
    origin:           trip.route.originLocality.name,
    destination:      trip.route.destinationLocality.name,
    operator:         abbrOf.get(b.branchId) ?? b.branch?.name ?? 'Sem operadora',
    vehicleType:      b.vehicleType,
  })))
  if (trips.length === 0) return null

  const extensionOf = new Map<string, Partial<Record<BandDirection, number>>>(lines.map((l: any) => [l.id, l.metrics?.extensionKm ?? {}]))
  const tripKm      = (t: PlanTrip) => extensionOf.get(t.lineId)?.[t.direction] ?? 0
  const planLineOf  = new Map<string, any>(planLines.map((l: any) => [l.lineId, l]))

  const running = family.filter(l => trips.some(t => t.lineId === l.id))
  const supplies = await Promise.all(running.map(async l =>
    toSupplyFigures(await loadHourly(vehiclePlanId, l.id), Math.min(...trips.filter(t => t.lineId === l.id).map(t => t.departureMinutes)))))
  const figures = running.map((line, i): LineFigures => {
    const supply   = supplies[i]
    const own      = trips.filter(t => t.lineId === line.id)
    const planLine = planLineOf.get(line.id)
    const summary  = planLine?.summary as VehiclePlanLineSummary | null | undefined
    return {
      code:        line.code,
      name:        line.name,
      approvalRef: planLine?.lineSchedule?.approvalRef ?? null,
      osoPending:  !planLine?.lineSchedule || planLine.isDrifted,
      fleet:       carsOf(own),
      vehicles:    [...new Set(own.map(t => t.vehicleType))]
        .map(type => ({ type: VEHICLE_TYPE_LABELS[type], fleet: carsOf(own.filter(t => t.vehicleType === type)) }))
        .sort((a, b) => b.fleet - a.fleet || a.type.localeCompare(b.type)),
      km:          sum(own, tripKm),
      oneWay:      isOneWayService(own),
      occupancy:   supply.occupancy,
      avgSpeed:    summary?.avgSpeed || null,
      directions:  DIRECTIONS.flatMap(direction => {
        const way = own.filter(t => t.direction === direction)
        if (way.length === 0) return []
        const route      = mainRoute(way)
        const departures = way.map(t => t.departureMinutes)
        const durations  = way.map(t => t.arrivalMinutes - t.departureMinutes)
        return [{
          direction,
          origin:      route.origin,
          destination: route.destination,
          extensionKm: extensionOf.get(line.id)?.[direction] ?? null,
          trips:       way.length,
          first:       Math.min(...departures),
          last:        Math.max(...departures),
          minMinutes:  Math.min(...durations),
          maxMinutes:  Math.max(...durations),
          km:          sum(way, tripKm),
        }]
      }),
      bands: buildOperationBands(own),
      supply,
      departures: buildDepartureTables(own),
    }
  })

  const byOperator = new Map<string, PlanTrip[]>()
  for (const t of trips) {
    const key = `${t.operator}|${t.vehicleType}`
    byOperator.set(key, [...(byOperator.get(key) ?? []), t])
  }

  return {
    title:     `${running[0].code}  ${running[0].name}`,
    scope:     plan.scope.name,
    dayType:   plan.dayType.name,
    plan:      plan.description,
    status:    plan.status,
    validFrom: plan.validFrom,
    validTo:   plan.validTo,
    fleet:     carsOf(trips),
    km:        sum(trips, tripKm),
    idleKm:    sum(running, l => planLineOf.get(l.id)?.summary?.idleKm ?? 0),
    start:     Math.min(...trips.map(t => t.departureMinutes)),
    end:       Math.max(...trips.map(t => t.arrivalMinutes)),
    lines:     figures,
    operators: [...byOperator.values()]
      .map(own => ({ operator: own[0].operator, vehicleType: VEHICLE_TYPE_LABELS[own[0].vehicleType], fleet: carsOf(own), trips: own.length, km: sum(own, tripKm) }))
      .sort((a, b) => b.fleet - a.fleet),
  }
}
