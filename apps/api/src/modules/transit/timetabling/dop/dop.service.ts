import { Injectable } from '@nestjs/common'
import type { VehiclePlanLineSummary, VehiclePlanSummary, VehicleBlockSummary, DopPeriodSummary, DopLineDayTypeBreakdown, DopBranchBreakdown } from '@nyx/schemas'
import { dopSchema } from '@nyx/schemas'
import { PrismaService } from '../../../../prisma/prisma.service'
import { resourceRegistry } from '../../../../core/resource-registry'
import { DayTypeService } from '../day-type/day-type.service'
import { isUncontrolled } from '../controlled-operators'
import { periodDates, findActivePlan, findPlanGaps, formatDay } from './dop-resolution'

// DOP has no Prisma model and no CRUD — computed on-the-fly from whatever VehiclePlan is
// ACTIVE and in vigência for each (line, day) of the requested period (no snapshot:
// reopening a past month after editing a plan may change its numbers). Registers itself into resourceRegistry the
// same way BaseSettingsService does (base-settings.service.ts:38-39), without
// extending it — there's no get()/put() against a Settings row here, just a report.
@Injectable()
export class DopService {
  constructor(
    private readonly prisma:        PrismaService,
    private readonly dayTypeService: DayTypeService,
  ) {
    resourceRegistry.push({ domain: 'transit', resource: 'dop', schema: dopSchema })
  }

