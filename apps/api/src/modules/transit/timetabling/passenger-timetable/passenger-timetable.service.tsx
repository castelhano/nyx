import { BadRequestException, Injectable } from '@nestjs/common'
import { renderToBuffer } from '@react-pdf/renderer'
import { passengerTimetableRequestSchema, type DayTypePattern, type PassengerTimetableOptions, type TripMarking } from '@nyx/schemas'
import { PrismaService } from '../../../../prisma/prisma.service'
import { dayOf, fmtDay, inForceOn, parseStartDate, toDbDate, type Day } from '../plan-validity'
import { buildTimetableSheet, dayTypeTitle, type SheetTrip } from './timetable-sheet'
import { TimetableDocument } from './timetable-sheet.document'

// The passenger's departure sheets (docs/architecture/transit/passenger-timetable.md). The user picks a
// day, never a plan: each day type prints the approved plan in force on it.
@Injectable()
export class PassengerTimetableService {
  constructor(private readonly prisma: PrismaService) {}

  async options(date: unknown, wantedScopeId?: string): Promise<PassengerTimetableOptions> {
    const day     = parseStartDate(date)
    const scopes  = await this.prisma.scope.findMany({ orderBy: { name: 'asc' }, select: { id: true, name: true } })
    const scopeId = (scopes.find(s => s.id === wantedScopeId) ?? scopes[0])?.id ?? null
    if (!scopeId) return { scopes, scopeId, dayTypes: [], lines: [] }

    const [dayTypes, lines] = await Promise.all([this.loadDayTypes(scopeId, day), this.loadLines(scopeId)])
    const running = await Promise.all(dayTypes.map(async d => ({
      id:      d.id,
      lineIds: new Set(d.plan ? (await this.prisma.transitRoute.findMany({
        where:  { trips: { some: { vehiclePlanId: d.plan.id } } },
        select: { lineId: true },
      })).map(r => r.lineId) : []),
    })))

    return {
      scopes,
      scopeId,
      dayTypes: dayTypes.map(d => ({
        id:         d.id,
        name:       d.name,
        plan:       d.plan && { description: d.plan.description, validFrom: d.plan.validFrom && dayOf(d.plan.validFrom) },
        replacesId: d.replaces?.id ?? null,
        isDefault:  !!d.plan && (!!d.pattern || !!d.exception),
      })),
      lines: lines.map(({ childLines, ...line }) => ({
        ...line,
        variants:   childLines,
        dayTypeIds: running.filter(r => [line, ...childLines].some(l => r.lineIds.has(l.id))).map(r => r.id),
      })),
    }
  }

