import { BadRequestException, NotFoundException } from '@nestjs/common'
import { depotConfigSchema, lineVehicleTypesSchema, resolveCycleWindow, cycleWindowsFor, type LineMetrics, type PlanningSettings, type VehicleTypeValue } from '@nyx/schemas'
import { PrismaService } from '../../../../prisma/prisma.service'
import type { TransitGeneralConfigService } from '../../settings/transit-general-config.service'
import { controlledBlocks, uncontrolledBranchIds } from '../controlled-operators'
import { buildAggregateFromPersisted } from '../vehicle-plan/scoring/block-aggregate'
import { operatorShares } from '../vehicle-plan/scoring/plan-scoring.calc'
import { DEADRUN_GAP, summarizeBlocks, type LockedBlock, type Rows, type SeedBlock, type SolverDepot, type SolverTrip, type VehicleSolverInput } from './vehicle-solver.calc'
import type { VehicleSolverParams, VehicleSolverSummary } from './vehicle-solver.types'

// a stop this long is an interval (only where the vehicle may stand) when no default interval
// type (or no min on it) is configured
// (or no max on it) is configured
const DEFAULT_STAND_THRESHOLD = 120

// Everything the vehicle solver needs for one plan, in a few queries: its trips (with their
// line's vehicle types and whether the vehicle may stand at their ends), its blocks (locked ones fixed, the rest
// the starting point with start: current), the matrix, the depots and the Scope's operators/shares.
// Also the plan as it is, summarized the way a proposal is (`baseline`).
export async function loadVehicleSolverInput(
  prisma:        PrismaService,
  generalConfig: TransitGeneralConfigService,
  planId:        string,
  // the plan's settings (reported) and the ones the search optimizes (reweighted by direction)
  reportSettings: PlanningSettings,
  settings:       PlanningSettings,
  params:         VehicleSolverParams,
  // one line's departures not saved yet (loading an OSO): they're the trips, the plan's blocks
  // without that line stay as they are (locked) and the ones with it are left out — they go away
  only?:          { lineId: string; trips: LineTripDraft[] },
): Promise<{ input: VehicleSolverInput; baseline: VehicleSolverSummary }> {
  const plan = await prisma.vehiclePlan.findUnique({
    where:  { id: planId },
    select: { scope: { select: { operators: { where: { isControlled: true }, select: { branchId: true, share: true } } } }, dayType: { select: { code: true } }, baseDayType: { select: { code: true } } },
  })
  if (!plan) throw new NotFoundException('VehiclePlan not found')

  // the uncontrolled companies' vehicles and their trips aren't the solver's: not in its input at all
  const [general, uncontrolled] = await Promise.all([generalConfig.get(), uncontrolledBranchIds(prisma, planId)])
  const lineSelect = { select: { code: true, metrics: true, vehicleTypes: true, parentLineId: true } } as const
  const [tripRows, blockRows, matrixRows, depotRows, standRows, noLineChangeRows, intervalType, operatorRows] = await Promise.all([
    only ? draftTrips(prisma, only.lineId, only.trips, lineSelect) : prisma.transitTrip.findMany({
      where:  { vehiclePlanId: planId, ...(uncontrolled.length ? { blockTrips: { none: { vehicleBlock: { branchId: { in: uncontrolled } } } } } : {}) },
      select: {
        id: true, departureMinutes: true, arrivalMinutes: true, requiredVehicleType: true,
        routeId: true, bundleId: true,
        route: { select: { lineId: true, originLocalityId: true, destinationLocalityId: true, direction: true, homeDepotId: true, line: lineSelect } },
      },
    }),
    prisma.vehicleBlock.findMany({
      where:  { vehiclePlanId: planId, ...controlledBlocks(uncontrolled) },
      select: {
        depotId: true, branchId: true, vehicleType: true, constraints: true, hasIssues: true,
        blockTrips: {
          orderBy: { sequence: 'asc' },
          select: {
            tripId: true,
            trip: {
              select: {
                departureMinutes: true, arrivalMinutes: true,
                route: { select: { lineId: true, originLocalityId: true, destinationLocalityId: true, direction: true, homeDepotId: true, line: lineSelect } },
              },
            },
          },
        },
        blockDeadruns:  { select: { type: true, originLocalityId: true, destinationLocalityId: true, departureMinutes: true, arrivalMinutes: true, bundleId: true } },
        blockIntervals: { select: { intervalTypeId: true, departureMinutes: true, arrivalMinutes: true, bundleId: true } },
      },
    }),
    prisma.travelTimeMatrix.findMany({ select: { originId: true, destinationId: true, baseMinutes: true, speedRatio: true, distanceKm: true } }),
    prisma.transitLocality.findMany({ where: { isDepot: true }, select: { id: true, depot: true } }),
    prisma.routeLocality.findMany({ where: { allowsVehicleStand: true, localityId: { not: null } }, select: { routeId: true, localityId: true, allowsMealBreak: true } }),
    prisma.routeLocality.findMany({ where: { allowsLineChange: false, localityId: { not: null } }, select: { routeId: true, localityId: true } }),
    general.defaultIntervalTypeId
      ? prisma.intervalType.findUnique({ where: { id: general.defaultIntervalTypeId }, select: { minMinutes: true, maxMinutes: true } })
      : Promise.resolve(null),
    settings.restrictToBranchLines
      ? prisma.lineOperator.findMany({ where: { line: { planLines: { some: { vehiclePlanId: planId } } } }, select: { lineId: true, branchId: true } })
      : Promise.resolve(null),
  ])
  if (!tripRows.length) throw new BadRequestException('O planejamento não tem viagens')

  const matrix: VehicleSolverInput['matrix'] = {}
  const matrixKm: Record<string, number> = {}
  for (const m of matrixRows) {
    const key = `${m.originId}:${m.destinationId}`
    // rounded as the plan editor builds its deadruns (block-mutation.utils) and the plan's issues
    // check them (DEADRUN_TOO_SHORT) — what the screen accepts, the solver accepts
    matrix[key]   = { minutes: Math.round(m.baseMinutes * m.speedRatio), km: m.distanceKm }
    matrixKm[key] = m.distanceKm
  }

  const depots: SolverDepot[] = depotRows.map(d => {
    const cfg = depotConfigSchema.safeParse(d.depot ?? {})
    return { id: d.id, operators: cfg.success ? cfg.data.operators : [], capacity: cfg.success ? cfg.data.capacity : [] }
  })

  const withTrips = blockRows.filter(b => b.blockTrips.length > 0)
  const aggregateOf = (b: (typeof blockRows)[number]) => buildAggregateFromPersisted({
    vehicleType: b.vehicleType, branchId: b.branchId, depotId: b.depotId,
    blockTrips: b.blockTrips, blockDeadruns: b.blockDeadruns, blockIntervals: b.blockIntervals,
  }, matrixKm)
  const isLocked = (b: (typeof blockRows)[number]) => only
    ? !b.blockTrips.some(bt => bt.trip.route.lineId === only.lineId)
    : !!(b.constraints as { locked?: boolean } | null)?.locked

  const locked: LockedBlock[] = withTrips.filter(isLocked).map(b => ({
    depotId: b.depotId, branchId: b.branchId, vehicleType: b.vehicleType, hasIssues: b.hasIssues, aggregate: aggregateOf(b),
  }))
  const lockedTripIds = new Set(only ? [] : withTrips.filter(isLocked).flatMap(b => b.blockTrips.map(bt => bt.tripId)))
  const seed: SeedBlock[] = params.start === 'scratch' ? [] : withTrips.filter(b => !isLocked(b)).map(b => ({
    depotId: b.depotId, branchId: b.branchId, vehicleType: b.vehicleType, tripIds: b.blockTrips.map(bt => bt.tripId),
  }))

  const standPoints = new Set(standRows.map(r => `${r.routeId}:${r.localityId}`))
  // where the crew may leave the vehicle: such a point of the route, or a depot (vehicleStandRule)
  const leavePoints = new Set(standRows.filter(r => r.allowsMealBreak).map(r => `${r.routeId}:${r.localityId}`))
  const depotIds    = new Set(depots.map(d => d.id))
  const mayLeave    = (routeId: string, localityId: string) => depotIds.has(localityId) || leavePoints.has(`${routeId}:${localityId}`)
  const noLineChange = new Set(noLineChangeRows.map(r => `${r.routeId}:${r.localityId}`))
  const free: SolverTrip[] = tripRows.filter(t => !lockedTripIds.has(t.id)).map(t => {
    const vt = lineVehicleTypesSchema.safeParse(t.route.line.vehicleTypes ?? {})
    const lineTypes = vt.success ? vt.data : { allowed: [], preferred: null }
    return {
      id: t.id, lineId: t.route.lineId, lineCode: t.route.line.code, origin: t.route.originLocalityId, dest: t.route.destinationLocalityId,
      dep: t.departureMinutes, arr: t.arrivalMinutes, direction: t.route.direction, line: t.route.line,
      homeDepot: t.route.homeDepotId,
      allowed:   t.requiredVehicleType ? [t.requiredVehicleType] : lineTypes.allowed.length ? lineTypes.allowed : null,
      preferred: lineTypes.preferred,
      standAtOrigin: standPoints.has(`${t.routeId}:${t.route.originLocalityId}`),
      standAtDest:   standPoints.has(`${t.routeId}:${t.route.destinationLocalityId}`),
      leaveAtOrigin: mayLeave(t.routeId, t.route.originLocalityId),
      leaveAtDest:   mayLeave(t.routeId, t.route.destinationLocalityId),
      lineChangeAtDest: !noLineChange.has(`${t.routeId}:${t.route.destinationLocalityId}`),
    }
  })
  const trips = bundleUnits(free, tripRows, withTrips, lockedTripIds, matrix)
  // the turnaround the line's cycle registers after each trip (a group: its last one) — only a
  // window of the trip's own direction (resolveCycleWindow would fall back to the outbound's)
  const turnaround: Record<string, number> = {}
  for (const t of trips) {
    const last = t.bundle?.trips[t.bundle.trips.length - 1] ?? t
    const metrics = last.line.metrics as LineMetrics | null
    // a special plan reads its base day type's cycle when the line has none of its own
    const dayTypes = [plan.dayType.code, plan.baseDayType?.code]
    const byDir = cycleWindowsFor(metrics, dayTypes) as Record<string, unknown> | undefined
    if (!byDir?.[last.direction]) continue
    const w = resolveCycleWindow(metrics, dayTypes, last.direction, last.dep)
    if (w) turnaround[t.id] = w.intervalMinutes
  }

  const shares = operatorShares(plan.scope.operators)
  const planTrips = tripRows.map(t => ({ departureMinutes: t.departureMinutes, arrivalMinutes: t.arrivalMinutes }))
  const input: VehicleSolverInput = {
    settings, reportSettings, trips, locked, seed, start: params.start, planTrips, matrix, depots,
    // the search always runs from the plan's blocks: stopping early is for a construction only
    stopAfter:  params.start === 'scratch' ? params.stopAfter : 'optimize',
    sameLocalityMaxKm: general.sameLocalityMaxKm,
    lineFamily: Object.fromEntries(tripRows.map(t => [t.route.lineId, t.route.line.parentLineId ?? t.route.lineId])),
    operators: plan.scope.operators.map(o => o.branchId),
    shares,
    interval:        intervalType ? { min: intervalType.minMinutes ?? 0, max: intervalType.maxMinutes ?? Infinity } : null,
    standThreshold:  intervalType?.minMinutes ?? DEFAULT_STAND_THRESHOLD,
    maxStandMinutes: intervalType?.maxMinutes ?? null,
    lineOperators:   operatorRows ? groupLineOperators(operatorRows) : null,
    turnaround,
    ...(only?.trips.some(t => t.maxShrink) ? { shrink: Object.fromEntries(only.trips.map(t => [t.tempId, t.maxShrink ?? 0])) } : {}),
    ...(only?.trips.some(t => t.minLayover) ? { layoverAfter: Object.fromEntries(only.trips.map(t => [t.tempId, t.minLayover ?? 0])) } : {}),
  }

  const baseline = summarizeBlocks(reportSettings, planTrips, shares, withTrips.map(b => ({
    depotId: b.depotId, branchId: b.branchId, vehicleType: b.vehicleType, hasIssues: b.hasIssues, aggregate: aggregateOf(b),
  })))
  return { input, baseline }
}

