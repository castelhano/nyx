import { Injectable, NotFoundException } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { dayTypeSchema, DayType, CreateDayTypeDto, UpdateDayTypeDto, DayTypePattern } from '@nyx/schemas'
import { PrismaService } from '../../../../prisma/prisma.service'
import { BaseService } from '../../../../core/base.service'
import { stringContains } from '../../../../core/db.utils'
import { inForceOn, localDayOf, toDbDate } from '../plan-validity'

@Injectable()
export class DayTypeService extends BaseService<DayType, CreateDayTypeDto, UpdateDayTypeDto> {
  constructor(prisma: PrismaService) {
    super(prisma, 'dayType', dayTypeSchema, 'transit')
  }

  protected buildSearchWhere(search: string) {
    return {
      OR: [
        { name: stringContains(search) },
        { code: stringContains(search) },
      ],
    }
  }

  /**
   * Resolves which DayType applies to a given date for a specific line.
   *
   * Resolution order:
   *   1. LineCalendarException with sourceDayTypeId = null (unconditional override)
   *   2. Pattern matching among DayTypes ordered by priority asc
   *   3. LineCalendarException with sourceDayTypeId matching the pattern result
   *
   * Throws NotFoundException if no pattern covers the date (misconfiguration).
   */
  async resolveDayType(date: Date, lineId: string): Promise<DayType> {
    const dateOnly = new Date(date.getFullYear(), date.getMonth(), date.getDate())
    // exception days are stored as UTC midnights — a local midnight west of Greenwich is past
    // them, so a one-day exception would never match
    const dbDay    = toDbDate(localDayOf(dateOnly))

    // Step 1 — unconditional exception (sourceDayTypeId = null overrides any day in interval)
    const unconditional = await this.prisma.lineCalendarException.findFirst({
      where: {
        validFrom:       { lte: dbDay },
        OR:              [{ validTo: null }, { validTo: { gte: dbDay } }],
        sourceDayTypeId: null,
        // the line's own, or one for its whole scope
        AND:             [{ OR: [{ lines: { some: { lineId } } }, { scope: { lines: { some: { id: lineId } } } }] }],
      },
      include:  { overrideDayType: true },
      orderBy:  { validFrom: 'desc' },
    })
    if (unconditional) return unconditional.overrideDayType as unknown as DayType

    // Step 2 — pattern matching
    const base = await this.resolveByPattern(dateOnly)

    // Step 3 — conditional exception that matches the resolved base type
    const conditional = await this.prisma.lineCalendarException.findFirst({
      where: {
        validFrom:       { lte: dbDay },
        OR:              [{ validTo: null }, { validTo: { gte: dbDay } }],
        sourceDayTypeId: base.id,
        // the line's own, or one for its whole scope
        AND:             [{ OR: [{ lines: { some: { lineId } } }, { scope: { lines: { some: { id: lineId } } } }] }],
      },
      include:  { overrideDayType: true },
      orderBy:  { validFrom: 'desc' },
    })
    if (conditional) return conditional.overrideDayType as unknown as DayType

    return base
  }

