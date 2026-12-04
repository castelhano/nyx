import { Controller, Get, Param, Query, Req, UseGuards } from '@nestjs/common'
import type { AuthUser } from '@nyx/types'
import { CalendarException, CreateCalendarExceptionDto, UpdateCalendarExceptionDto } from '@nyx/schemas'
import { BaseController } from '../../../../core/base.controller'
import { CaslAbilityFactory } from '../../../../auth/casl.factory'
import { JwtAuthGuard } from '../../../../auth/policies.guard'
import { CalendarExceptionService } from './calendar-exception.service'

@Controller('transit/line-calendar-exception')
@UseGuards(JwtAuthGuard)
export class CalendarExceptionController extends BaseController<CalendarException, CreateCalendarExceptionDto, UpdateCalendarExceptionDto> {
  constructor(
    private readonly calendarExceptionService: CalendarExceptionService,
    caslFactory: CaslAbilityFactory,
  ) {
    super(calendarExceptionService, caslFactory)
  }

  // the scope's month calendar screen
  @Get('calendar/:scopeId')
  async calendar(@Req() req: { user?: AuthUser }, @Param('scopeId') scopeId: string, @Query('from') from: string, @Query('to') to: string) {
    await this.assertAbility(req.user, 'read')
    return this.calendarExceptionService.calendar(scopeId, from, to)
  }
}