// a departure of an OSO being loaded, or a trip of a line being redistributed, its arrival already
// worked out (tempId: the screen's). minLayover: the line's own turnaround after it (its cycle
// window's interval); maxShrink: Redistribuir — the most its arrival may be pulled in
export interface LineTripDraft {
  tempId: string; routeId: string; departureMinutes: number; arrivalMinutes: number; requiredVehicleType?: VehicleTypeValue | null
  minLayover?: number; maxShrink?: number
}

// the drafts in the shape of the plan's trips (no trip group)
async function draftTrips<S>(prisma: PrismaService, lineId: string, drafts: LineTripDraft[], lineSelect: S) {
  const routes = await prisma.transitRoute.findMany({
    where:  { id: { in: [...new Set(drafts.map(d => d.routeId))] }, lineId },
    select: { id: true, lineId: true, originLocalityId: true, destinationLocalityId: true, direction: true, homeDepotId: true, line: lineSelect as { select: { code: true; metrics: true; vehicleTypes: true; parentLineId: true } } },
  })
  const byId = new Map(routes.map(r => [r.id, r]))
  if (drafts.some(d => !byId.has(d.routeId))) throw new BadRequestException('Partida com rota de outra linha')
  return drafts.map(d => {
    const { id: _id, ...route } = byId.get(d.routeId)!
    return { id: d.tempId, departureMinutes: d.departureMinutes, arrivalMinutes: d.arrivalMinutes, requiredVehicleType: d.requiredVehicleType ?? null, routeId: d.routeId, bundleId: null as string | null, route }
  })
}

