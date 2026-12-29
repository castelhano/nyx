import { BadRequestException, Body, Controller, ForbiddenException, HttpCode, Post, Req, Res, UseGuards } from '@nestjs/common'
import type { Response } from 'express'
import { dayOffPlanSchema } from '@nyx/schemas'
import type { AuthUser } from '@nyx/types'
import { JwtAuthGuard } from '../../../../auth/policies.guard'
import { CaslAbilityFactory } from '../../../../auth/casl.factory'
import { DayOffPlanService } from './day-off-plan.service'

// The crew list's "Planejar folgas". Reads only: needs CrewMember read on every branch asked.
@Controller('transit/crew-member/day-off-plan')
@UseGuards(JwtAuthGuard)
export class DayOffPlanController {
  constructor(
    private readonly plan:        DayOffPlanService,
    private readonly caslFactory: CaslAbilityFactory,
  ) {}

  @Post()
  @HttpCode(200)
  async ods(@Req() req: { user: AuthUser }, @Body() body: unknown, @Res() res: Response) {
    const r = dayOffPlanSchema.safeParse(body)
    if (!r.success) throw new BadRequestException(r.error.issues.map(i => i.message))
    const ability = await this.caslFactory.createForUser(req.user)
    if (!ability.can('read', 'CrewMember')) throw new ForbiddenException()
    if (req.user.role !== 'admin' && r.data.branchIds.some(id => !req.user.branchIds.includes(id))) throw new ForbiddenException('Filial fora do seu acesso')
    const { file, filename } = await this.plan.ods(r.data)
    res.setHeader('Content-Type', 'application/vnd.oasis.opendocument.spreadsheet')
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`)
    res.send(file)
  }
}
