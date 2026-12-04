import { BadRequestException, Body, Controller, ForbiddenException, Get, HttpCode, Post, Req, UseGuards } from '@nestjs/common'
import type { z } from 'zod'
import { crewSyncApplySchema, crewSyncPreviewSchema, type CrewSyncPreview, type CrewSyncResult, type CrewSyncSourceInfo } from '@nyx/schemas'
import type { AuthUser } from '@nyx/types'
import { JwtAuthGuard } from '../../../../auth/policies.guard'
import { CaslAbilityFactory } from '../../../../auth/casl.factory'
import { CrewSyncService } from './crew-sync.service'

// The crew list's "Sincronizar". Reading needs CrewMember read; applying changes employees and
// crew members (and may create them). Every branch asked must be in the user's reach.
@Controller('transit/crew-member/sync')
@UseGuards(JwtAuthGuard)
export class CrewSyncController {
  constructor(
    private readonly sync:        CrewSyncService,
    private readonly caslFactory: CaslAbilityFactory,
  ) {}

  @Get('sources')
  async sources(@Req() req: { user: AuthUser }): Promise<CrewSyncSourceInfo[]> {
    await this.assert(req.user, [], ['read'])
    return this.sync.listSources(req.user)
  }

  @Post('preview')
  @HttpCode(200)
  async preview(@Req() req: { user: AuthUser }, @Body() body: unknown): Promise<CrewSyncPreview> {
    const dto = parse(crewSyncPreviewSchema, body)
    await this.assert(req.user, dto.branchIds, ['read'])
    return this.sync.preview(dto)
  }

  @Post('apply')
  @HttpCode(200)
  async apply(@Req() req: { user: AuthUser }, @Body() body: unknown): Promise<CrewSyncResult> {
    const dto = parse(crewSyncApplySchema, body)
    await this.assert(req.user, dto.branchIds, ['update', ...(dto.items.some(i => i.id.endsWith(':NEW')) ? ['create' as const] : [])])
    return this.sync.apply(dto, req.user)
  }

  private async assert(user: AuthUser, branchIds: string[], actions: ('read' | 'update' | 'create')[]): Promise<void> {
    const ability = await this.caslFactory.createForUser(user)
    for (const a of actions) {
      if (!ability.can(a, 'CrewMember') || (a !== 'read' && !ability.can(a, 'Employee'))) throw new ForbiddenException()
    }
    if (user.role !== 'admin' && branchIds.some(id => !user.branchIds.includes(id))) throw new ForbiddenException('Filial fora do seu acesso')
  }
}

function parse<T extends z.ZodType>(schema: T, body: unknown): z.infer<T> {
  const r = schema.safeParse(body)
  if (!r.success) throw new BadRequestException(r.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; '))
  return r.data
}
