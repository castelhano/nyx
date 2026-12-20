import { BadRequestException, Body, Controller, ForbiddenException, Get, HttpCode, Post, Query, Req, Res, UseGuards } from '@nestjs/common'
import type { Response } from 'express'
import { fuGeipotRequestSchema, type FuCittatiDates, type FuGeipotRequest, type FuGeipotResult } from '@nyx/schemas'
import type { AuthUser } from '@nyx/types'
import { JwtAuthGuard } from '../../../../auth/policies.guard'
import { CaslAbilityFactory } from '../../../../auth/casl.factory'
import { FuGeipotService } from './fu-geipot.service'

// The lines screen's "Calcular FU". It shows the plans' fleet, so it needs what DOP needs.
@Controller('transit/fu-geipot')
@UseGuards(JwtAuthGuard)
export class FuGeipotController {
  constructor(
    private readonly fu:          FuGeipotService,
    private readonly caslFactory: CaslAbilityFactory,
  ) {}

  // the day of each type to read on Cittati — month: YYYY-MM
  @Get('cittati-dates')
  async cittatiDates(@Req() req: { user: AuthUser }, @Query('scopeId') scopeId: string, @Query('month') month: string): Promise<FuCittatiDates> {
    await this.assertRead(req.user)
    const r = fuGeipotRequestSchema.pick({ scopeId: true, month: true }).safeParse({ scopeId, month })
    if (!r.success) throw new BadRequestException(r.error.issues.map(i => i.message))
    return this.fu.cittatiDates(r.data.scopeId, r.data.month)
  }

  @Post()
  @HttpCode(200)
  async calculate(@Req() req: { user: AuthUser }, @Body() body: unknown): Promise<FuGeipotResult> {
    return this.fu.calculate(await this.check(req.user, body))
  }

  @Post('workbook')
  @HttpCode(200)
  async workbook(@Req() req: { user: AuthUser }, @Body() body: unknown, @Res() res: Response) {
    const request  = await this.check(req.user, body)
    const workbook = await this.fu.workbook(request)
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    res.setHeader('Content-Disposition', `attachment; filename="fu-geipot-${request.month}.xlsx"`)
    res.send(Buffer.from(await workbook.xlsx.writeBuffer()))
  }

  private async check(user: AuthUser, body: unknown): Promise<FuGeipotRequest> {
    await this.assertRead(user)
    const r = fuGeipotRequestSchema.safeParse(body)
    if (!r.success) throw new BadRequestException(r.error.issues.map(i => i.message))
    return r.data
  }

  private async assertRead(user: AuthUser): Promise<void> {
    const ability = await this.caslFactory.createForUser(user)
    if (!ability.can('read', 'Dop')) throw new ForbiddenException()
  }
}
