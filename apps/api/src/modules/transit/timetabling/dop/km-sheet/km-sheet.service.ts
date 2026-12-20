import { BadRequestException, Injectable } from '@nestjs/common'
import type ExcelJS from 'exceljs'
import type { DayType, VehiclePlanLineSummary } from '@nyx/schemas'
import { PrismaService } from '../../../../../prisma/prisma.service'
import { DayTypeService } from '../../day-type/day-type.service'
import { peakFleetByLine } from '../../vehicle-plan/scoring/plan-scoring.calc'
import { DopService } from '../dop.service'
import { findActivePlan, periodDates } from '../dop-resolution'
import { kmSheetCells, lineWorkMinutes, mostCommonDay, type KmSheetCell, type KmSheetLineDay } from './km-sheet.calc'
import { BASE_GROUPS, renderKmSheet, type BaseGroup, type KmSheetCompanyData, type KmSheetGroup, type KmSheetTab } from './km-sheet.renderer'

// ScopeOperator.abbr → the workbook's tab
const TAB_BY_ABBR: Record<string, KmSheetTab> = {
  RC: 'RC', RAPIDO: 'RC', CB: 'CB', CARIBUS: 'CB', IT: 'IT', INTEGRACAO: 'IT', VP: 'VPAR', VPAR: 'VPAR',
}
const normalize = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toUpperCase()

interface PlanRow {
  id: string; dayTypeId: string; validFrom: Date | null; validTo: Date | null
  lines: { lineId: string; summary: VehiclePlanLineSummary | null }[]
}

// The managing body's monthly workbook, filled with the plans DOP reads — see km-sheet.renderer.ts
// and docs/architecture/transit/km-sheet.md
@Injectable()
export class KmSheetService {
  constructor(
    private readonly prisma:         PrismaService,
    private readonly dayTypeService: DayTypeService,
    private readonly dop:            DopService,
  ) {}

  // `month`: YYYY-MM
  async build(scopeId: string, month: string): Promise<ExcelJS.Workbook> {
    const db = this.prisma as any
    const [year, m] = month.split('-').map(Number)
    const from = new Date(year, m - 1, 1), to = new Date(year, m, 0)

    const [lines, plans, operators, scopeDays, dop] = await Promise.all([
      db.transitLine.findMany({ where: { scopeId, isActive: true }, select: { id: true, code: true, type: true }, orderBy: { code: 'asc' } }),
      db.vehiclePlan.findMany({
        where:  { scopeId, status: { in: ['ACTIVE', 'SUPERSEDED'] } },
        select: { id: true, dayTypeId: true, validFrom: true, validTo: true, lines: { select: { lineId: true, summary: true } } },
      }) as Promise<PlanRow[]>,
      db.scopeOperator.findMany({ where: { scopeId, isControlled: true }, select: { branchId: true, abbr: true } }),
      this.dayTypeService.resolveScopeDays(from, to, scopeId),
      this.dop.getPeriodSummary(scopeId, from, to),
    ])
    const resolveDayType = await this.dayTypeService.buildDayTypeResolver(from, to, lines.map((l: any) => l.id))

    const tabs = new Map<KmSheetTab, string>()
    for (const o of operators as { branchId: string; abbr: string }[]) {
      const tab = TAB_BY_ABBR[normalize(o.abbr)]
      if (!tab || tabs.has(tab)) throw new BadRequestException(`A sigla "${o.abbr}" do escopo não corresponde a uma aba da planilha (RC, CB, IT, VPAR)`)
      tabs.set(tab, o.branchId)
    }

    // which plan each line runs, day by day — as DOP resolves it
    const days = periodDates(from, to).map((date, i) => {
      const planOf = new Map<string, PlanRow>()
      for (const line of lines) {
        const plan = findActivePlan(plans, resolveDayType(date, line.id).id, line.id, date)
        if (plan) planOf.set(line.id, plan)
      }
      const { dayType, pattern } = scopeDays[i]
      return {
        key: groupKey(dayType), base: baseGroup(dayType) ?? baseGroup(pattern) ?? 'DU', dayType, planOf,
        signature: [...planOf].map(([lineId, p]) => `${lineId}:${p.id}`).join(),
      }
    })
    const inForce = new Set(days.flatMap(d => [...d.planOf.values()]))
    if (!inForce.size) throw new BadRequestException('Nenhum plano vigente no mês')

    const activity = await this.loadActivity([...inForce].map(p => p.id))
    const dayLines = (day: typeof days[number], branchId: string): KmSheetLineDay[] => lines.flatMap((line: any) => {
      const plan  = day.planOf.get(line.id)
      const share = plan?.lines.find(l => l.lineId === line.id)?.summary?.byBranch?.find(b => b.branchId === branchId)
      if (!plan || !share) return []
      const work = activity.get(`${plan.id}:${branchId}`)
      return [{
        lineId: line.id, code: line.code, isSpecial: line.type === 'SPECIAL',
        trips: share.trips ?? 0, kmProdutiva: share.kmProdutiva, kmOciosa: share.kmOciosa,
        fleet: work?.fleet.get(line.id) ?? 0, minutes: work?.minutes.get(line.id) ?? 0,
      }]
    })

    // DU, SAB and DOM always; a special day type (Férias) only in a month that has it
    const daysOf = (key: string) => days.filter(d => d.key === key)
    const extras = [...new Map(days.filter(d => !isBase(d.key)).map(d => [d.key, d])).values()]
      .sort((a, b) => (a.dayType.sortOrder ?? 0) - (b.dayType.sortOrder ?? 0))
    const groups: KmSheetGroup[] = [
      ...BASE_GROUPS.map(g => ({ ...g, base: g.key, days: daysOf(g.key).length })),
      ...extras.map(d => ({
        key: d.key, base: d.base, label: d.dayType.name.toUpperCase(),
        short: d.dayType.name[0].toUpperCase() + d.dayType.name.slice(1).toLowerCase(), days: daysOf(d.key).length,
      })),
    ]

    const companies: Partial<Record<KmSheetTab, KmSheetCompanyData>> = {}
    for (const [tab, branchId] of tabs) {
      const cells = new Map<string, Map<string, KmSheetCell>>()
      for (const g of groups) {
        const day = mostCommonDay(daysOf(g.key))
        cells.set(g.key, day ? kmSheetCells(dayLines(day, branchId)) : new Map())
      }
      const rows = lines
        .map((line: any) => ({ code: line.code as string, cells: Object.fromEntries(groups.map(g => [g.key, cells.get(g.key)!.get(line.id)])) }))
        .filter((r: any) => Object.values(r.cells).some(Boolean))
      // the lines typed in close the table, as on the original
      const isTyped = (r: any) => Object.values(r.cells).some((c: any) => c?.direct)
      const km = dop.byBranch.find(b => b.branchId === branchId)
      companies[tab] = {
        lines: [...rows.filter((r: any) => !isTyped(r)), ...rows.filter(isTyped)],
        days:  days.map(day => {
          const l = dayLines(day, branchId)
          return {
            fleet: l.reduce((s, x) => s + x.fleet, 0),
            trips: l.reduce((s, x) => s + x.trips, 0) / 2,
            km:    l.reduce((s, x) => s + x.kmProdutiva + x.kmOciosa, 0),
          }
        }),
        dopKm: km ? km.kmProdutiva + km.kmOciosa : 0,
      }
    }

    return renderKmSheet({ month, groups, days: days.map(d => ({ key: d.key, base: d.base })), companies })
  }