function groupLineOperators(rows: { lineId: string; branchId: string }[]): Map<string, string[]> {
  const map = new Map<string, string[]>()
  for (const r of rows) map.set(r.lineId, [...(map.get(r.lineId) ?? []), r.branchId])
  return map
}

const clock = (m: number) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`

type RowOf<T> = Omit<T, 'bundleId'> & { bundleId?: string | null }

// Each trip group (bundleId) becomes one unit (SolverTrip.bundle). Its rows — the deadruns and
// intervals grouped with it, plus whatever sits between its first departure and last arrival
// (groups made before deadruns/intervals could be members) — come from the block that holds the
// whole group, as they are; a group not yet together gets just the displacements its trips need.
// A group of one trip and nothing else is a plain trip.
function bundleUnits(
  free:      SolverTrip[],
  tripRows:  { id: string; bundleId: string | null; departureMinutes: number }[],
  blocks:    { blockTrips: { tripId: string }[]; blockDeadruns: RowOf<Rows['deadruns'][number]>[]; blockIntervals: RowOf<Rows['intervals'][number]>[] }[],
  locked:    Set<string>,
  matrix:    VehicleSolverInput['matrix'],
): SolverTrip[] {
  const members = new Map<string, string[]>()
  for (const t of tripRows) if (t.bundleId) members.set(t.bundleId, [...(members.get(t.bundleId) ?? []), t.id])
  const byId = new Map(free.map(t => [t.id, t]))
  const grouped = new Set<string>()
  const units: SolverTrip[] = []

  for (const [bundleId, ids] of members) {
    const trips = ids.map(id => byId.get(id)).filter((t): t is SolverTrip => !!t).sort((a, b) => a.dep - b.dep)
    if (trips.length === 0) continue
    if (trips.length !== ids.length) {
      // part of it in a locked block: only a locked block holding the whole group keeps it whole
      const start = Math.min(...tripRows.filter(t => ids.includes(t.id)).map(t => t.departureMinutes))
      throw new BadRequestException(`Grupo de viagens das ${clock(start)} dividido entre um carro travado e outro — trave ou destrave o grupo inteiro`)
    }
    const last = trips[trips.length - 1]

    let allowed: VehicleTypeValue[] | null = null
    for (const t of trips) if (t.allowed) allowed = allowed ? t.allowed.filter(v => allowed!.includes(v)) : [...t.allowed]
    if (allowed && !allowed.length) throw new BadRequestException(`Grupo de viagens das ${clock(trips[0].dep)}: as viagens não têm um tipo de veículo em comum`)

    const home = blocks.find(b => ids.every(id => b.blockTrips.some(bt => bt.tripId === id)))
    const own = (r: { bundleId?: string | null; departureMinutes: number; arrivalMinutes: number }) =>
      r.bundleId === bundleId || (r.departureMinutes >= trips[0].dep && r.arrivalMinutes <= last.arr)
    const rows: Rows = home
      ? {
          deadruns:  home.blockDeadruns.filter(own).map(d => ({ ...d, bundleId })),
          intervals: home.blockIntervals.filter(own).map(i => ({ ...i, bundleId })),
        }
      : { deadruns: displacements(trips, matrix).map(d => ({ ...d, bundleId })), intervals: [] }
    if (trips.length < 2 && rows.deadruns.length + rows.intervals.length === 0) continue
    const fromDepot = rows.deadruns.find(d => d.type === 'ACCESS' && d.arrivalMinutes <= trips[0].dep)?.originLocalityId
    const toDepot   = rows.deadruns.find(d => d.type === 'RETURN' && d.departureMinutes >= last.arr)?.destinationLocalityId

    units.push({
      ...trips[0],
      id:        `bundle:${trips[0].id}`,
      dest:      last.dest,
      arr:       last.arr,
      allowed,
      preferred: trips.find(t => t.preferred)?.preferred ?? null,
      standAtDest: last.standAtDest,
      leaveAtDest: last.leaveAtDest,
      lineChangeAtDest: last.lineChangeAtDest,
      bundle: {
        trips: trips.map(t => ({ id: t.id, lineId: t.lineId, lineCode: t.lineCode, origin: t.origin, dest: t.dest, dep: t.dep, arr: t.arr, direction: t.direction, line: t.line, homeDepot: t.homeDepot })),
        rows, fromDepot, toDepot,
      },
    })
    for (const t of trips) grouped.add(t.id)
  }
  return [...free.filter(t => !grouped.has(t.id)), ...units]
}

// right after each trip that ends elsewhere than where the next one starts
function displacements(trips: SolverTrip[], matrix: VehicleSolverInput['matrix']): Rows['deadruns'] {
  const out: Rows['deadruns'] = []
  for (let i = 1; i < trips.length; i++) {
    const prev = trips[i - 1], cur = trips[i]
    const e = prev.dest !== cur.origin ? matrix[`${prev.dest}:${cur.origin}`] : null
    if (!e) continue
    out.push({
      type: 'DISPLACEMENT', originLocalityId: prev.dest, destinationLocalityId: cur.origin,
      departureMinutes: prev.arr + DEADRUN_GAP, arrivalMinutes: Math.min(prev.arr + DEADRUN_GAP + e.minutes, cur.dep - DEADRUN_GAP),
    })
  }
  return out
}
