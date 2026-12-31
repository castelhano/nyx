import { Body, Controller, ForbiddenException, Get, Post, Query, Req, Res, UseGuards } from '@nestjs/common'
import type { Response } from 'express'
import type { AuthUser } from '@nyx/types'
import { CaslAbilityFactory } from '../../../../auth/casl.factory'
import { JwtAuthGuard } from '../../../../auth/policies.guard'
import { PassengerTimetableService } from './passenger-timetable.service'

@Controller('transit/passenger-timetable')
@UseGuards(JwtAuthGuard)
export class PassengerTimetableController {
  constructor(
    private readonly service:     PassengerTimetableService,
    private readonly caslFactory: CaslAbilityFactory,
  ) {}

  @Get('options')
  async options(@Req() req: { user: AuthUser }, @Query('date') date?: string, @Query('scopeId') scopeId?: string) {
    await this.assertCanRead(req.user)
    return this.service.options(date, scopeId)
  }

  @Post('export')
  async export(@Req() req: { user: AuthUser }, @Body() body: unknown, @Res() res: Response) {
    await this.assertCanRead(req.user)
    const { file, filename } = await this.service.render(body)
    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`)
    res.send(file)
  }

  private async assertCanRead(user: AuthUser) {
    const ability = await this.caslFactory.createForUser(user)
    if (!ability.can('read', 'VehiclePlan')) throw new ForbiddenException()
  }
}