  // branchId: only that operator's share — its blocks' km, trips and vehicles on each line.
  // Without it, every operator but the uncontrolled companies (ScopeOperator.isControlled off)
  async getPeriodSummary(scopeId: string, from: Date, to: Date, branchId?: string): Promise<DopPeriodSummary> {
    const db = this.prisma as any

    const [lines, activePlans, calendar, scopeOperators] = await Promise.all([
      db.transitLine.findMany({
        where:   { scopeId, isActive: true },
        select:  { id: true, code: true, name: true },
        orderBy: { code: 'asc' },
      }),
      db.vehiclePlan.findMany({
        where:  { scopeId, status: { in: ['ACTIVE', 'SUPERSEDED'] } },
        select: {
          id:        true,
          dayTypeId: true,
          baseDayTypeId: true,
          validFrom: true,
          validTo:   true,
          summary:   true,
          lines:     { select: { lineId: true, summary: true } },
          blocks:    { select: { branchId: true, summary: true } },
        },
      }),
      this.dayTypeService.getCalendarComposition(from, to, scopeId),
      db.scopeOperator.findMany({ where: { scopeId }, select: { branchId: true, isControlled: true, branch: { select: { name: true } } } }),
    ])

    const branchNameById = new Map<string, string>(scopeOperators.map((so: any) => [so.branchId, so.branch.name]))

    const uncontrolled: string[] = scopeOperators.filter((so: any) => !so.isControlled).map((so: any) => so.branchId)
    const counts = (b: { branchId: string | null }) => branchId ? b.branchId === branchId : !isUncontrolled(uncontrolled, b)

    const lineIds        = lines.map((l: any) => l.id)
    const resolveDayType = await this.dayTypeService.buildDayTypeResolver(from, to, lineIds)

    const dates = periodDates(from, to)

    const branchAcc = new Map<string, { branchId: string | null; kmProdutiva: number; kmOciosa: number }>()
    // day → the plans in force on it (any line), for the Scope-level fleet and hours
    const plansByDay = new Map<string, Set<any>>()

    const lineSummaries = lines.map((line: any) => {
      const byDayType = new Map<string, DopLineDayTypeBreakdown>()
      let tripsMes = 0, kmProdutivaMes = 0, kmOciosaMes = 0
      // a summary per day type — the snapshot values come from the predominant one
      const snapshotByDayType = new Map<string, VehiclePlanLineSummary>()
      const coveredDays       = new Map<string, number>()
      const partialDayTypes   = new Set<string>()

      for (const date of dates) {
        const dayType = resolveDayType(date, line.id)
        const plan    = findActivePlan<any>(activePlans, dayType.id, line.id, date)
        const summary = (plan?.lines.find((l: any) => l.lineId === line.id)?.summary as VehiclePlanLineSummary | undefined) ?? null
        if (plan) {
          const day = formatDay(date)
          if (!plansByDay.has(day)) plansByDay.set(day, new Set())
          plansByDay.get(day)!.add(plan)
        }

        let entry = byDayType.get(dayType.id)
        if (!entry) {
          entry = { dayTypeId: dayType.id, dayTypeCode: dayType.code, dayTypeName: dayType.name, days: 0, fleet: null, trips: 0, kmProdutiva: 0, kmOciosa: 0 }
          byDayType.set(dayType.id, entry)
        }
        entry.days++

        // with a branch filter, or a line shared with an uncontrolled company, only the part of the
        // operators that count — none of it theirs: the line isn't there
        const partial = !!branchId || (summary?.byBranch ?? []).some(b => !counts(b))
        const shares  = partial ? (summary?.byBranch ?? []).filter(counts) : []
        if (summary && (!partial || shares.length)) {
          // idleKm is new (this same change) — a plan generated before it exists
          // still has a JSON summary without the field, so it needs a fallback;
          // the other fields here have always been part of the shape.
          // byBranch trips/fleet are newer still — missing until the plan is recalculated.
          const fleet  = partial ? shares.reduce((n, s) => n + (s.fleet ?? 0), 0) : summary.fleetSize
          const trips  = partial ? shares.reduce((n, s) => n + (s.trips ?? 0), 0) : summary.dailyTrips
          const km     = partial ? shares.reduce((n, s) => n + s.kmProdutiva, 0) : summary.dailyKm
          const idleKm = partial ? shares.reduce((n, s) => n + s.kmOciosa, 0) : summary.idleKm ?? 0
          // the line's vehicles at the plan's peak minute, each vehicle on one line only — the
          // lines then sum to the peak; the per-line count above until the plan is recalculated
          const ps     = plan.summary as VehiclePlanSummary | null
          const atPeak = branchId ? ps?.peakFleetByBranch?.find(b => b.branchId === branchId)?.byLine : ps?.peakFleetByLine
          entry.fleet     = atPeak ? (atPeak.find(x => x.lineId === line.id)?.fleet ?? 0) : fleet
          entry.trips     += trips
          entry.kmProdutiva += km
          entry.kmOciosa    += idleKm
          tripsMes          += trips
          kmProdutivaMes    += km
          kmOciosaMes       += idleKm
          snapshotByDayType.set(dayType.id, summary)
          if (partial) partialDayTypes.add(dayType.id)
          coveredDays.set(dayType.id, (coveredDays.get(dayType.id) ?? 0) + 1)

          // byBranch is new (same change as idleKm) — a plan summary generated
          // before it exists just contributes nothing to the empresa breakdown.
          for (const b of (summary.byBranch ?? []).filter(counts)) {
            const key = b.branchId ?? 'unassigned'
            const cur = branchAcc.get(key) ?? { branchId: b.branchId, kmProdutiva: 0, kmOciosa: 0 }
            cur.kmProdutiva += b.kmProdutiva
            cur.kmOciosa    += b.kmOciosa
            branchAcc.set(key, cur)
          }
        }
      }

      const dominant = Array.from(byDayType.values())
        .filter(e => snapshotByDayType.has(e.dayTypeId))
        .reduce<DopLineDayTypeBreakdown | null>((a, b) => (!a || coveredDays.get(b.dayTypeId)! > coveredDays.get(a.dayTypeId)! ? b : a), null)
      const snap = dominant ? snapshotByDayType.get(dominant.dayTypeId)! : null
      // with a branch filter, lines that operator never runs are noise
      if (branchId && !snap) return null
      // the line's peaks have no per-operator split — with only part of it, its fleet on the day stands in
      const fleetOperacional = !snap ? null
        : partialDayTypes.has(dominant!.dayTypeId) ? dominant!.fleet
        : Math.max(snap.peakFleetMorning ?? 0, snap.peakFleetAfternoon ?? 0)

      return {
        lineId: line.id, lineCode: line.code, lineName: line.name,
        byDayType: Array.from(byDayType.values()),
        tripsMes, kmProdutivaMes, kmOciosaMes,
        referenceDayType:      dominant ? { dayTypeId: dominant.dayTypeId, dayTypeName: dominant.dayTypeName, days: coveredDays.get(dominant.dayTypeId)! } : null,
        avgSpeed:              snap?.avgSpeed ?? null,
        occupancyIndex:        snap?.occupancyIndex ?? null,
        occupancyMorning:      snap?.occupancyMorning ?? null,
        occupancyOffPeak:      snap?.occupancyOffPeak ?? null,
        occupancyAfternoon:    snap?.occupancyAfternoon ?? null,
        peakMorningInterval:   snap?.peakMorningInterval ?? null,
        peakAfternoonInterval: snap?.peakAfternoonInterval ?? null,
        offPeakInterval:       snap?.offPeakInterval ?? null,
        peakFleetMorning:      snap?.peakFleetMorning ?? null,
        peakFleetAfternoon:    snap?.peakFleetAfternoon ?? null,
        peakFleetOffPeak:      snap?.peakFleetOffPeak ?? null,
        fleetOperacional,
      }
    }).filter((l: any): l is NonNullable<typeof l> => l !== null)

    const totals: DopPeriodSummary['totals'] = { fleetOperacional: 0, vehicleHoursMes: 0, kmProdutivaMes: 0, kmOciosaMes: 0, tripsMes: 0 }
    for (const l of lineSummaries) {
      totals.kmProdutivaMes += l.kmProdutivaMes
      totals.kmOciosaMes    += l.kmOciosaMes
      totals.tripsMes       += l.tripsMes
    }

    // Scope level, per day, over the plans in force: vehicles at the larger peak (each once,
    // however many lines it runs — not the lines' peaks summed) and vehicle hours. With an
    // operator filter: the same over that operator's blocks only.
    const fleetByDay: number[] = []
    for (const plans of plansByDay.values()) {
      let fleet = 0
      for (const plan of plans) {
        const s      = plan.summary as VehiclePlanSummary | null
        const blocks = plan.blocks as { branchId: string | null; summary: VehicleBlockSummary | null }[]
        if (!branchId) fleet += Math.max(s?.peakFleetMorning ?? 0, s?.peakFleetAfternoon ?? 0)
        else if (s?.peakFleetByBranch) {
          const p = s.peakFleetByBranch.find(b => b.branchId === branchId)
          fleet += Math.max(p?.peakFleetMorning ?? 0, p?.peakFleetAfternoon ?? 0)
        }
        // summary written before peakFleetByBranch: the operator's vehicles, none at peak excluded
        else fleet += blocks.filter(b => b.branchId === branchId && (b.summary?.totalMinutes ?? 0) > 0).length
        for (const b of blocks) {
          if (counts(b)) totals.vehicleHoursMes += (b.summary?.totalMinutes ?? 0) / 60
        }
      }
      if (fleet > 0) fleetByDay.push(fleet)
    }
    totals.fleetOperacional = mostCommon(fleetByDay)

    const byBranch: DopBranchBreakdown[] = Array.from(branchAcc.values())
      .map(b => ({
        branchId:    b.branchId,
        branchName:  b.branchId ? (branchNameById.get(b.branchId) ?? b.branchId) : 'Não informado',
        kmProdutiva: b.kmProdutiva,
        kmOciosa:    b.kmOciosa,
      }))
      .sort((a, b) => (b.kmProdutiva + b.kmOciosa) - (a.kmProdutiva + a.kmOciosa))

    return {
      scopeId,
      from: formatDay(from),
      to:   formatDay(to),
      calendar: calendar.map(c => ({ dayTypeId: c.dayTypeId, dayTypeCode: c.code, dayTypeName: c.name, days: c.days })),
      planGaps: findPlanGaps(activePlans, lines, dates, resolveDayType, branchId),
      lines: lineSummaries,
      byBranch,
      totals,
    }
  }
}

// the value most days share (ties → the larger) — the period's typical day, without
// hardcoding which day type is "the" weekday; 0 with no day at all
function mostCommon(values: number[]): number {
  const count = new Map<number, number>()
  for (const v of values) count.set(v, (count.get(v) ?? 0) + 1)
  let best = 0, bestCount = 0
  for (const [v, n] of count) if (n > bestCount || (n === bestCount && v > best)) { best = v; bestCount = n }
  return best
}
