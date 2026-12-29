import { BadRequestException, Injectable } from '@nestjs/common'
import type { DayOffPlanDto } from '@nyx/schemas'
import { restoreOdsViews } from '../../../../core/ods-views.util'
import { convertXlsx } from '../../../../core/xlsx-convert.util'
import { PrismaService } from '../../../../prisma/prisma.service'
import { GlobusDayOffSource } from '../../../integrations/globus/globus-day-off.source'
import { addDays, dayOf, toDbDate, type Day } from '../../timetabling/plan-validity'
import { attendanceUntil, buildPlan, daysOf } from './day-off-plan.calc'
import { renderDayOffPlan } from './day-off-plan.renderer'
import { suggestDaysOff } from './day-off-plan.suggest'

// The weekly day-off workbook, rebuilt from Globus every time: docs/architecture/transit/day-off-plan.md
@Injectable()
export class DayOffPlanService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly globus: GlobusDayOffSource,
  ) {}

  async ods(dto: DayOffPlanDto): Promise<{ file: Buffer; filename: string }> {
    const branches = await this.prisma.branch.findMany({
      where: { id: { in: dto.branchIds }, name: { in: this.globus.branchNames } }, orderBy: { name: 'asc' }, select: { id: true, name: true },
    })
    if (branches.length !== dto.branchIds.length) throw new BadRequestException('Filial sem correspondência no Globus')

    // the week before the planned one tells who had the weekend off and the days worked in a row
    const weekEnd = addDays(dto.weekStart, 6), before = addDays(dto.weekStart, -7)
    const from = before < dto.from ? before : dto.from
    const to   = weekEnd > dto.to ? weekEnd : dto.to
    const [data, services, holidays] = await Promise.all([
      this.globus.fetch(branches.map(b => b.name), from, to, dto.weekStart),
      this.globus.services(branches.map(b => b.name), dto.weekStart, weekEnd),
      this.prisma.holiday.findMany({
        where: { date: { gte: toDbDate(from), lte: toDbDate(to) }, OR: [{ branchId: null }, { branchId: { in: dto.branchIds } }] },
        orderBy: { date: 'asc' }, include: { branch: { select: { name: true } } },
      }),
    ])
    const byBranch = new Map(branches.map(b => [b.name, new Set<Day>(holidays.filter(h => !h.branchId || h.branchId === b.id).map(h => dayOf(h.date)))]))
    const branchOf = new Map(data.people.map(p => [p.code, p.branchName]))
    const short = (name: string) => name.split(' ')[0]

    const period = { from: dto.from, to: dto.to }
    const people = buildPlan(data, daysOf(from, to), period, byBranch)

    const workbook = renderDayOffPlan({
      branches: branches.map(b => ({
        short: short(b.name), name: b.name,
        attendanceUntil: attendanceUntil(data.attendance.filter(a => branchOf.get(a.code) === b.name), data.daysOff, daysOf(from, to)),
      })),
      people,
      suggestions: suggestDaysOff({ people, services, weekStart: dto.weekStart, period, holidays: byBranch }),
      period,
      weekStart:   dto.weekStart,
      holidays:    holidays.map(h => ({ day: dayOf(h.date), name: h.name, branch: h.branch ? short(h.branch.name) : null })),
      generatedAt: new Date().toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }),
    })
    const ods = await convertXlsx(Buffer.from(await workbook.xlsx.writeBuffer()), 'ods')
    return { file: await restoreOdsViews(ods, workbook), filename: `folgas-semana-${dto.weekStart}.ods` }
  }
}