  /**
   * Pure pattern-based composition of a period — how many dias úteis/sábados/etc it
   * has, ignoring per-line LineCalendarException (those are a per-line override, not
   * a property of the calendar itself). Used by DOP's "Composição do período".
   */
  async getCalendarComposition(from: Date, to: Date, scopeId?: string): Promise<{ dayTypeId: string; code: string; name: string; days: number }[]> {
    const counts = new Map<string, DayType & { days: number }>()
    for (const { dayType } of await this.resolveScopeDays(from, to, scopeId)) {
      const cur = counts.get(dayType.id) ?? { ...dayType, days: 0 }
      cur.days++
      counts.set(dayType.id, cur)
    }

    // the DayTypes' own order (Útil, Sábado, Domingo…), not whichever the period starts on
    return Array.from(counts.values())
      .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.name.localeCompare(b.name))
      .map(dt => ({ dayTypeId: dt.id, code: dt.code, name: dt.name, days: dt.days }))
  }

  /**
   * Each day of [from, to] (local midnights) with its DayType for the scope: the pattern's, then
   * the scope's own exceptions (holidays) — per-line ones don't change the scope's calendar.
   * `pattern` is the DayType before any exception.
   */
  async resolveScopeDays(from: Date, to: Date, scopeId?: string): Promise<{ date: Date; dayType: DayType; pattern: DayType }[]> {
    const [patterns, exceptions] = await Promise.all([
      this.prisma.dayType.findMany({
        where:   { pattern: { not: Prisma.DbNull } },
        orderBy: { priority: 'asc' },
      }),
      scopeId
        ? this.prisma.lineCalendarException.findMany({
            where: {
              scopeId,
              validFrom: { lte: toDbDate(localDayOf(to)) },
              OR:        [{ validTo: null }, { validTo: { gte: toDbDate(localDayOf(from)) } }],
            },
            include: { overrideDayType: true },
            orderBy: { validFrom: 'desc' },
          })
        : Promise.resolve([]),
    ])
    const patternedDayTypes = patterns as unknown as DayType[]

    const out: { date: Date; dayType: DayType; pattern: DayType }[] = []
    for (let d = new Date(from); d <= to; d.setDate(d.getDate() + 1)) {
      const date    = new Date(d)
      const pattern = this.pickByPattern(date, patternedDayTypes)
      out.push({ date, pattern, dayType: this.applyExceptions(date, pattern, exceptions) })
    }
    return out
  }

  // an unconditional exception in force on the date wins, else one for the base DayType
  private applyExceptions(
    date: Date, base: DayType,
    exceptions: { validFrom: Date; validTo: Date | null; sourceDayTypeId: string | null; overrideDayType: unknown }[],
  ): DayType {
    const day        = localDayOf(date)
    const applicable = exceptions.filter(e => inForceOn(e, day))
    const hit        = applicable.find(e => e.sourceDayTypeId === null) ?? applicable.find(e => e.sourceDayTypeId === base.id)
    return hit ? hit.overrideDayType as unknown as DayType : base
  }

  // the DayType of the date's pattern alone (no line exception)
  async resolveByPattern(date: Date): Promise<DayType> {
    const dayTypes = await this.prisma.dayType.findMany({
      where:   { pattern: { not: Prisma.DbNull } },
      orderBy: { priority: 'asc' },
    })
    return this.pickByPattern(date, dayTypes as unknown as DayType[])
  }

  // In-memory counterpart of resolveByPattern for many dates: the patterns loaded once; null when
  // no pattern covers the date (no line exceptions — the calendar's own day type)
  async patternResolver(): Promise<(date: Date) => DayType | null> {
    const dayTypes = await this.prisma.dayType.findMany({
      where:   { pattern: { not: Prisma.DbNull } },
      orderBy: { priority: 'asc' },
    }) as unknown as DayType[]
    return (date: Date) => dayTypes.find(dt => this.matchesPattern(date, dt.pattern as unknown as DayTypePattern)) ?? null
  }

  private pickByPattern(date: Date, patternedDayTypes: DayType[]): DayType {
    for (const dt of patternedDayTypes) {
      if (this.matchesPattern(date, dt.pattern as unknown as DayTypePattern)) return dt
    }
    throw new NotFoundException(
      `No DayType pattern covers ${date.toISOString().slice(0, 10)} — check priority and pattern configuration`,
    )
  }

  /**
   * Batch counterpart of resolveDayType — pre-loads every DayType pattern and every
   * LineCalendarException overlapping [from, to] for the given lines in two queries,
   * then returns a pure in-memory resolver. Same 3-step precedence as resolveDayType,
   * just replayed against the pre-fetched arrays instead of a query per (date, lineId)
   * pair — needed once a caller resolves a whole period × line list (DOP aggregation),
   * where the per-call version would issue up to 2 queries per pair.
   */
  async buildDayTypeResolver(from: Date, to: Date, lineIds: string[]): Promise<(date: Date, lineId: string) => DayType> {
    const lines = lineIds.length > 0
      ? await this.prisma.transitLine.findMany({ where: { id: { in: lineIds } }, select: { id: true, scopeId: true } })
      : []
    const scopeOf = new Map(lines.map(l => [l.id, l.scopeId]))
    const scopeIds = [...new Set(lines.flatMap(l => l.scopeId ? [l.scopeId] : []))]
    const [patterns, exceptions] = await Promise.all([
      this.prisma.dayType.findMany({
        where:   { pattern: { not: Prisma.DbNull } },
        orderBy: { priority: 'asc' },
      }),
      lineIds.length > 0
        ? this.prisma.lineCalendarException.findMany({
            where: {
              validFrom: { lte: toDbDate(localDayOf(to)) },
              OR:        [{ validTo: null }, { validTo: { gte: toDbDate(localDayOf(from)) } }],
              // the lines' own, or one for a whole scope of theirs
              AND:       [{ OR: [{ lines: { some: { lineId: { in: lineIds } } } }, { scopeId: { in: scopeIds } }] }],
            },
            include: { overrideDayType: true, lines: { select: { lineId: true } } },
            orderBy: { validFrom: 'desc' },
          })
        : Promise.resolve([]),
    ])
    const patternedDayTypes = patterns as unknown as DayType[]

    return (date: Date, lineId: string): DayType => {
      const dateOnly = new Date(date.getFullYear(), date.getMonth(), date.getDate())

      const applicable = exceptions.filter(e =>
        (!!e.scopeId && e.scopeId === scopeOf.get(lineId)) || e.lines.some(l => l.lineId === lineId),
      )
      // unconditional first: it applies even where no pattern covers the date
      const day           = localDayOf(dateOnly)
      const unconditional = applicable.find(e => e.sourceDayTypeId === null && inForceOn(e, day))
      if (unconditional) return unconditional.overrideDayType as unknown as DayType

      return this.applyExceptions(dateOnly, this.pickByPattern(dateOnly, patternedDayTypes), applicable)
    }
  }

  matchesPattern(date: Date, pattern: DayTypePattern): boolean {
    const isoDay = isoWeekday(date)

    if (pattern.type === 'weekdays') {
      return pattern.days.includes(isoDay)
    }

    if (pattern.type === 'month_window') {
      const year  = date.getFullYear()
      const month = date.getMonth()
      const daysInMonth = new Date(year, month + 1, 0).getDate()

      const all = Array.from({ length: daysInMonth }, (_, i) => new Date(year, month, i + 1))
      const candidates = pattern.baseWeekdays?.length
        ? all.filter(d => pattern.baseWeekdays!.includes(isoWeekday(d)))
        : all

      if (pattern.anchor === 'end') candidates.reverse()

      const window = candidates.slice(0, pattern.days)
      return window.some(d => d.getDate() === date.getDate())
    }

    return false
  }
}

function isoWeekday(date: Date): number {
  const day = date.getDay() // 0 = Sun
  return day === 0 ? 7 : day  // ISO: 1 = Mon … 7 = Sun
}
