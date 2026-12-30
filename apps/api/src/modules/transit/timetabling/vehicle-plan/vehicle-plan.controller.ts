import { Controller, Post, Get, Put, Delete, Patch, Param, Body, Query, Req, UseGuards, HttpCode } from '@nestjs/common'
import { VehiclePlan, CreateVehiclePlanDto, UpdateVehiclePlanDto, vehiclePlanDiffSchema, previewLineScoreSchema } from '@nyx/schemas'
import type { AuthUser } from '@nyx/types'
import { BaseController } from '../../../../core/base.controller'
import { CaslAbilityFactory } from '../../../../auth/casl.factory'
import { JwtOrQueryGuard } from '../../../../auth/policies.guard'
import { VehiclePlanService } from './vehicle-plan.service'

// JwtOrQueryGuard at class level covers both normal Bearer-header auth and the JWT passed
// as ?token= (links/EventSource that can't set headers).
@Controller('transit/vehicle-plan')
@UseGuards(JwtOrQueryGuard)
export class VehiclePlanController extends BaseController<VehiclePlan, CreateVehiclePlanDto, UpdateVehiclePlanDto> {
  constructor(
    private readonly vehiclePlanService: VehiclePlanService,
    caslFactory: CaslAbilityFactory,
  ) {
    super(vehiclePlanService, caslFactory)
  }

  // ?ids=a,b[,c] — 2–3 plans of the same scope+dayType side by side
  @Get('compare')
  async comparePlans(@Req() req: any, @Query('ids') ids?: string) {
    await this.assertAbility(req.user, 'read')
    return this.vehiclePlanService.comparePlans(ids ? ids.split(',') : [])
  }

  // the plan's effective planning settings: { settings, isCustom, inherited }
  @Get(':id/settings')
  async getSettings(@Req() req: any, @Param('id') id: string) {
    await this.assertAbility(req.user, 'read')
    return this.vehiclePlanService.getSettingsView(id)
  }

  // "Customize" — copies the effective settings (Scope/global) into the plan
  @Post(':id/settings/customize')
  @HttpCode(200)
  async customizeSettings(@Req() req: any, @Param('id') id: string) {
    await this.assertAbility(req.user, 'update')
    return this.vehiclePlanService.customizeSettings(id)
  }

  @Put(':id/settings')
  async putSettings(@Req() req: any, @Param('id') id: string, @Body() dto: unknown) {
    await this.assertAbility(req.user, 'update')
    return this.vehiclePlanService.putSettings(id, dto)
  }

  // "Restore default" — goes back to inheriting Scope/global
  @Delete(':id/settings')
  async resetSettings(@Req() req: any, @Param('id') id: string) {
    await this.assertAbility(req.user, 'update')
    return this.vehiclePlanService.resetSettings(id)
  }

  @Post(':id/lines/:lineId/log-generation')
  @HttpCode(201)
  logGeneration(
    @Param('id')     id:          string,
    @Param('lineId') lineId:      string,
    @Body('dayTypeCode') dayTypeCode: string,
    @Body('output')      output:      unknown,
    @Req() req: any,
  ) {
    const user: { id: string } = req.user ?? {}
    return this.vehiclePlanService.logGeneration(id, lineId, dayTypeCode, output, user.id)
  }

  @Post(':id/lines/:lineId/preview-score')
  @HttpCode(200)
  previewLineScore(
    @Param('id')     id:     string,
    @Param('lineId') lineId: string,
    @Body() body: unknown,
  ) {
    const dto = previewLineScoreSchema.parse(body)
    return this.vehiclePlanService.previewLineScore(id, lineId, dto)
  }

  @Post(':id/lines/:lineId/preview-hourly')
  @HttpCode(200)
  previewLineHourly(
    @Param('id')     id:     string,
    @Param('lineId') lineId: string,
    @Body() body: unknown,
  ) {
    const dto = previewLineScoreSchema.parse(body)
    return this.vehiclePlanService.previewLineHourly(id, lineId, dto)
  }




  @Post(':id/duplicate')
  @HttpCode(201)
  duplicate(@Param('id') id: string, @Body() body?: { dayTypeId?: string }) {
    return this.vehiclePlanService.duplicate(id, body?.dayTypeId)
  }

  @Post(':id/activate')
  @HttpCode(200)
  activate(@Param('id') id: string, @Body('startDate') startDate: unknown, @Body('confirm') confirm?: boolean) {
    return this.vehiclePlanService.activate(id, startDate, confirm === true)
  }

  // Manual trigger for the full recalculation (VehiclePlanLine/VehicleBlock/VehiclePlan
  // summaries) — everywhere else it only runs as a side effect of an edit (apply-diff,
  // trip change, import, solve). Exposed as a grid row action (any status, including
  // ACTIVE) so a plan's numbers can be refreshed after a change to shared reference
  // data (e.g. TravelTimeMatrix, line metrics) without needing to touch the plan itself.
  @Post(':id/recalculate')
  @HttpCode(200)
  async recalculate(@Param('id') id: string) {
    await this.vehiclePlanService.recalculate(id)
    return { success: true }
  }

