import { BadRequestException, Injectable } from '@nestjs/common'
import type ExcelJS from 'exceljs'
import { FU_COMPANIES, FU_COMPANY_NAMES, FU_EXTENSION_DEFAULTS, type FuCittatiDates, type FuCompany, type FuDayGroup, type FuFigures, type FuGeipotRequest, type FuGeipotResult, type FuRegime, type FuSource, type VehiclePlanLineSummary } from '@nyx/schemas'
import { CittatiTripsSource } from '../../../integrations/cittati/cittati-trips.source'
import { PrismaService } from '../../../../prisma/prisma.service'
import { DayTypeService } from '../day-type/day-type.service'
import { mostCommonDay } from '../dop/km-sheet/km-sheet.calc'
import { formatDay, periodDates } from '../dop/dop-resolution'
import { consortiumCompany, monthDays, monthRange, type MonthDay } from '../dop/month-plans'
import { dayOf, fmtDay } from '../plan-validity'
import { blockServiceSpans } from '../vehicle-plan/scoring/plan-scoring.calc'
import { timetableCars } from './cittati-fleet.calc'
import { companyFleet, fuByRegime, sumFleets, type FuCar, type FuCars, type FuFleet, type FuResult, type FuRow } from './fu-geipot.calc'
import { renderFuGeipot } from './fu-geipot.renderer'

const GROUPS: Record<FuDayGroup, string> = { DU: 'dia útil', SAB: 'sábado', DOM: 'domingo' }
const GROUP_KEYS = Object.keys(GROUPS) as FuDayGroup[]

interface PlanRow {
  id: string; dayTypeId: string; description: string | null; validFrom: Date | null; validTo: Date | null
  lines: { lineId: string; summary: VehiclePlanLineSummary | null }[]
}

// The month on our side: its calendar, and the plans each day runs
interface Month {
  plans:    PlanRow[]
  branchOf: Map<FuCompany, string>        // the companies we plan
  codeOf:   Map<string, string>           // lineId → code
  chosen:   Record<FuDayGroup, MonthDay<PlanRow> | null>
  daysOf:   (group: FuDayGroup) => (MonthDay<PlanRow> & { date: string })[]
}

// What a source hands over for a company
interface CompanyInput { cars: FuCars; basis: Record<FuDayGroup, string | null>; warnings: string[] }

export interface FuCompanyCalc extends Omit<CompanyInput, 'cars'> {
  company: FuCompany
  name:    string
  source:  FuSource
  fleet:   Record<FuRegime, FuFleet>
  rows:    FuRow[]
  result:  Record<FuRegime, FuResult | null>
}

// The managing body's FU workbook — see docs/architecture/transit/fu-geipot.md
@Injectable()
export class FuGeipotService {
  constructor(
    private readonly prisma:         PrismaService,
    private readonly dayTypeService: DayTypeService,
    private readonly cittati:        CittatiTripsSource,
  ) {}

  async calculate(req: FuGeipotRequest): Promise<FuGeipotResult> {
    const companies = await this.compute(req)
    return {
      companies: companies.map(({ company, name, source, basis, warnings, result }) => ({ company, name, source, basis, warnings, figures: figures(result) })),
      system:    figures(fuByRegime(sumFleets(companies.map(c => c.fleet)))),
    }
  }

  async workbook(req: FuGeipotRequest): Promise<ExcelJS.Workbook> {
    const companies = await this.compute(req)
    const empty     = companies.find(c => !c.result['5x2'])
    if (empty) throw new BadRequestException(`${empty.name} não tem nenhum carro em dia útil no mês`)
    return renderFuGeipot({ month: req.month, extension: req.extension, companies })
  }

  // The latest of the month's days of each type running the timetable most of them do: a weekday on
  // a holiday's is left out
  async cittatiDates(scopeId: string, month: string): Promise<FuCittatiDates> {
    const [our, counts] = await Promise.all([this.loadMonth(scopeId, month), this.cittatiCounts(month)])
    const pick = (group: FuDayGroup) => mostCommonDay(our.daysOf(group).flatMap(({ date }) => {
      const trips = FU_COMPANIES.map(c => counts.get(c)?.get(date) ?? 0)
      return trips.some(n => n > 0) ? [{ date, signature: trips.join() }] : []
    }))?.date ?? null
    return { DU: pick('DU'), SAB: pick('SAB'), DOM: pick('DOM') }
  }

  private async compute(req: FuGeipotRequest): Promise<FuCompanyCalc[]> {
    const of     = (source: FuSource) => req.companies.filter(c => c.source === source).map(c => c.company)
    const month  = await this.loadMonth(req.scopeId, req.month)
    const [plans, cittati] = await Promise.all([this.fromPlans(month, of('PLAN')), this.fromCittati(month, req, of('CITTATI'))])
    const inputs = new Map([...plans, ...cittati])
    return req.companies
      .map(({ company, source }) => {
        const { cars, ...input } = inputs.get(company)!
        const { fleet, rows }    = companyFleet(cars, req.extension, (req.extension ?? FU_EXTENSION_DEFAULTS).maxGapMinutes)
        return { company, name: FU_COMPANY_NAMES[company], source, ...input, fleet, rows, result: fuByRegime(fleet) }
      })
      .sort((a, b) => FU_COMPANIES.indexOf(a.company) - FU_COMPANIES.indexOf(b.company))
  }

