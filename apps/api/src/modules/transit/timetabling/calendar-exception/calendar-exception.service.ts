import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common'
import { calendarExceptionSchema, CalendarException, CreateCalendarExceptionDto, UpdateCalendarExceptionDto } from '@nyx/schemas'
import type { AuthUser, PaginatedResult, PaginationQuery } from '@nyx/types'
import { PrismaService } from '../../../../prisma/prisma.service'
import { BaseService } from '../../../../core/base.service'
import { DayTypeService } from '../day-type/day-type.service'
import { parseDay } from '../dop/dop-resolution'
import { dayOf, localDayOf, toDbDate } from '../plan-validity'

@Injectable()
export class CalendarExceptionService extends BaseService<CalendarException, CreateCalendarExceptionDto, UpdateCalendarExceptionDto> {
  constructor(prisma: PrismaService, private readonly dayTypes: DayTypeService) {
    super(prisma, 'lineCalendarException', calendarExceptionSchema, 'transit')
  }

  // The scope's calendar screen: each day's DayType (exceptions applied), the exceptions reaching
  // the period (the scope's and its lines'), the holidays (global and of the scope's empresas) and
  // the scope's lines for the form
  async calendar(scopeId: string, fromStr: string, toStr: string) {
    const from = parseDay(fromStr), to = parseDay(toStr)
    if (!from || !to || from > to) throw new BadRequestException('Período inválido')
    const scope = await this.prisma.scope.findUnique({ where: { id: scopeId }, select: { operators: { select: { branchId: true } } } })
    if (!scope) throw new NotFoundException('Escopo não encontrado')

    const fromDb = toDbDate(localDayOf(from)), toDb = toDbDate(localDayOf(to))
    const [days, dayTypes, exceptions, holidays, lines] = await Promise.all([
      this.dayTypes.resolveScopeDays(from, to, scopeId),
      this.prisma.dayType.findMany({ orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }], select: { id: true, code: true, name: true, color: true } }),
      this.prisma.lineCalendarException.findMany({
        where: {
          validFrom: { lte: toDb },
          OR:        [{ validTo: null }, { validTo: { gte: fromDb } }],
          AND:       [{ OR: [{ scopeId }, { lines: { some: { line: { scopeId } } } }] }],
        },
        orderBy: { validFrom: 'asc' },
        include: { lines: { select: { line: { select: { id: true, code: true } } } } },
      }),
      this.prisma.holiday.findMany({
        where:   { date: { gte: fromDb, lte: toDb }, OR: [{ branchId: null }, { branchId: { in: scope.operators.map(o => o.branchId) } }] },
        orderBy: { date: 'asc' },
        select:  { id: true, date: true, name: true, branch: { select: { name: true } } },
      }),
      this.prisma.transitLine.findMany({ where: { scopeId, isActive: true }, orderBy: { code: 'asc' }, select: { id: true, code: true, name: true } }),
    ])

    return {
      days: days.map(d => ({ date: localDayOf(d.date), dayTypeId: d.dayType.id, patternDayTypeId: d.pattern.id })),
      dayTypes,
      exceptions: exceptions.map(e => ({
        id: e.id, scopeId: e.scopeId, notes: e.notes,
        validFrom: dayOf(e.validFrom), validTo: e.validTo ? dayOf(e.validTo) : null,
        sourceDayTypeId: e.sourceDayTypeId, overrideDayTypeId: e.overrideDayTypeId,
        lines: e.lines.map(l => l.line).sort((a, b) => a.code.localeCompare(b.code)),
      })),
      holidays: holidays.map(h => ({ id: h.id, date: dayOf(h.date), name: h.name, branchName: h.branch?.name ?? null })),
      lines,
    }
  }

  private async fetchLineIds(exceptionIds: string[]): Promise<Map<string, string[]>> {
    if (exceptionIds.length === 0) return new Map()
    const links = await this.prisma.lineCalendarExceptionLine.findMany({ where: { exceptionId: { in: exceptionIds } } })
    const map = new Map<string, string[]>()
    for (const link of links) {
      if (!map.has(link.exceptionId)) map.set(link.exceptionId, [])
      map.get(link.exceptionId)!.push(link.lineId)
    }
    return map
  }

  // an exception targets a whole scope or a list of lines — never both, never neither
  private assertTarget(scopeId: string | null, lineIds: string[]): void {
    if (scopeId && lineIds.length > 0) throw new BadRequestException('Preencha o escopo ou as linhas, não os dois')
    if (!scopeId && lineIds.length === 0) throw new BadRequestException('Preencha o escopo ou as linhas')
  }

  override async findAll(query: PaginationQuery, user?: AuthUser): Promise<PaginatedResult<CalendarException>> {
    const result = await super.findAll(query, user)
    const map = await this.fetchLineIds((result.data as any[]).map(e => e.id))
    return {
      ...result,
      data: (result.data as any[]).map(e => ({ ...e, lineIds: map.get(e.id) ?? [] })),
    }
  }

  override async findOne(id: string, user?: AuthUser): Promise<CalendarException> {
    const exception = await super.findOne(id, user) as any
    const map = await this.fetchLineIds([id])
    return { ...exception, lineIds: map.get(id) ?? [] }
  }

  override async create(dto: CreateCalendarExceptionDto): Promise<CalendarException> {
    const { lineIds: _, ...data } = this.sanitizeDto(dto as Record<string, unknown>)
    const scopeId = (dto as any).scopeId || null
    const lineIds: string[] = Array.isArray((dto as any).lineIds) ? (dto as any).lineIds : []
    this.assertTarget(scopeId, lineIds)

    const record = await this.prisma.lineCalendarException.create({
      data: {
        ...(data as any),
        scopeId,
        lines: { create: lineIds.map(lineId => ({ lineId })) },
      },
    })
    return { ...record, lineIds } as any
  }

  override async update(id: string, dto: UpdateCalendarExceptionDto, user?: AuthUser): Promise<CalendarException> {
    const current = await this.findOne(id, user) as any
    const { lineIds: _, scopeId: __, ...data } = this.sanitizeDto(dto as Record<string, unknown>)
    const d = dto as any

    // a cleared select may arrive as '' or null; both mean "no scope"
    const scopeId: string | null = 'scopeId' in d ? (d.scopeId || null) : current.scopeId
    const lineIds: string[] = Array.isArray(d.lineIds) ? d.lineIds : current.lineIds
    this.assertTarget(scopeId, lineIds)

    await this.prisma.lineCalendarException.update({
      where: { id },
      data: {
        ...(data as any),
        // sanitizeDto drops an empty value — sent empty, these are cleared: no end, every day
        ...('validTo' in d && !d.validTo ? { validTo: null } : {}),
        ...('sourceDayTypeId' in d && !d.sourceDayTypeId ? { sourceDayTypeId: null } : {}),
        scopeId,
        lines: { deleteMany: {}, create: lineIds.map(lineId => ({ lineId })) },
      },
    })
    return this.findOne(id, user)
  }
}
