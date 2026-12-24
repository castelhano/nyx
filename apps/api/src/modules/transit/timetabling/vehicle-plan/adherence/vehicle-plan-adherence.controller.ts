import { Controller, Get, Param, Query, Req, UseGuards, ForbiddenException } from '@nestjs/common'
import type { AuthUser } from '@nyx/types'
import { CaslAbilityFactory } from '../../../../../auth/casl.factory'
import { JwtOrQueryGuard } from '../../../../../auth/policies.guard'
import { VehiclePlanAdherenceService } from './vehicle-plan-adherence.service'

// Adherence — supply × demand per line of a plan, read-only on any status.
@Controller('transit/vehicle-plan')
@UseGuards(JwtOrQueryGuard)
export class VehiclePlanAdherenceController {
  constructor(
    private readonly adherence:   VehiclePlanAdherenceService,
    private readonly caslFactory: CaslAbilityFactory,
  ) {}

  @Get(':id/adherence')
  async analyze(@Req() req: { user?: AuthUser }, @Param('id') id: string, @Query() query: Record<string, unknown>) {
    await this.assert(req.user)
    return this.adherence.analyze(id, query)
  }

  private async assert(user: AuthUser | undefined): Promise<void> {
    if (!user) return
    const ability = await this.caslFactory.createForUser(user)
    if (!ability.can('read', 'VehiclePlan')) throw new ForbiddenException()
  }
}