  private async loadMonth(scopeId: string, month: string): Promise<Month> {
    const db = this.prisma as any
    const [lines, plans, operators] = await Promise.all([
      db.transitLine.findMany({ where: { scopeId, isActive: true }, select: { id: true, code: true } }) as Promise<{ id: string; code: string }[]>,
      db.vehiclePlan.findMany({
        where:  { scopeId, status: { in: ['ACTIVE', 'SUPERSEDED'] } },
        select: { id: true, dayTypeId: true, description: true, validFrom: true, validTo: true, lines: { select: { lineId: true, summary: true } } },
      }) as Promise<PlanRow[]>,
      // an uncontrolled company is only on the plans for the lines it shares: not its whole fleet
      db.scopeOperator.findMany({ where: { scopeId, isControlled: true }, select: { branchId: true, abbr: true } }) as Promise<{ branchId: string; abbr: string }[]>,
    ])
    const { from, to } = monthRange(month)
    const dates = periodDates(from, to).map(formatDay)
    const days  = (await monthDays(this.dayTypeService, scopeId, month, lines.map(l => l.id), plans)).map((d, i) => ({ ...d, date: dates[i] }))

    // the normal day; a special one (Férias) only in a month without any
    const daysOf = (group: FuDayGroup) => {
      const normal = days.filter(d => d.key === group)
      return normal.length ? normal : days.filter(d => d.base === group)
    }
    return {
      plans, daysOf,
      branchOf: new Map(operators.flatMap(o => { const c = consortiumCompany(o.abbr); return c ? [[c, o.branchId] as const] : [] })),
      codeOf:   new Map(lines.map(l => [l.id, l.code])),
      chosen:   { DU: mostCommonDay(daysOf('DU')), SAB: mostCommonDay(daysOf('SAB')), DOM: mostCommonDay(daysOf('DOM')) },
    }
  }

  // Source PLAN: the vehicles of the plans in force on most of the month's days of each type
  private async fromPlans({ plans, branchOf, codeOf, chosen }: Month, companies: FuCompany[]): Promise<Map<FuCompany, CompanyInput>> {
    if (!companies.length) return new Map()
    const missing = companies.find(c => !branchOf.has(c))
    if (missing) throw new BadRequestException(`${FU_COMPANY_NAMES[missing]} não tem planejamento no sistema`)

    const planIds = [...new Set(Object.values(chosen).flatMap(d => [...(d?.planOf.values() ?? [])].map(p => p.id)))]
    const blocks: any[] = await (this.prisma as any).vehicleBlock.findMany({
      where:   { vehiclePlanId: { in: planIds }, branchId: { in: companies.map(c => branchOf.get(c)) }, blockTrips: { some: {} } },
      orderBy: { blockNumber: 'asc' },
      select: {
        vehiclePlanId: true, branchId: true, blockNumber: true,
        blockTrips:     { select: { trip: { select: { departureMinutes: true, arrivalMinutes: true, route: { select: { lineId: true } } } } } },
        blockDeadruns:  { select: { type: true, departureMinutes: true, arrivalMinutes: true } },
        blockIntervals: { select: { departureMinutes: true, arrivalMinutes: true } },
      },
    })

    return new Map(companies.map(company => {
      const input = emptyInput()
      for (const group of GROUP_KEYS) {
        const day  = chosen[group]
        const runs = blocks.filter(b => b.branchId === branchOf.get(company)
          && b.blockTrips.some(({ trip }: any) => day?.planOf.get(trip.route.lineId)?.id === b.vehiclePlanId))
        if (!day || !runs.length) {
          input.warnings.push(`Sem plano vigente em ${GROUPS[group]}`)
          continue
        }
        if (day.key !== group) input.warnings.push(`O mês não tem ${GROUPS[group]} normal: usado o plano de ${day.dayType.name}`)
        input.cars[group]  = runs.map(b => toCar(b, codeOf))
        input.basis[group] = [...new Set(runs.map(b => b.vehiclePlanId))]
          .map(id => planLabel(plans.find(p => p.id === id)!)).join(' + ')
      }
      return [company, input]
    }))
  }