  // Single transactional entry point for the Gantt "Salvar" flow — replaces the old
  // add-trip/add-deadrun/add-interval/move-trip/deadruns/intervals/rescore endpoints.
  // See docs/proposal/vehicle-plan-summary-score-consolidation.md §2.4.
  @Patch(':id/apply-diff')
  @HttpCode(200)
  applyDiff(@Param('id') id: string, @Body() body: unknown) {
    const diff = vehiclePlanDiffSchema.parse(body)
    return this.vehiclePlanService.applyDiff(id, diff)
  }

  @Delete(':id/lines/:lineId')
  clearLine(@Param('id') id: string, @Param('lineId') lineId: string) {
    return this.vehiclePlanService.clearLine(id, lineId)
  }

  @Post(':id/lines/:lineId/sync-schedule')
  @HttpCode(200)
  syncLineSchedule(@Param('id') id: string, @Param('lineId') lineId: string) {
    return this.vehiclePlanService.syncLineSchedule(id, lineId)
  }

  @Post(':id/lines/:lineId/activate-new-schedule')
  @HttpCode(201)
  activateNewLineSchedule(
    @Param('id')     id:     string,
    @Param('lineId') lineId: string,
    @Body('approvalRef') approvalRef: string | undefined,
  ) {
    return this.vehiclePlanService.activateNewLineSchedule(id, lineId, approvalRef)
  }

  @Post(':id/lines/:lineId/schedules')
  @HttpCode(201)
  createLineSchedule(
    @Param('id')     id:     string,
    @Param('lineId') lineId: string,
    @Body() body: { approvalRef: string; notes?: string },
  ) {
    return this.vehiclePlanService.createLineSchedule(id, lineId, body)
  }

  // the same scope's plans (and their lines) a line can be copied from
  @Get(':id/copy-sources')
  async copySources(@Req() req: { user?: AuthUser }, @Param('id') id: string) {
    await this.assertAbility(req.user, 'read')
    return this.vehiclePlanService.getCopySources(id)
  }

  // body: { sourcePlanId, lineScheduleId } or { sourcePlanId, newSchedule: { approvalRef? } }
  @Post(':id/lines/:lineId/copy-from')
  @HttpCode(200)
  async copyLineFrom(
    @Req()           req:    { user?: AuthUser },
    @Param('id')     id:     string,
    @Param('lineId') lineId: string,
    @Body() body: { sourcePlanId?: string; lineScheduleId?: string; newSchedule?: { approvalRef?: string } },
  ) {
    await this.assertAbility(req.user, 'update')
    return this.vehiclePlanService.copyLineFrom(id, lineId, body ?? {})
  }

  // the trip groups' crew members: { bundleId: [{ id, code, name }] }
  @Get(':id/bundle-crew')
  async bundleCrew(@Req() req: { user?: AuthUser }, @Param('id') id: string) {
    await this.assertAbility(req.user, 'read')
    return this.vehiclePlanService.getBundleCrew(id)
  }

  // body: { bundleId, crewMemberIds } — in order of preference; [] clears
  @Put(':id/bundle-crew')
  @HttpCode(204)
  async setBundleCrew(@Req() req: { user?: AuthUser }, @Param('id') id: string, @Body() body: { bundleId?: string; crewMemberIds?: unknown }) {
    await this.assertAbility(req.user, 'update')
    await this.vehiclePlanService.setBundleCrew(id, body?.bundleId ?? '', Array.isArray(body?.crewMemberIds) ? body.crewMemberIds as string[] : [])
  }

  @Get(':id/gantt-data')
  getGanttData(@Param('id') id: string) {
    return this.vehiclePlanService.getGanttData(id)
  }

  // ?lineIds=a,b — omitted means every line of the plan with a pinned schedule
  @Get(':id/oso-departures')
  getOsoDepartures(@Param('id') id: string, @Query('lineIds') lineIds?: string) {
    return this.vehiclePlanService.getOsoDepartures(id, lineIds ? lineIds.split(',') : undefined)
  }

  // ?branchId= — only that operator's vehicles ('unassigned': the ones without an operator)
  @Get(':id/comparison')
  getPlanComparison(@Param('id') id: string, @Query('branchId') branchId?: string) {
    return this.vehiclePlanService.getPlanComparison(id, branchId || undefined)
  }

  // the lines this plan changed against the one it replaces
  @Get(':id/changes')
  async getPlanChanges(@Req() req: { user?: AuthUser }, @Param('id') id: string) {
    await this.assertAbility(req.user, 'read')
    return this.vehiclePlanService.getPlanChanges(id)
  }

  @Get(':id/lines/:lineId/comparison')
  getLineComparison(@Param('id') id: string, @Param('lineId') lineId: string) {
    return this.vehiclePlanService.getLineComparison(id, lineId)
  }

  @Get(':id/lines/:lineId/hourly')
  getLineHourlySeries(@Param('id') id: string, @Param('lineId') lineId: string) {
    return this.vehiclePlanService.getLineHourlySeries(id, lineId)
  }
}
