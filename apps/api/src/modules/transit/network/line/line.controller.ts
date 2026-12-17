import { Controller, Get, Post, Body, Query, UseGuards } from '@nestjs/common'
import { Line, CreateLineDto, UpdateLineDto } from '@nyx/schemas'
import { BaseController } from '../../../../core/base.controller'
import { CaslAbilityFactory } from '../../../../auth/casl.factory'
import { JwtAuthGuard } from '../../../../auth/policies.guard'
import { LineService } from './line.service'
import { CittatiTripsSource } from '../../../integrations/cittati/cittati-trips.source'

@Controller('transit/transit-line')
@UseGuards(JwtAuthGuard)
export class LineController extends BaseController<Line, CreateLineDto, UpdateLineDto> {
  constructor(
    private readonly lineService: LineService,
    private readonly cittatiTrips: CittatiTripsSource,
    caslFactory: CaslAbilityFactory,
  ) {
    super(lineService, caslFactory)
  }

  @Post('demand/apply')
  applyDemand(
    @Body() body: {
      dayTypeCode: string
      updates: Array<{ lineId: string; demand: Record<string, Record<string, number>> }>
    },
  ) {
    return this.lineService.applyDemand(body.dayTypeCode ?? '', body.updates ?? [])
  }

  @Post('windows/apply')
  applyWindows(
    @Body() body: {
      dayTypeCode: string
      updates: Array<{ lineId: string; windows: Record<string, unknown> }>
    },
  ) {
    return this.lineService.applyWindows(body.dayTypeCode ?? '', body.updates ?? [])
  }

  // GPS trips for the cycle-time review (cycle-map) — operators the Cittati BI knows
  @Get('cittati/companies')
  cittatiCompanies() {
    return this.cittatiTrips.companies()
  }

  @Get('cittati/trips')
  cittatiTripList(@Query('company') company: string, @Query('from') from: string, @Query('to') to: string) {
    return this.cittatiTrips.trips(company, from, to)
  }
}