  // Source CITTATI: the timetable of one day of each type, trips run or not
  private async fromCittati(month: Month, { month: ym, cittatiDates: dates }: FuGeipotRequest, companies: FuCompany[]): Promise<Map<FuCompany, CompanyInput>> {
    if (!companies.length) return new Map()
    if (!dates) throw new BadRequestException('Informe as datas do Cittati')
    const [names, counts] = await Promise.all([this.cittatiNames(), this.cittatiCounts(ym)])

    const out = new Map<FuCompany, CompanyInput>()
    // a company at a time: the BI is a shared account
    for (const company of companies) {
      const name = names.get(company)
      if (!name) throw new BadRequestException(`${FU_COMPANY_NAMES[company]} não está no Cittati`)
      const input = emptyInput()
      const days  = await Promise.all(GROUP_KEYS.map(g => this.cittati.demandTrips(name, dates[g], dates[g])))
      GROUP_KEYS.forEach((group, i) => {
        const trips = days[i].flatMap(t => t.extra || t.plannedStart === null || t.plannedEnd === null ? []
          : [{ line: t.line, slot: t.slot, vehicle: t.vehicle, start: t.plannedStart, end: t.plannedEnd }])
        if (!trips.length) {
          input.warnings.push(`Sem programação no Cittati em ${fmtDay(dates[group])} (${GROUPS[group]})`)
          return
        }
        const { cars, overlaps } = timetableCars(trips)
        input.cars[group]  = cars
        input.basis[group] = `programação de ${fmtDay(dates[group])}`
        if (overlaps) input.warnings.push(`${overlaps} ${overlaps > 1 ? 'sobreposições' : 'sobreposição'} de viagens na mesma tabela em ${GROUPS[group]}: contado outro carro`)

        // the month's days of the type mostly run another timetable
        const usual = mostCommonDay(month.daysOf(group).flatMap(({ date }) => {
          const n = counts.get(company)?.get(date)
          return n ? [{ n, signature: String(n) }] : []
        }))
        if (usual && usual.n !== days[i].length) {
          input.warnings.push(`${fmtDay(dates[group])} tem ${days[i].length} viagens, e a maioria dos dias do tipo ${GROUPS[group]} no mês tem ${usual.n}`)
        }

        const absent = plannedLines(month, company, group).filter(code => !trips.some(t => t.line === code))
        if (absent.length) input.warnings.push(`Linhas do planejamento sem viagem no Cittati em ${GROUPS[group]}: ${absent.join(', ')}`)
      })
      out.set(company, input)
    }
    return out
  }

  // each company's name on the BI
  private async cittatiNames(): Promise<Map<FuCompany, string>> {
    const names = await this.cittati.companies()
    return new Map(FU_COMPANIES.flatMap(c => {
      const name = names.find(n => cittatiCompany(n) === c)
      return name ? [[c, name] as const] : []
    }))
  }

  // trips on the timetable of each day of the month
  private async cittatiCounts(month: string): Promise<Map<FuCompany, Map<string, number>>> {
    const { from, to } = monthRange(month)
    const out = new Map<FuCompany, Map<string, number>>()
    for (const r of await this.cittati.plannedCounts(formatDay(from), formatDay(to))) {
      const company = cittatiCompany(r.company)
      if (company) out.set(company, (out.get(company) ?? new Map<string, number>()).set(r.day, r.trips))
    }
    return out
  }
}

const emptyInput = (): CompanyInput => ({ cars: { DU: [], SAB: [], DOM: [] }, basis: { DU: null, SAB: null, DOM: null }, warnings: [] })

// "Rápido Cuiabá Transporte Urbano" → RC
const cittatiCompany = (name: string): FuCompany | null => consortiumCompany(name.trim().split(/\s+/)[0])

// the lines a company runs on the plans of the day type; none when we don't plan it
function plannedLines({ branchOf, codeOf, chosen }: Month, company: FuCompany, group: FuDayGroup): string[] {
  const branchId = branchOf.get(company)
  if (!branchId) return []
  return [...(chosen[group]?.planOf ?? [])]
    .filter(([lineId, plan]) => plan.lines.find(l => l.lineId === lineId)?.summary?.byBranch?.some(b => b.branchId === branchId && (b.trips ?? 0) > 0))
    .map(([lineId]) => codeOf.get(lineId) ?? '?')
    .sort()
}

function toCar(block: any, codeOf: Map<string, string>): FuCar {
  const trips = block.blockTrips.map(({ trip }: any) => trip)
  return {
    label: String(block.blockNumber),
    spans: blockServiceSpans({ trips, deadruns: block.blockDeadruns, intervals: block.blockIntervals })
      .map(span => ({
        span,
        lines: [...new Set<string>(trips
          .filter((t: any) => t.departureMinutes < span[1] && t.arrivalMinutes > span[0])
          .map((t: any) => codeOf.get(t.route.lineId) ?? '?'))].sort(),
      })),
  }
}

const planLabel = (p: PlanRow) =>
  [p.description, p.validFrom && `desde ${fmtDay(dayOf(p.validFrom))}`].filter(Boolean).join(', ') || 'sem descrição'

const figures = (r: Record<FuRegime, FuResult | null>): Record<FuRegime, FuFigures | null> => {
  const of = (x: FuResult | null) => x && { peak: x.peak, fu: x.fu }
  return { '5x2': of(r['5x2']), '6x1': of(r['6x1']) }
}