  // Fleet at the peak and hours per line, by `planId:branchId` — from the vehicles themselves:
  // plans closed before the summary had the fleet per line can't be recalculated
  private async loadActivity(planIds: string[]) {
    const blocks: any[] = await (this.prisma as any).vehicleBlock.findMany({
      where:  { vehiclePlanId: { in: planIds }, blockTrips: { some: {} } },
      select: {
        vehiclePlanId: true, branchId: true,
        blockTrips:     { select: { trip: { select: { departureMinutes: true, arrivalMinutes: true, route: { select: { lineId: true } } } } } },
        blockDeadruns:  { select: { type: true, departureMinutes: true, arrivalMinutes: true } },
        blockIntervals: { select: { departureMinutes: true, arrivalMinutes: true } },
      },
    })
    const byKey = new Map<string, { trips: any[]; deadruns: any[]; intervals: any[] }[]>()
    for (const b of blocks) {
      const key = `${b.vehiclePlanId}:${b.branchId}`
      const list = byKey.get(key) ?? []
      list.push({
        trips:     b.blockTrips.map(({ trip }: any) => ({ departureMinutes: trip.departureMinutes, arrivalMinutes: trip.arrivalMinutes, lineId: trip.route.lineId })),
        deadruns:  b.blockDeadruns,
        intervals: b.blockIntervals,
      })
      byKey.set(key, list)
    }
    return new Map([...byKey].map(([key, list]) => [key, {
      fleet:   new Map(peakFleetByLine(list).map(x => [x.lineId, x.fleet])),
      minutes: lineWorkMinutes(list),
    }]))
  }
}

const isBase = (key: string) => BASE_GROUPS.some(g => g.key === key)

// the sheet's group of a day type, by the weekdays it covers; null: none of the three
function baseGroup(dayType: DayType): BaseGroup | null {
  const pattern = dayType.pattern
  if (pattern?.type !== 'weekdays') return null
  if (pattern.days.some(d => d <= 5)) return 'DU'
  return pattern.days.includes(6) ? 'SAB' : 'DOM'
}

const groupKey = (dayType: DayType): string => baseGroup(dayType) ?? dayType.id
