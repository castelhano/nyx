import { Controller, Get, Post, Param, Body, Query, Req, Sse, UseGuards, HttpCode, ForbiddenException } from '@nestjs/common'
import type { Observable } from 'rxjs'
import type { AuthUser } from '@nyx/types'
import { CaslAbilityFactory } from '../../../../../auth/casl.factory'
import { JwtOrQueryGuard } from '../../../../../auth/policies.guard'
import { VehiclePlanGoalService } from './vehicle-plan-goal.service'
import { VehiclePlanGoalJobsService } from './vehicle-plan-goal-jobs.service'

// Goal planning — docs/architecture/transit/goal-planning.md. The analysis only reads the plan; the
// generation rewrites the lines with cuts in a draft.
@Controller('transit/vehicle-plan')
@UseGuards(JwtOrQueryGuard)
export class VehiclePlanGoalController {
  constructor(
    private readonly goals:       VehiclePlanGoalService,
    private readonly jobs:        VehiclePlanGoalJobsService,
    private readonly caslFactory: CaslAbilityFactory,
  ) {}

  @Get(':id/goal/options')
  async options(@Req() req: { user?: AuthUser }, @Param('id') id: string) {
    await this.assert(req.user, 'read')
    return this.goals.options(id)
  }

  @Post(':id/goal/analyze')
  @HttpCode(200)
  async analyze(@Req() req: { user?: AuthUser }, @Param('id') id: string, @Body() body: unknown) {
    await this.assert(req.user, 'read')
    return this.goals.analyze(id, body)
  }

  // regenerates the lines with cuts in the plan (a draft) — a job: the progress comes over the stream
  @Post(':id/goal/generate/start')
  @HttpCode(200)
  async generateStart(@Req() req: { user?: AuthUser }, @Param('id') id: string, @Body() body: { jobId?: string } & Record<string, unknown>) {
    await this.assert(req.user, 'update')
    const { jobId, ...rest } = body ?? {}
    await this.jobs.start(id, jobId ?? '', rest, req.user?.id)
    return { ok: true }
  }

  // JwtOrQueryGuard: EventSource passes the JWT as ?token=
  @Sse(':id/goal/generate/stream')
  async generateStream(@Req() req: { user?: AuthUser }, @Query('jobId') jobId: string): Promise<Observable<{ data: string }>> {
    await this.assert(req.user, 'update')
    return this.jobs.stream(jobId)
  }

  private async assert(user: AuthUser | undefined, action: string): Promise<void> {
    if (!user) return
    const ability = await this.caslFactory.createForUser(user)
    if (!ability.can(action, 'VehiclePlan')) throw new ForbiddenException()
  }
}
