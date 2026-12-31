import { Controller, ForbiddenException, Get, Param, Query, Req, Res, UseGuards } from '@nestjs/common'
import type { Response } from 'express'
import type { AuthUser } from '@nyx/types'
import { CaslAbilityFactory } from '../../../../../auth/casl.factory'
import { JwtAuthGuard } from '../../../../../auth/policies.guard'
import { LineReportService } from './line-report.service'

@Controller('transit/vehicle-plan/:id/lines/:lineId/report')
@UseGuards(JwtAuthGuard)
export class LineReportController {
  constructor(
    private readonly report:      LineReportService,
    private readonly caslFactory: CaslAbilityFactory,
  ) {}

  // ?compare=1 — adds the page against the plan in force
  @Get()
  async pdf(
    @Req() req: { user: AuthUser },
    @Param('id') id: string,
    @Param('lineId') lineId: string,
    @Res() res: Response,
    @Query('compare') compare?: string,
  ) {
    const ability = await this.caslFactory.createForUser(req.user)
    if (!ability.can('read', 'VehiclePlan')) throw new ForbiddenException()
    const { file, filename } = await this.report.render(id, lineId, { compare: compare === '1' })
    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`)
    res.send(file)
  }
}
