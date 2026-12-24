import { Injectable, NotFoundException } from '@nestjs/common'
import {
  buildGoalContext, lineVehicleCapacity,
  type GoalContext, type GoalBlockInput, type GoalLineInput, type LineGenMetrics, type LineVehicleTypes, type Direction,
} from '@nyx/schemas'
import { PrismaService } from '../../../../../prisma/prisma.service'
import { VehiclePlanService } from '../vehicle-plan.service'

export interface LoadedGoalContext {
  context:    GoalContext
  lineInputs: GoalLineInput[]
  // the plan's own day type
  planCode:   string
  // a special plan's base day type
  baseCode:   string | null
  // each plan line's base line (parentLineId) — null: a base line
  parentOf:   Record<string, string | null>
}

// Builds the goal analysis context from a plan — its blocks, its lines' metrics and the planning
// settings. Shared by the goal planning and the adherence.
@Injectable()
export class GoalContextLoader {
  constructor(
    private readonly prisma: PrismaService,
    private readonly plans:  VehiclePlanService,
  ) {}

  async load(planId: string, splits: number[] = []): Promise<LoadedGoalContext> {
    const [plan, blocks, { settings }] = await Promise.all([
      this.prisma.vehiclePlan.findUnique({
        where:  { id: planId },
        select: {
          dayTypeId:     true,
          baseDayTypeId: true,
          dayType:       { select: { code: true } },
          baseDayType:   { select: { code: true } },
          lines: { select: { lineId: true, isDrifted: true, line: { select: { code: true, metrics: true, vehicleTypes: true, parentLineId: true } } } },
        },
      }),
      this.prisma.vehicleBlock.findMany({
        where:  { vehiclePlanId: planId },
        select: {
          id: true, branchId: true, constraints: true,
          blockTrips: { select: { trip: { select: {
            departureMinutes: true, arrivalMinutes: true, bundleId: true,
            route: { select: { lineId: true, direction: true } },
          } } } },
        },
      }),
      this.plans.resolveSettings(planId),
    ])
    if (!plan) throw new NotFoundException('VehiclePlan not found')

    const lineIds = plan.lines.map(l => l.lineId)
    const dayTypeIds = [plan.dayTypeId, ...(plan.baseDayTypeId ? [plan.baseDayTypeId] : [])]
    const [requirements, routes] = await Promise.all([
      this.prisma.lineServiceRequirement.findMany({
        where:  { lineId: { in: lineIds }, dayTypeId: { in: dayTypeIds } },
        select: { lineId: true, dayTypeId: true, direction: true, label: true, earliestMinutes: true, latestMinutes: true },
      }),
      this.prisma.transitRoute.findMany({
        where:  { lineId: { in: lineIds }, isActive: true },
        select: { lineId: true, direction: true, isPrimary: true, originLocalityId: true, destinationLocalityId: true },
      }),
    ])
    // km per direction: the line's registered extension, else the matrix distance of its primary route
    // (the same fallback as the line summary)
    const primary = new Map<string, (typeof routes)[number]>()
    for (const r of routes) {
      const key = `${r.lineId}:${r.direction}`
      const cur = primary.get(key)
      if (!cur || (r.isPrimary && !cur.isPrimary)) primary.set(key, r)
    }
    const pairs = [...primary.values()].map(r => ({ originId: r.originLocalityId, destinationId: r.destinationLocalityId }))
    const distances = pairs.length > 0
      ? await this.prisma.travelTimeMatrix.findMany({ where: { OR: pairs }, select: { originId: true, destinationId: true, distanceKm: true } })
      : []
    const distanceOf = new Map(distances.map(d => [`${d.originId}:${d.destinationId}`, d.distanceKm]))
    const kmByDirection = (lineId: string, metrics: { extensionKm?: Record<string, number> } | null) => {
      const out: Partial<Record<Direction, number>> = {}
      for (const dir of ['OUTBOUND', 'INBOUND', 'CIRCULAR'] as Direction[]) {
        const r  = primary.get(`${lineId}:${dir}`)
        const km = metrics?.extensionKm?.[dir] ?? (r ? distanceOf.get(`${r.originLocalityId}:${r.destinationLocalityId}`) : undefined)
        if (km != null) out[dir] = km
      }
      return out
    }

    const lockedTrips  = new Map<string, number>()
    const bundledTrips = new Map<string, number>()
    const blockInputs: GoalBlockInput[] = blocks.map(b => {
      const locked = !!(b.constraints as { locked?: boolean } | null)?.locked
      return {
        id:       b.id,
        branchId: b.branchId,
        trips:    b.blockTrips.map(({ trip }) => {
          const lineId = trip.route.lineId
          if (locked)        lockedTrips.set(lineId, (lockedTrips.get(lineId) ?? 0) + 1)
          if (trip.bundleId) bundledTrips.set(lineId, (bundledTrips.get(lineId) ?? 0) + 1)
          return { lineId, direction: trip.route.direction, departureMinutes: trip.departureMinutes, arrivalMinutes: trip.arrivalMinutes }
        }),
      }
    })

    const planCode = plan.dayType.code
    const baseCode = plan.baseDayType?.code ?? null

    const lineInputs: GoalLineInput[] = plan.lines.map(pl => {
      const metrics = pl.line.metrics as LineGenMetrics | null
      // a special plan reads its base day type's data while the line has none of its own
      const hasOwn = !!(metrics?.windows?.[planCode] || metrics?.demand?.[planCode])
      const useBase = !hasOwn && !!baseCode
      const dayTypeCode = useBase && baseCode ? baseCode : planCode
      const reqDayTypeId = useBase ? plan.baseDayTypeId : plan.dayTypeId
      return {
        lineId:       pl.lineId,
        code:         pl.line.code,
        metrics,
        dayTypeCode,
        capacity:     lineVehicleCapacity(settings.vehicleCapacity, (pl.line.vehicleTypes as LineVehicleTypes | null)?.preferred),
        requirements: requirements
          .filter(r => r.lineId === pl.lineId && r.dayTypeId === reqDayTypeId)
          .map(r => ({ label: r.label, direction: r.direction, earliestMinutes: r.earliestMinutes, latestMinutes: r.latestMinutes })),
        lockedTrips:  lockedTrips.get(pl.lineId) ?? 0,
        bundledTrips: bundledTrips.get(pl.lineId) ?? 0,
        isDrifted:    pl.isDrifted,
        kmByDirection: kmByDirection(pl.lineId, pl.line.metrics as { extensionKm?: Record<string, number> } | null),
      }
    })

    const context = buildGoalContext(blockInputs, lineInputs, { demandMatch: settings.line.demandMatch, maxGap: settings.line.maxGap }, splits)
    const parentOf = Object.fromEntries(plan.lines.map(l => [l.lineId, l.line.parentLineId]))
    return { context, lineInputs, planCode, baseCode, parentOf }
  }
}
