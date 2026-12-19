import { Body, Controller, ForbiddenException, Get, HttpCode, Param, Post, Put, Query, Req, UseGuards } from '@nestjs/common'
import type { AuthUser } from '@nyx/types'
import { JwtAuthGuard } from '../../../auth/policies.guard'
import { CaslAbilityFactory } from '../../../auth/casl.factory'
import { DemandReviewService, type DecisionInput } from './demand-review.service'

// The lines screen's "Revisar Demanda". Reading needs line read; running, deciding, confirming and
// applying to a day type change line demand, so they need line update.
@Controller('transit/demand-review')
@UseGuards(JwtAuthGuard)
export class DemandReviewController {
  constructor(
    private readonly reviews:     DemandReviewService,
    private readonly caslFactory: CaslAbilityFactory,
  ) {}

  @Get('operators')
  async operators(@Req() req: { user: AuthUser }) {
    await this.assert(req.user, 'read')
    return this.reviews.operators()
  }

  @Get()
  async list(@Req() req: { user: AuthUser }, @Query('operator') operator: string, @Query('from') from: string, @Query('to') to: string) {
    await this.assert(req.user, 'read')
    return this.reviews.list(operator, from, to)
  }

  @Post('run')
  @HttpCode(200)
  async run(@Req() req: { user: AuthUser }, @Body() body: { operator: string; days: string[] }) {
    await this.assert(req.user, 'update')
    return this.reviews.run(body?.operator ?? '', Array.isArray(body?.days) ? body.days : [])
  }

  @Post('apply')
  @HttpCode(200)
  async apply(@Req() req: { user: AuthUser }, @Body() body: { operator: string; dayTypeCode: string; days: string[] }) {
    await this.assert(req.user, 'update')
    return this.reviews.apply(body?.operator ?? '', body?.dayTypeCode ?? '', Array.isArray(body?.days) ? body.days : [])
  }

  @Get(':id')
  async get(@Req() req: { user: AuthUser }, @Param('id') id: string) {
    await this.assert(req.user, 'read')
    return this.reviews.get(id)
  }

  @Put(':id/decisions')
  async decisions(@Req() req: { user: AuthUser }, @Param('id') id: string, @Body() body: { decisions: DecisionInput[] }) {
    await this.assert(req.user, 'update')
    return this.reviews.saveDecisions(id, Array.isArray(body?.decisions) ? body.decisions : [])
  }

  @Post(':id/confirm')
  @HttpCode(200)
  async confirm(@Req() req: { user: AuthUser }, @Param('id') id: string) {
    await this.assert(req.user, 'update')
    return this.reviews.confirm(id)
  }

  private async assert(user: AuthUser, action: 'read' | 'update'): Promise<void> {
    const ability = await this.caslFactory.createForUser(user)
    if (!ability.can(action, 'Transit-line')) throw new ForbiddenException()
  }
}