  async render(body: unknown): Promise<{ file: Buffer; filename: string }> {
    const parsed = passengerTimetableRequestSchema.safeParse(body)
    if (!parsed.success) throw new BadRequestException('Escolha a data, os tipos de dia e as linhas')
    const { scopeId, date, dayTypeIds, lineIds } = parsed.data
    const day = parseStartDate(date)

    const [dayTypes, lines] = await Promise.all([this.loadDayTypes(scopeId, day), this.loadLines(scopeId, lineIds)])
    const picked   = dayTypes.filter(d => dayTypeIds.includes(d.id))
    const missing  = picked.filter(d => !d.plan)
    if (missing.length) throw new BadRequestException(`Sem plano aprovado em ${fmtDay(day)}: ${missing.map(d => d.name).join(', ')}`)
    if (picked.length === 0 || lines.length === 0) throw new BadRequestException('Nenhuma linha ou tipo de dia para gerar')

    // Férias takes the place of Útil: the passenger never has to find out which one is running
    const replaced = new Set(picked.map(d => d.replaces?.id))
    const printed  = picked
      .filter(d => !replaced.has(d.id))
      .map(d => ({ ...d, position: d.replaces?.sortOrder ?? d.sortOrder }))
      .sort((a, b) => a.position - b.position || a.sortOrder - b.sortOrder)

    const familyIds = lines.flatMap(l => [l.id, ...l.childLines.map(c => c.id)])
    const [trips, baseRoutes] = await Promise.all([
      this.prisma.transitTrip.findMany({
        where:  { vehiclePlanId: { in: printed.map(d => d.plan!.id) }, route: { lineId: { in: familyIds } } },
        select: {
          vehiclePlanId: true, departureMinutes: true, stopPattern: true, markings: true,
          route: { select: {
            id: true, name: true, lineId: true, direction: true, originLocalityId: true, destinationLocalityId: true,
            originLocality: { select: { name: true } },
          } },
        },
      }),
      this.prisma.transitRoute.findMany({
        where:   { lineId: { in: lines.map(l => l.id) } },
        // the primary one last, so it is the one kept
        orderBy: { isPrimary: 'asc' },
        select:  { lineId: true, direction: true, originLocalityId: true },
      }),
    ])

    const sheets = lines.map(({ childLines, ...line }) => {
      const ids = new Set([line.id, ...childLines.map(c => c.id)])
      return buildTimetableSheet(
        [line, ...childLines],
        Object.fromEntries(baseRoutes.filter(r => r.lineId === line.id).map(r => [r.direction, r.originLocalityId])),
        printed.map(d => ({
          title: dayTypeTitle(d, d.replaces),
          note:  d.exception?.validTo ? `até ${fmtDay(dayOf(d.exception.validTo))}` : null,
          trips: trips.filter(t => t.vehiclePlanId === d.plan!.id && ids.has(t.route.lineId)).map((t): SheetTrip => ({
            lineId:           t.route.lineId,
            direction:        t.route.direction,
            departureMinutes: t.departureMinutes,
            originId:         t.route.originLocalityId,
            origin:           t.route.originLocality.name,
            destinationId:    t.route.destinationLocalityId,
            routeId:          t.route.id,
            routeName:        t.route.name,
            stopPattern:      t.stopPattern,
            markings:         t.markings as TripMarking[] | null,
          })),
        })),
      )
    })

    // the sheet as a whole holds since the newest of its plans
    const starts    = printed.flatMap(d => (d.plan!.validFrom ? [d.plan!.validFrom.getTime()] : []))
    const validFrom = starts.length ? new Date(Math.max(...starts)) : null
    return {
      file:     await renderToBuffer(<TimetableDocument sheets={sheets} validFrom={validFrom} />),
      filename: lines.length === 1 ? `horarios-${lines[0].code.replace(/[^\w-]/g, '')}.pdf` : 'horarios.pdf',
    }
  }

  // every day type with the plan in force on the day and, for the special ones, the calendar
  // exception that has it running then
  private async loadDayTypes(scopeId: string, day: Day) {
    const [dayTypes, plans, exceptions] = await Promise.all([
      this.prisma.dayType.findMany({ orderBy: { sortOrder: 'asc' }, select: { id: true, name: true, sortOrder: true, pattern: true } }),
      this.prisma.vehiclePlan.findMany({
        where:  { scopeId, status: { not: 'DRAFT' } },
        select: { id: true, dayTypeId: true, baseDayTypeId: true, description: true, validFrom: true, validTo: true },
      }),
      this.prisma.lineCalendarException.findMany({
        where: {
          validFrom: { lte: toDbDate(day) },
          AND: [
            { OR: [{ validTo: null }, { validTo: { gte: toDbDate(day) } }] },
            { OR: [{ scopeId }, { lines: { some: { line: { scopeId } } } }] },
          ],
        },
        orderBy: { validFrom: 'desc' },
        select:  { overrideDayTypeId: true, validTo: true },
      }),
    ])
    const rows = dayTypes.map(d => ({ ...d, pattern: d.pattern as DayTypePattern | null }))
    return rows.map(d => {
      const plan = plans.find(p => p.dayTypeId === d.id && inForceOn(p, day)) ?? null
      return {
        ...d,
        plan,
        replaces:  d.pattern ? null : rows.find(b => b.id === plan?.baseDayTypeId) ?? null,
        exception: d.pattern ? null : exceptions.find(e => e.overrideDayTypeId === d.id) ?? null,
      }
    })
  }

  // variants never come alone, they are printed on their line's sheet
  private loadLines(scopeId: string, ids?: string[]) {
    return this.prisma.transitLine.findMany({
      where:   { scopeId, isActive: true, parentLineId: null, ...(ids && { id: { in: ids } }) },
      orderBy: { code: 'asc' },
      select:  { id: true, code: true, name: true, childLines: { orderBy: { code: 'asc' }, select: { id: true, code: true, name: true } } },
    })
  }
}
