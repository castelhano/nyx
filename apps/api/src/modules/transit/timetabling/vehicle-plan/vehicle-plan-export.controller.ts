import { Controller, Get, Post, Param, Body, Res, UseGuards } from '@nestjs/common'
import type { Response } from 'express'
import { JwtAuthGuard } from '../../../../auth/policies.guard'
import { PrismaService } from '../../../../prisma/prisma.service'
import { VehiclePlanExportService } from './vehicle-plan-export.service'
import { convertXlsx } from '../../../../core/xlsx-convert.util'

@Controller('transit/vehicle-plan/:id/oso')
@UseGuards(JwtAuthGuard)
export class VehiclePlanExportController {
  constructor(
    private readonly exportService: VehiclePlanExportService,
    private readonly prisma:        PrismaService,
  ) {}

  // Lines available for OSO export: every TransitLine of the plan's scope (not just the
  // ones currently loaded in the Gantt — see plan_oso_export_v1.md "Frontend"), flagged
  // with whether they have any BlockTrip in this plan yet. A variant prints on its parent's
  // sheet, so it's only listed when it runs on its own in this plan (A22C on weekends).
  // isSpecial (special plans — those with a base day type): the sheet has a line running on an
  // OSO of the plan's own day type. approvalRef: the OSO pinned to the line in this plan, which
  // names the file when it's exported alone.
  @Get('lines')
  async lines(@Param('id') id: string) {
    const db   = this.prisma as any
    const plan = await db.vehiclePlan.findUniqueOrThrow({ where: { id }, select: { scopeId: true, dayTypeId: true, baseDayTypeId: true } })

    const [lines, tripLines, specialLines, pins] = await Promise.all([
      db.transitLine.findMany({
        where:   { scopeId: plan.scopeId },
        select:  { id: true, code: true, name: true, parentLineId: true },
        orderBy: { code: 'asc' },
      }),
      db.blockTrip.findMany({
        where:    { vehicleBlock: { vehiclePlanId: id } },
        select:   { trip: { select: { route: { select: { lineId: true } } } } },
        distinct: ['tripId'],
      }),
      plan.baseDayTypeId
        ? db.vehiclePlanLine.findMany({ where: { vehiclePlanId: id, lineSchedule: { dayTypeId: plan.dayTypeId } }, select: { lineId: true } })
        : [],
      db.vehiclePlanLine.findMany({ where: { vehiclePlanId: id, lineScheduleId: { not: null } }, select: { lineId: true, lineSchedule: { select: { approvalRef: true } } } }),
    ])
    const approvalRefs = new Map<string, string>(pins.map((p: any) => [p.lineId, p.lineSchedule.approvalRef]))

    const linesWithTrips = new Set<string>(tripLines.map((bt: any) => bt.trip.route.lineId))
    const specialIds     = new Set<string>(specialLines.map((l: any) => l.lineId))
    const special        = new Set<string>(lines
      .filter((l: any) => specialIds.has(l.id) && linesWithTrips.has(l.id))
      .flatMap((l: any) => [l.id, ...(l.parentLineId ? [l.parentLineId] : [])]))
    return lines
      .filter((l: any) => !l.parentLineId || (linesWithTrips.has(l.id) && !linesWithTrips.has(l.parentLineId)))
      .map(({ parentLineId: _parentLineId, ...l }: any) => ({ ...l, hasTrips: linesWithTrips.has(l.id), isSpecial: special.has(l.id), approvalRef: approvalRefs.get(l.id) ?? null }))
  }

  @Post('export')
  async export(
    @Param('id') id: string,
    @Body('lineIds') lineIds: string[],
    @Body('format') format: 'xlsx' | 'pdf' = 'xlsx',
    @Res() res: Response,
  ) {
    const workbook   = await this.exportService.exportOso(id, lineIds)
    const xlsxBuffer = Buffer.from(await workbook.xlsx.writeBuffer())

    if (format === 'pdf') {
      const pdfBuffer = await convertXlsx(xlsxBuffer, 'pdf')
      res.setHeader('Content-Type', 'application/pdf')
      res.setHeader('Content-Disposition', 'attachment; filename="oso.pdf"')
      res.send(pdfBuffer)
      return
    }

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    res.setHeader('Content-Disposition', 'attachment; filename="oso.xlsx"')
    res.send(xlsxBuffer)
  }
}
