import { Injectable, Logger, NotFoundException, BadRequestException } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { randomUUID } from 'crypto'
import { PrismaService } from '../../../../prisma/prisma.service'
import { TransitGeneralConfigService }  from '../../settings/transit-general-config.service'
import { TransitPlanningConfigService } from '../../settings/transit-planning-config.service'
import { TransitCrewConfigService }     from '../../settings/transit-crew-config.service'
import { JobService } from '../../../core/job/job.service'
import { BaseService } from '../../../../core/base.service'
import { vehiclePlanSchema, VehiclePlan, CreateVehiclePlanDto, UpdateVehiclePlanDto, sameMarkings, planningSettingsSchema, type PlanningSettings, VEHICLE_TYPE_LABELS, VEHICLE_TYPES, isVehicleBlockIssuePending, lineDemandFor, type DayTypeCodes, type LineGenMetrics } from '@nyx/schemas'
import { generateDraftRef } from '../line-schedule/line-schedule.util'
import type { VehiclePlanConstraints, VehiclePlanSummary } from '@nyx/schemas'
import type { VehicleBlockSummary } from '@nyx/schemas'
import type { VehiclePlanLineSummary } from '@nyx/schemas'
import type { CrewPlanSummary } from '@nyx/schemas'
import type { VehiclePlanDiff } from '@nyx/schemas'
import type { GoalWindowChange, PreviewLineScoreDto, PlanActivationPreview, VehiclePlanGoal } from '@nyx/schemas'
import type { AuthUser } from '@nyx/types'
import { controlledBlocks, isUncontrolled, uncontrolledBranchIds, uncontrolledOperators } from '../controlled-operators'
import { buildAggregateFromPersisted, type BlockAggregate } from './scoring/block-aggregate'
import { scoreFromAggregates, buildLineAggregates, computeLineSummary, operatorShares, planPeakFleets, peakFleetByLine, type LineAggregateBlockInput } from './scoring/plan-scoring.calc'
import { attributeIdleKmByLine, type IdleTripInput, type IdleDeadrunInput } from './scoring/idle-km-rateio.calc'
import { applyAddAccess, applyAddReturn, applyMoveTrip, type DeadrunWindow } from './block-mutation.utils'
import { renumberBlocks } from './block-renumber.utils'
import { blockIssues, defaultIntervalMaxMinutes, planBundleSizes, planLineOperators, samePlaceRule, travelMinutesOf, vehicleStandRule } from './block-issues.utils'
import { beforeTripUpdate, afterTripUpdate, applyTripRemovals, dissolveBundlesOf, recomputeLineDrift, recomputeDriftForSchedules } from '../trip/trip-mutation.utils'
import { findIntervalIdsAnchoredToTrips } from './block-interval.utils'
import { findDeadrunIdsAnchoredToTrips } from './block-deadrun.utils'
import { validateNewBundles } from './trip-bundle.utils'
import { selectLineCopy } from './line-copy.utils'
import { planLineChanges, type ChangePlan, type LineGeneration } from './plan-changes.utils'
import { assertPlanDayTypes, pinnableDayTypeIds } from './plan-day-type.utils'
import { CrewPlanService } from '../crew-plan/crew-plan.service'
import { activationEffect, applyEffect, assertRetroactiveAllowed, dayOf, fmtDay, localToday, parseStartDate, toDbDate } from '../plan-validity'
import { uncoveredRequirementWarnings } from '../../network/line-service-requirement/line-service-requirement.util'

// Job.type of the schedule generators' log (logGeneration)
const LINE_GENERATION_JOB = 'line-schedule-generation'

// A trip patch touching any attribute kept in sync with the OSO's LineDeparture
// (docs/proposal/plan_oso_attribute_sync_v1.md).
function touchesSyncedAttributes(u: VehiclePlanDiff['tripUpdates'][number]): boolean {
  return u.stopPattern !== undefined || u.markings !== undefined || u.requiredVehicleType !== undefined
}

// The block rows recalculate() scores — shared with inheritedPlanScore()
// stands for "no operator" where blocks are keyed by branchId
const UNASSIGNED_BRANCH = 'unassigned'

const SCORING_BLOCK_INCLUDE = {
  blockTrips: {
    orderBy: { sequence: 'asc' },
    include: {
      trip: {
        select: {
          departureMinutes:    true,
          arrivalMinutes:      true,
          bundleId:            true,
          routeId:             true,
          route: {
            select: {
              lineId:                true,
              originLocalityId:      true,
              destinationLocalityId: true,
              direction:             true,
              homeDepotId:           true,
              line: { select: { metrics: true, vehicleTypes: true } },
            },
          },
        },
      },
    },
  },
  blockDeadruns: {
    select: {
      type:                  true,
      originLocalityId:      true,
      destinationLocalityId: true,
      departureMinutes:      true,
      arrivalMinutes:        true,
      bundleId:              true,
    },
  },
  blockIntervals: {
    select: { departureMinutes: true, arrivalMinutes: true, bundleId: true },
  },
} as const

@Injectable()
export class VehiclePlanService extends BaseService<VehiclePlan, CreateVehiclePlanDto, UpdateVehiclePlanDto> {
  private readonly logger = new Logger(VehiclePlanService.name)

  // Approximate peak bands used to consolidate cycle windows and bucket hourly
  // demand/supply for the line comparativo — see docs/proposal/linha-comparativo-simulacao-indicadores.md
  // dúvida 2 (rare per-line variation gets handled if/when it shows up).
  private readonly PEAK_MORNING:   [number, number] = [5.5, 8]
  private readonly PEAK_AFTERNOON: [number, number] = [15.5, 18]

  constructor(
    prisma: PrismaService,
    private readonly generalConfig:  TransitGeneralConfigService,
    private readonly planningConfig: TransitPlanningConfigService,
    private readonly crewConfig:     TransitCrewConfigService,
    private readonly jobService:     JobService,
    private readonly crewPlans:      CrewPlanService,
  ) {
    super(prisma, 'vehiclePlan', vehiclePlanSchema, 'transit')
  }

  protected override buildFilterWhere(query: Record<string, unknown>) {
    const { f_branchId, f_isCurrent, ...rest } = query as Record<string, string | undefined>
    // "Vigentes": a superseded plan stays until its end date, it may still be the one running
    const isCurrent = {
      OR: [
        { status: { in: ['DRAFT', 'ACTIVE'] } },
        { status: 'SUPERSEDED', validTo: { gte: toDbDate(localToday()) } },
      ],
    }
    return {
      ...super.buildFilterWhere(rest),
      ...(f_branchId ? { scope: { operators: { some: { branchId: f_branchId } } } } : {}),
      ...(f_isCurrent === 'true' ? isCurrent : f_isCurrent === 'false' ? { NOT: isCurrent } : {}),
    }
  }

  // summary/constraints/settings are only ever written by recalculate()/applyDiff — a
  // generic PATCH here must not be able to overwrite them directly (they'd go stale
  // with no isStale marker to signal it). See docs/proposal/vehicle-plan-summary-
  // score-consolidation.md §2.3.
  override async create(dto: CreateVehiclePlanDto, user?: AuthUser): Promise<VehiclePlan> {
    await assertPlanDayTypes(this.prisma, dto.dayTypeId, dto.baseDayTypeId)
    return super.create(dto, user)
  }

  // the day type (and base) are fixed at creation: the trips and the OSO pins depend on them
  override async update(id: string, dto: UpdateVehiclePlanDto, user?: AuthUser): Promise<VehiclePlan> {
    const { summary: _summary, constraints: _constraints, settings: _settings, dayTypeId, baseDayTypeId, ...rest } = dto as any
    if (dayTypeId !== undefined || baseDayTypeId !== undefined) {
      const plan = await this.prisma.vehiclePlan.findUnique({ where: { id }, select: { dayTypeId: true, baseDayTypeId: true } })
      if (!plan) throw new NotFoundException('VehiclePlan not found')
      if ((dayTypeId !== undefined && dayTypeId !== plan.dayTypeId) || (baseDayTypeId !== undefined && (baseDayTypeId ?? null) !== plan.baseDayTypeId)) {
        throw new BadRequestException('O tipo de dia do planejamento não pode ser alterado — duplique o planejamento para outro tipo de dia')
      }
    }
    return super.update(id, rest, user)
  }

  // Validation log for the per-line schedule generator (Fase 3, 100% client-side) —
  // not a real async job, just reuses the Job table as a queryable record of what
  // got generated (trips/blocks/frequency) while the algorithm is still being
  // tuned. See docs/proposal/vehicle-plan-fleet-window-redesign.md for context.
  async logGeneration(
    planId:      string,
    lineId:      string,
    dayTypeCode: string,
    output:      unknown,
    userId:      string,
  ): Promise<{ id: string }> {
    const job = await this.jobService.createJob({
      type:        LINE_GENERATION_JOB,
      domain:      'transit',
      resource:    'vehicle-plan',
      createdById: userId,
      input:       { planId, lineId, dayTypeCode },
    })
    await this.prisma.job.update({
      where: { id: job.id },
      data:  {
        status:      'COMPLETED',
        startedAt:   new Date(),
        completedAt: new Date(),
        durationMs:  0,
        output:      output as any,
      },
    })
    return { id: job.id }
  }

  // ── settings ───────────────────────────────────────────────────────────────
  // VehiclePlan.settings (full snapshot) ?? Settings(transit.planning, Scope) ?? global

  async resolveSettings(planId: string, db: any = this.prisma): Promise<{ settings: PlanningSettings; isCustom: boolean }> {
    const plan = await db.vehiclePlan.findUnique({ where: { id: planId }, select: { settings: true, scopeId: true } })
    if (!plan) throw new NotFoundException('VehiclePlan not found')
    if (plan.settings) return { settings: planningSettingsSchema.parse(plan.settings), isCustom: true }
    return { settings: await this.planningConfig.get(plan.scopeId), isCustom: false }
  }

  // For the plan's settings modal: the effective settings plus what the plan would inherit
  // (Scope/global) without its own copy — the modal diffs against it.
  async getSettingsView(id: string): Promise<{ settings: PlanningSettings; isCustom: boolean; inherited: PlanningSettings }> {
    const plan = await this.prisma.vehiclePlan.findUnique({ where: { id }, select: { scopeId: true } })
    if (!plan) throw new NotFoundException('VehiclePlan not found')
    const [{ settings, isCustom }, inherited] = await Promise.all([
      this.resolveSettings(id),
      this.planningConfig.get(plan.scopeId),
    ])
    return { settings, isCustom, inherited }
  }

  // "Customize": stores a full copy of the effective settings (Scope/global) in the plan
  async customizeSettings(id: string): Promise<{ settings: PlanningSettings; isCustom: boolean }> {
    const { settings } = await this.resolveSettings(id)
    await this.prisma.vehiclePlan.update({ where: { id }, data: { settings } })
    await this.recalculate(id)
    return { settings, isCustom: true }
  }

  async putSettings(id: string, dto: unknown): Promise<{ settings: PlanningSettings; isCustom: boolean }> {
    await this.findOne(id)
    const parsed = planningSettingsSchema.safeParse(dto)
    if (!parsed.success) throw new BadRequestException(parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`))
    await this.prisma.vehiclePlan.update({ where: { id }, data: { settings: parsed.data } })
    await this.recalculate(id)
    return { settings: parsed.data, isCustom: true }
  }

  // "Restore default": goes back to inheriting Scope/global live
  async resetSettings(id: string): Promise<{ settings: PlanningSettings; isCustom: boolean }> {
    await this.findOne(id)
    await this.prisma.vehiclePlan.update({ where: { id }, data: { settings: Prisma.DbNull } })
    await this.recalculate(id)
    return this.resolveSettings(id)
  }

  // The single write path for VehiclePlan.summary, VehiclePlanLine.summary and
  // VehicleBlock.summary (score included) — see docs/proposal/vehicle-plan-summary-
  // score-consolidation.md §2.1/§2.2. Recomputes every block with trips (not just
  // isStale ones): score is a function of the whole block set (mean/stdDev of
  // duration feed into it), so it can't be composed from a partial recalculation.
  // Accepts an optional transaction client so applyDiff can run this as the closing
  // step of its own atomic batch instead of opening a second transaction.
  async recalculate(planId: string, db: any = this.prisma): Promise<void> {
    const [plan, blocks, matrix, planLines, { settings: planningCfg }, maxStandMinutes, bundleSizes, lineOperators, samePlace, uncontrolled] = await Promise.all([
      db.vehiclePlan.findUnique({
        where:  { id: planId },
        select: { validTo: true, dayType: { select: { code: true } }, baseDayType: { select: { code: true } }, scope: { select: { operators: { select: { branchId: true, share: true } } } } },
      }),
      db.vehicleBlock.findMany({ where: { vehiclePlanId: planId }, include: SCORING_BLOCK_INCLUDE }),
      db.travelTimeMatrix.findMany(),
      db.vehiclePlanLine.findMany({
        where:  { vehiclePlanId: planId },
        select: { lineId: true },
      }),
      this.resolveSettings(planId, db),
      defaultIntervalMaxMinutes(db, this.generalConfig),
      planBundleSizes(db, planId),
      planLineOperators(db, planId),
      samePlaceRule(db, this.generalConfig),
      uncontrolledBranchIds(db, planId),
    ])
    const stand = await vehicleStandRule(db, this.generalConfig, planningCfg)

    if (!plan) return
    // a plan that already ended keeps the summary it ran with — recalculating would re-read
    // today's line data (e.g. TransitLine.metrics.extensionKm after a trajectory change) and
    // rewrite the km of days already operated
    if (plan.validTo && dayOf(plan.validTo) < localToday()) {
      throw new BadRequestException(`Plano encerrado em ${fmtDay(dayOf(plan.validTo))} — não pode mais ser recalculado`)
    }

    const matrixKm: Record<string, number> = {}
    for (const m of matrix) matrixKm[`${m.originId}:${m.destinationId}`] = m.distanceKm
    const travelMinutes = travelMinutesOf(matrix)

    const blocksWithTrips = blocks.filter((b: any) => b.blockTrips.length > 0)

    // ── VehiclePlanLine.summary — always recomputed in full from raw trip data ──
    // a special plan reads its base day type's demand for lines without one of their own
    const dayTypeCode = plan.dayType?.code
    const lineAgg      = buildLineAggregates(blocksWithTrips, matrixKm, [dayTypeCode, plan.baseDayType?.code], planningCfg.vehicleCapacity)

    // ── idle km rated to each line — see scoring/idle-km-rateio.calc.ts ─────────
    // A block belongs 100% to one empresa (VehicleBlock.branchId) — no rateio needed
    // between empresas, just tagging each block's per-line km with its branchId (or
    // 'unassigned' when the block has none).
    const idleKmByLine = new Map<string, number>()
    const kmByLineBranch = new Map<string, Map<string, { kmProdutiva: number; kmOciosa: number; trips: number; fleet: number }>>()
    for (const block of blocksWithTrips as any[]) {
      const productiveKmByLine = new Map<string, number>()
      const tripsByLine        = new Map<string, number>()
      const trips: IdleTripInput[] = []
      for (const bt of block.blockTrips as any[]) {
        const route  = bt.trip.route
        const extMetrics = route.line.metrics as { extensionKm?: Record<string, number> } | null
        const tripKm     = extMetrics?.extensionKm?.[route.direction]
          ?? matrixKm[`${route.originLocalityId}:${route.destinationLocalityId}`]
          ?? 0
        productiveKmByLine.set(route.lineId, (productiveKmByLine.get(route.lineId) ?? 0) + tripKm)
        tripsByLine.set(route.lineId, (tripsByLine.get(route.lineId) ?? 0) + 1)
        trips.push({ lineId: route.lineId, departureMinutes: bt.trip.departureMinutes, arrivalMinutes: bt.trip.arrivalMinutes })
      }
      const deadruns: IdleDeadrunInput[] = (block.blockDeadruns as any[]).map(dr => ({
        type:             dr.type,
        departureMinutes: dr.departureMinutes,
        km:               matrixKm[`${dr.originLocalityId}:${dr.destinationLocalityId}`] ?? 0,
      }))
      const idleForBlock = attributeIdleKmByLine(trips, deadruns, productiveKmByLine)
      for (const [lineId, km] of idleForBlock) idleKmByLine.set(lineId, (idleKmByLine.get(lineId) ?? 0) + km)

      const branchKey = block.branchId ?? 'unassigned'
      const lineIds   = new Set([...productiveKmByLine.keys(), ...idleForBlock.keys()])
      for (const lineId of lineIds) {
        let byBranch = kmByLineBranch.get(lineId)
        if (!byBranch) { byBranch = new Map(); kmByLineBranch.set(lineId, byBranch) }
        const entry = byBranch.get(branchKey) ?? { kmProdutiva: 0, kmOciosa: 0, trips: 0, fleet: 0 }
        entry.kmProdutiva += productiveKmByLine.get(lineId) ?? 0
        entry.kmOciosa    += idleForBlock.get(lineId) ?? 0
        entry.trips       += tripsByLine.get(lineId) ?? 0
        if (tripsByLine.has(lineId)) entry.fleet++
        byBranch.set(branchKey, entry)
      }
    }

    // ── VehicleBlock.summary + VehiclePlan.summary — from BlockAggregate ────────
    const resolvedCfg = planningCfg

    const lineSummaries = new Map<string, VehiclePlanLineSummary>()
    for (const { lineId } of planLines) {
      const byBranch = Array.from(kmByLineBranch.get(lineId)?.entries() ?? []).map(([branchKey, km]) => ({
        branchId: branchKey === 'unassigned' ? null : branchKey,
        ...km,
      }))
      lineSummaries.set(lineId, computeLineSummary(lineAgg.get(lineId), resolvedCfg.line, idleKmByLine.get(lineId) ?? 0, byBranch))
    }

    // the plan's own figures leave out the uncontrolled companies' vehicles; the lines' keep them
    // (the passenger sees one service)
    const ownBlocks = blocksWithTrips.filter((b: any) => !isUncontrolled(uncontrolled, b))
    const planTrips = ownBlocks.flatMap((b: any) =>
      b.blockTrips.map((bt: any) => ({
        departureMinutes: bt.trip.departureMinutes,
        arrivalMinutes:   bt.trip.arrivalMinutes,
      })),
    )
    const aggregates = blocksWithTrips.map((b: any) => buildAggregateFromPersisted(b, matrixKm))
    const ownAggregates = aggregates.filter((a: BlockAggregate) => !isUncontrolled(uncontrolled, a))
    const scored      = scoreFromAggregates(ownAggregates, planTrips, resolvedCfg, operatorShares(plan.scope.operators))

    const peakInput = (b: any) => ({
      trips:     b.blockTrips.map((bt: any) => ({ departureMinutes: bt.trip.departureMinutes, arrivalMinutes: bt.trip.arrivalMinutes, lineId: bt.trip.route.lineId })),
      deadruns:  b.blockDeadruns,
      intervals: b.blockIntervals,
    })
    const peakFleets = planPeakFleets(ownBlocks.map(peakInput))
    const blocksByBranch = new Map<string | null, any[]>()
    for (const b of blocksWithTrips) {
      const key = b.branchId ?? null
      blocksByBranch.set(key, [...(blocksByBranch.get(key) ?? []), b])
    }
    const peakFleetByBranch = [...blocksByBranch].map(([branchId, bs]) => {
      const { peakFleetMorning, peakFleetAfternoon } = planPeakFleets(bs.map(peakInput))
      return { branchId, peakFleetMorning, peakFleetAfternoon, byLine: peakFleetByLine(bs.map(peakInput)) }
    })
    const planSummary: VehiclePlanSummary = {
      ...scored, fleetCount: ownBlocks.length, ...peakFleets,
      peakFleetByLine: peakFleetByLine(ownBlocks.map(peakInput)), peakFleetByBranch,
    }

    await Promise.all([
      db.vehiclePlan.update({
        where: { id: planId },
        data:  { summary: planSummary, generatedAt: new Date() },
      }),
      ...Array.from(lineSummaries.entries()).map(([lineId, summary]) =>
        db.vehiclePlanLine.update({
          where: { vehiclePlanId_lineId: { vehiclePlanId: planId, lineId } },
          data:  { summary },
        })
      ),
      ...blocksWithTrips.map((block: any, i: number) => {
        const a = aggregates[i]
        const summary: VehicleBlockSummary = {
          totalMinutes:      a.totalMinutes,
          productiveMinutes: a.productiveMinutes,
          deadrunMinutes:    a.deadrunMinutes,
          totalKm:           a.deadrunKm + a.productiveKm,
          productiveKm:      a.productiveKm,
          deadrunKm:         a.deadrunKm,
        }
        const issues = blockIssues(block, maxStandMinutes, { bundleSizes, lineOperators, uncontrolledBranchIds: uncontrolled, travelMinutes, stand, samePlace })
        return db.vehicleBlock.update({ where: { id: block.id }, data: { summary, isStale: false, issues, hasIssues: issues.some(isVehicleBlockIssuePending) } })
      }),
      ...blocks
        .filter((b: any) => b.blockTrips.length === 0 && (b.isStale || b.hasIssues))
        .map((b: any) => db.vehicleBlock.update({ where: { id: b.id }, data: { isStale: false, issues: [], hasIssues: false } })),
    ])

    // crew plans built on this plan re-check their pieces against the edited blocks —
    // inside a transaction (applyDiff) this runs after commit instead, see applyDiff
    if (db === this.prisma) await this.crewPlans.recalculateForVehiclePlan(planId)
  }

  // Shared by previewLineScore/previewLineHourly/getLineHourlySeries.
  private async resolvePlanAndLine(planId: string, lineId: string) {
    const [plan, line] = await Promise.all([
      this.prisma.vehiclePlan.findUnique({
        where:  { id: planId },
        select: { dayType: { select: { code: true } }, baseDayType: { select: { code: true, name: true } } },
      }),
      this.prisma.transitLine.findUnique({
        where:  { id: lineId },
        select: { metrics: true },
      }),
    ])
    if (!plan) throw new NotFoundException('VehiclePlan not found')
    if (!line) throw new NotFoundException('Line not found')
    return { plan, line }
  }

  // '' shows up for fake pending blocks with no persisted block to inherit a
  // vehicleType from (useGanttEditor.ts mergedPlottedData) — falls back to STANDARD
  // instead of silently zeroing capacity/supply for the whole line.
  private resolveVehicleType(vehicleType: string | undefined): string {
    return vehicleType && (VEHICLE_TYPES as readonly string[]).includes(vehicleType) ? vehicleType : 'STANDARD'
  }

  // Stateless line-score preview — computes VehiclePlanLineSummary for a line's current
  // in-progress editing state (client sends the already-merged persisted+pending view —
  // see mergedPlottedData in useGanttEditor.ts — grouped by block), so the user can see
  // the score before deciding whether to save. No DB writes; reuses the exact same
  // buildLineAggregates/computeLineSummary pair recalculate() uses to write
  // VehiclePlanLine.summary — one formula, two entry points (persisted vs. preview).
  // No routeId needed: direction + localities (already present on both persisted and
  // pending trips in the merged view) are enough, sidestepping route-variant ambiguity.
  // Triggered by the client on modal open, not per-edit.
  async previewLineScore(planId: string, lineId: string, dto: PreviewLineScoreDto): Promise<VehiclePlanLineSummary> {
    const { plan, line } = await this.resolvePlanAndLine(planId, lineId)

    const pairs = new Map<string, { originId: string; destinationId: string }>()
    for (const b of dto.blocks) for (const t of b.trips) {
      pairs.set(`${t.originLocalityId}:${t.destinationLocalityId}`, { originId: t.originLocalityId, destinationId: t.destinationLocalityId })
    }
    const matrixRows = pairs.size > 0
      ? await this.prisma.travelTimeMatrix.findMany({ where: { OR: Array.from(pairs.values()) } })
      : []
    const matrixKm: Record<string, number> = {}
    for (const m of matrixRows) matrixKm[`${m.originId}:${m.destinationId}`] = m.distanceKm

    const blockInputs: LineAggregateBlockInput[] = dto.blocks.map(b => ({
      id:          b.id,
      vehicleType: this.resolveVehicleType(b.vehicleType),
      blockTrips:  b.trips.map(t => ({
        trip: {
          departureMinutes: t.departureMinutes,
          arrivalMinutes:   t.arrivalMinutes,
          route: {
            lineId,
            originLocalityId:      t.originLocalityId,
            destinationLocalityId: t.destinationLocalityId,
            direction:             t.direction,
            line:                  { metrics: line.metrics },
          },
        },
      })),
    }))

    const { settings: planningCfg } = await this.resolveSettings(planId)

    const lineAgg = buildLineAggregates(blockInputs, matrixKm, [plan.dayType?.code, plan.baseDayType?.code], planningCfg.vehicleCapacity)
    return computeLineSummary(lineAgg.get(lineId), planningCfg.line)
  }

  // ── trip groups' crew members (constraints.bundleCrew) ───────────────────────

  // bundleId → the crew members, in order and named — groups no longer in the plan left out
  // each live group's crew members, in order — with a warning when the group can't fit in one's
  // current shift (no duty holding it could start at or after the shift's floor and end by its
  // ceiling)
  async getBundleCrew(id: string): Promise<Record<string, { id: string; code: string; name: string; warning?: string }[]>> {
    const plan = await this.prisma.vehiclePlan.findUnique({ where: { id }, select: { constraints: true } })
    if (!plan) throw new NotFoundException('VehiclePlan not found')
    const map = (plan.constraints as VehiclePlanConstraints | null)?.bundleCrew ?? {}
    const span = new Map<string, { start: number; end: number }>()
    for (const t of await this.prisma.transitTrip.findMany({
      where: { vehiclePlanId: id, bundleId: { in: Object.keys(map) } }, select: { bundleId: true, departureMinutes: true, arrivalMinutes: true },
    })) {
      const w = span.get(t.bundleId!)
      span.set(t.bundleId!, { start: Math.min(w?.start ?? Infinity, t.departureMinutes), end: Math.max(w?.end ?? -Infinity, t.arrivalMinutes) })
    }
    const today = new Date(new Date().toISOString().slice(0, 10))
    const members = new Map((await this.prisma.crewMember.findMany({
      where:  { id: { in: [...new Set(Object.values(map).flat())] } },
      select: {
        id: true, employee: { select: { code: true, fullName: true, preferredName: true } },
        shifts: {
          where:  { validFrom: { lte: today }, OR: [{ validTo: null }, { validTo: { gte: today } }] },
          select: { shift: { select: { code: true, startFloor: true, endCeiling: true } } }, take: 1,
        },
      },
    })).map(m => [m.id, m]))
    const clock = (x: number) => `${String(Math.floor(x / 60) % 24).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`
    return Object.fromEntries([...span].map(([b, w]) => [b, (map[b] ?? []).flatMap(x => {
      const m = members.get(x)
      if (!m) return []
      const shift = m.shifts[0]?.shift
      const warning = !shift ? 'sem turno'
        : w.start < shift.startFloor || w.end > shift.endCeiling ? `fora do turno ${shift.code} (grupo ${clock(w.start)}–${clock(w.end)})` : undefined
      return [{ id: m.id, code: m.employee.code, name: m.employee.preferredName || m.employee.fullName, ...(warning ? { warning } : {}) }]
    })]))
  }

  // a group's crew members, in order ([] clears) — a preference, so any plan status takes it
  async setBundleCrew(id: string, bundleId: string, crewMemberIds: string[]): Promise<void> {
    const plan = await this.prisma.vehiclePlan.findUnique({ where: { id }, select: { constraints: true } })
    if (!plan) throw new NotFoundException('VehiclePlan not found')
    if (!bundleId || !(await this.prisma.transitTrip.findFirst({ where: { vehiclePlanId: id, bundleId }, select: { id: true } }))) {
      throw new BadRequestException('Grupo de viagens não encontrado no plano — grave o plano antes')
    }
    const ids = [...new Set(crewMemberIds.filter(x => typeof x === 'string' && x))]
    if (ids.length && (await this.prisma.crewMember.count({ where: { id: { in: ids } } })) !== ids.length) throw new BadRequestException('Operador não encontrado')
    const constraints = (plan.constraints ?? {}) as VehiclePlanConstraints
    const { [bundleId]: _old, ...rest } = constraints.bundleCrew ?? {}
    const bundleCrew = ids.length ? { ...rest, [bundleId]: ids } : rest
    await this.prisma.vehiclePlan.update({ where: { id }, data: { constraints: { ...constraints, bundleCrew } } })
  }

  // dayTypeId: the copy's day type — the source's (plain copy) or, from a conventional plan, a day
  // type without pattern: the copy becomes a special plan based on the source's day type, its
  // lines keeping the source's OSOs (docs/architecture/transit/day-types.md)
  async duplicate(planId: string, dayTypeId?: string): Promise<VehiclePlan> {
    const plan = await (this.prisma as any).vehiclePlan.findUnique({
      where:   { id: planId },
      include: {
        lines:  { select: { lineId: true, lineScheduleId: true, isDrifted: true, hasAttributeDrift: true, summary: true } },
        blocks: {
          include: {
            blockTrips: {
              select: {
                sequence: true,
                trip: {
                  select: {
                    id: true, routeId: true,
                    departureMinutes: true, arrivalMinutes: true,
                    requiredVehicleType: true, stopPattern: true, constraints: true, notes: true, markings: true, bundleId: true,
                  },
                },
              },
            },
            blockDeadruns:  { select: { type: true, originLocalityId: true, destinationLocalityId: true, departureMinutes: true, arrivalMinutes: true, bundleId: true } },
            blockIntervals: { select: { intervalTypeId: true, departureMinutes: true, arrivalMinutes: true, bundleId: true } },
          },
        },
      },
    })
    if (!plan) throw new NotFoundException('VehiclePlan not found')

    const special = !!dayTypeId && dayTypeId !== plan.dayTypeId
    const target  = special
      ? { dayTypeId: dayTypeId!, baseDayTypeId: plan.dayTypeId as string }
      : { dayTypeId: plan.dayTypeId as string, baseDayTypeId: plan.baseDayTypeId as string | null }
    let suffix = 'cópia'
    if (special) {
      const [source, dest] = await Promise.all([
        this.prisma.dayType.findUnique({ where: { id: plan.dayTypeId }, select: { pattern: true } }),
        this.prisma.dayType.findUnique({ where: { id: dayTypeId }, select: { name: true } }),
      ])
      if (!source?.pattern) throw new BadRequestException('Só um planejamento de tipo de dia convencional pode ser duplicado para outro tipo de dia')
      await assertPlanDayTypes(this.prisma, target.dayTypeId, target.baseDayTypeId)
      suffix = dest!.name
    }

    return this.prisma.$transaction(async tx => {
      const newPlan = await tx.vehiclePlan.create({
        data: {
          scopeId:       plan.scopeId,
          dayTypeId:     target.dayTypeId,
          baseDayTypeId: target.baseDayTypeId,
          // a copy is told apart from its source (same rule as the crew plan's duplicate)
          description: plan.description ? `${plan.description} (${suffix})` : suffix.charAt(0).toUpperCase() + suffix.slice(1),
          status:      'DRAFT',
          settings:    plan.settings    ?? undefined,
          summary:     plan.summary     ?? undefined,
          generatedAt: plan.generatedAt ?? undefined,
          constraints: plan.constraints ?? undefined,
          // notes (the scenario's purpose) stay behind — each copy states its own
        },
      })

      if (plan.lines.length > 0) {
        await tx.vehiclePlanLine.createMany({
          // the copy diverges from its OSO exactly as the source does
          data: plan.lines.map((l: any) => ({
            vehiclePlanId: newPlan.id, lineId: l.lineId, lineScheduleId: l.lineScheduleId ?? undefined,
            isDrifted: l.isDrifted, hasAttributeDrift: l.hasAttributeDrift, summary: l.summary ?? undefined,
          })),
        })
      }

      // Build a map of original tripId → new tripId to deduplicate trips that
      // appear in more than one block (e.g. after manual reassignments).
      const tripIdMap = new Map<string, string>()
      // each group gets its own id in the copy
      const bundleIdMap = new Map<string, string>()
      const copyBundle = (id: string | null) => {
        if (!id) return undefined
        if (!bundleIdMap.has(id)) bundleIdMap.set(id, randomUUID())
        return bundleIdMap.get(id)
      }

      // ids made here so each table is written with one createMany — one insert per trip
      // ran past the transaction's timeout on large plans
      const blockRows:    any[] = []
      const tripRows:     any[] = []
      const blockTripRows: { vehicleBlockId: string; tripId: string; sequence: number }[] = []
      const deadrunRows:  any[] = []
      const intervalRows: any[] = []

      for (const block of plan.blocks) {
        const newBlockId = randomUUID()
        blockRows.push({
          id:            newBlockId,
          vehiclePlanId: newPlan.id,
          branchId:      block.branchId ?? undefined,
          blockNumber:   block.blockNumber,
          depotId:       block.depotId,
          vehicleType:   block.vehicleType,
          summary:       block.summary ?? undefined,
          constraints:   block.constraints ?? undefined,
          issues:        block.issues ?? undefined,
          hasIssues:     block.hasIssues,
        })

        for (const bt of block.blockTrips as any[]) {
          const origId = bt.trip.id
          if (!tripIdMap.has(origId)) {
            const newTripId = randomUUID()
            tripRows.push({
              id:                  newTripId,
              vehiclePlanId:       newPlan.id,
              routeId:             bt.trip.routeId,
              // the trips run on the copy's day type; the line's pin says which OSO governs them
              dayTypeId:           target.dayTypeId,
              departureMinutes:    bt.trip.departureMinutes,
              arrivalMinutes:      bt.trip.arrivalMinutes,
              requiredVehicleType: bt.trip.requiredVehicleType ?? undefined,
              stopPattern:         bt.trip.stopPattern ?? undefined,
              constraints:         bt.trip.constraints ?? undefined,
              notes:               bt.trip.notes ?? undefined,
              markings:            bt.trip.markings ?? undefined,
              bundleId:            copyBundle(bt.trip.bundleId),
            })
            tripIdMap.set(origId, newTripId)
          }
          blockTripRows.push({ vehicleBlockId: newBlockId, tripId: tripIdMap.get(origId)!, sequence: bt.sequence })
        }

        for (const d of block.blockDeadruns as any[]) {
          deadrunRows.push({
            vehicleBlockId:        newBlockId,
            type:                  d.type,
            originLocalityId:      d.originLocalityId,
            destinationLocalityId: d.destinationLocalityId,
            departureMinutes:      d.departureMinutes,
            arrivalMinutes:        d.arrivalMinutes,
            bundleId:              copyBundle(d.bundleId),
          })
        }

        for (const bi of block.blockIntervals as any[]) {
          intervalRows.push({
            vehicleBlockId:   newBlockId,
            intervalTypeId:   bi.intervalTypeId,
            departureMinutes: bi.departureMinutes,
            arrivalMinutes:   bi.arrivalMinutes,
            bundleId:         copyBundle(bi.bundleId),
          })
        }
      }

      if (blockRows.length)     await tx.vehicleBlock.createMany({ data: blockRows })
      if (tripRows.length)      await tx.transitTrip.createMany({ data: tripRows })
      if (blockTripRows.length) await tx.blockTrip.createMany({ data: blockTripRows })
      if (deadrunRows.length)   await (tx as any).blockDeadrun.createMany({ data: deadrunRows })
      if (intervalRows.length)  await (tx as any).blockInterval.createMany({ data: intervalRows })

      // the groups' crew members follow their groups' new ids
      const bundleCrew = (plan.constraints as VehiclePlanConstraints | null)?.bundleCrew
      if (bundleCrew) {
        const remapped = Object.fromEntries(Object.entries(bundleCrew).flatMap(([id, crew]) => (bundleIdMap.has(id) ? [[bundleIdMap.get(id)!, crew]] : [])))
        await tx.vehiclePlan.update({ where: { id: newPlan.id }, data: { constraints: { ...(plan.constraints as object), bundleCrew: remapped } } })
      }

      return newPlan as unknown as VehiclePlan
    }, { timeout: 60_000 })
  }

  // "Copiar de outro planejamento" — the plans of the same scope a line can be copied from
  async getCopySources(planId: string) {
    const plan = await this.prisma.vehiclePlan.findUnique({ where: { id: planId }, select: { scopeId: true } })
    if (!plan) throw new NotFoundException('VehiclePlan not found')
    const plans = await this.prisma.vehiclePlan.findMany({
      where:   { scopeId: plan.scopeId, id: { not: planId }, lines: { some: {} } },
      orderBy: { createdAt: 'desc' },
      select:  {
        id: true, description: true, status: true, validFrom: true,
        dayType: { select: { id: true, name: true } },
        lines:   { select: { lineId: true, line: { select: { code: true, name: true } } } },
      },
    })
    return plans.map(p => ({
      ...p,
      lines: p.lines.map(l => ({ lineId: l.lineId, code: l.line.code, name: l.line.name })).sort((a, b) => a.code.localeCompare(b.code, 'pt-BR')),
    }))
  }

  // Copies one line's blocks from another plan of the same scope (any day type) into this one,
  // replacing what the line has here — its trips only, with the deadruns, intervals and trip
  // groups (and their crew members) that still make sense without the other lines' trips (see
  // line-copy.utils.ts). The line is pinned to the chosen OSO of this plan's day type, or to a
  // new DRAFT one seeded from the copied trips.
  async copyLineFrom(
    planId: string,
    lineId: string,
    dto:    { sourcePlanId?: string; lineScheduleId?: string; newSchedule?: { approvalRef?: string } },
  ): Promise<{ blocks: number; trips: number; dissolvedBundles: { blockNumber: number; start: number }[]; lineScheduleId: string }> {
    const [plan, source] = await Promise.all([
      this.prisma.vehiclePlan.findUnique({ where: { id: planId }, select: { id: true, scopeId: true, dayTypeId: true, baseDayTypeId: true, status: true, constraints: true } }),
      dto.sourcePlanId ? this.prisma.vehiclePlan.findUnique({ where: { id: dto.sourcePlanId }, select: { id: true, scopeId: true, constraints: true } }) : null,
    ])
    if (!plan) throw new NotFoundException('VehiclePlan not found')
    if (plan.status !== 'DRAFT') throw new BadRequestException('Only DRAFT plans can be modified')
    if (!source || source.id === planId) throw new BadRequestException('Planejamento de origem inválido')
    if (source.scopeId !== plan.scopeId) throw new BadRequestException('O planejamento de origem é de outro escopo')

    const approvalRef = dto.newSchedule?.approvalRef?.trim()
    if (dto.lineScheduleId) {
      const schedule = await this.prisma.lineSchedule.findUnique({ where: { id: dto.lineScheduleId }, select: { lineId: true, dayTypeId: true, status: true } })
      if (!schedule || schedule.lineId !== lineId || !pinnableDayTypeIds(plan).includes(schedule.dayTypeId)) throw new BadRequestException('OSO não é desta linha e tipo de dia')
      if (schedule.status !== 'DRAFT' && schedule.status !== 'APPROVED') throw new BadRequestException('OSO substituída ou arquivada')
    } else if (!dto.newSchedule) {
      throw new BadRequestException('Escolha a OSO a vincular')
    } else if (approvalRef && await this.prisma.lineSchedule.findFirst({ where: { lineId, dayTypeId: plan.dayTypeId, approvalRef }, select: { id: true } })) {
      throw new BadRequestException(`OSO ${approvalRef} já existe para esta linha e tipo de dia`)
    }

    const sourceBlocks = await this.prisma.vehicleBlock.findMany({
      where:   { vehiclePlanId: source.id, blockTrips: { some: { trip: { route: { lineId } } } } },
      orderBy: { blockNumber: 'asc' },
      include: {
        blockTrips: {
          orderBy: { sequence: 'asc' },
          select:  {
            sequence: true,
            trip: {
              select: {
                id: true, routeId: true, departureMinutes: true, arrivalMinutes: true,
                requiredVehicleType: true, stopPattern: true, constraints: true, notes: true, markings: true, bundleId: true,
                route: { select: { lineId: true } },
              },
            },
          },
        },
        blockDeadruns:  { select: { id: true, type: true, originLocalityId: true, destinationLocalityId: true, departureMinutes: true, arrivalMinutes: true, bundleId: true } },
        blockIntervals: { select: { id: true, intervalTypeId: true, departureMinutes: true, arrivalMinutes: true, bundleId: true } },
      },
    })
    if (sourceBlocks.length === 0) throw new BadRequestException('A linha não tem carros no planejamento de origem')

    const sourceCrew = (source.constraints as VehiclePlanConstraints | null)?.bundleCrew ?? {}
    let trips = 0
    const dissolvedBundles: { blockNumber: number; start: number }[] = []

    await this.prisma.$transaction(async tx => {
      const current = await tx.transitTrip.findMany({ where: { vehiclePlanId: planId, route: { lineId } }, select: { id: true } })
      await this.removeTripsFromPlan(planId, current.map(t => t.id), tx)

      // numbered on from the plan's highest, in the source's order
      const numbers = (await tx.vehicleBlock.findMany({ where: { vehiclePlanId: planId }, select: { blockNumber: true } })).map(b => b.blockNumber)
      let nextNumber = Math.max(0, ...numbers) + 1
      const tripIdMap   = new Map<string, string>()
      const bundleIdMap = new Map<string, string>()
      const copyBundle  = (id: string | null, kept: Set<string>) => {
        if (!id || !kept.has(id)) return undefined
        if (!bundleIdMap.has(id)) bundleIdMap.set(id, randomUUID())
        return bundleIdMap.get(id)
      }

      for (const block of sourceBlocks) {
        const sel = selectLineCopy({
          trips:     block.blockTrips.map(bt => ({ ...bt.trip, lineId: bt.trip.route.lineId })),
          deadruns:  block.blockDeadruns,
          intervals: block.blockIntervals,
        }, lineId)

        const blockNumber = nextNumber++
        for (const d of sel.dissolved) dissolvedBundles.push({ blockNumber, start: d.start })

        const newBlock = await tx.vehicleBlock.create({
          data: {
            vehiclePlanId: planId,
            branchId:      block.branchId ?? undefined,
            blockNumber,
            depotId:       block.depotId,
            vehicleType:   block.vehicleType,
            constraints:   block.constraints ?? undefined,
          },
        })

        const blockTrips: { vehicleBlockId: string; tripId: string; sequence: number }[] = []
        // numbered by time — the source's sequence isn't always chronological
        const copied = block.blockTrips.filter(bt => sel.tripIds.has(bt.trip.id)).sort((a, b) => a.trip.departureMinutes - b.trip.departureMinutes)
        for (const { trip } of copied) {
          if (!tripIdMap.has(trip.id)) {
            const created = await tx.transitTrip.create({
              data: {
                vehiclePlanId:       planId,
                routeId:             trip.routeId,
                dayTypeId:           plan.dayTypeId,
                departureMinutes:    trip.departureMinutes,
                arrivalMinutes:      trip.arrivalMinutes,
                requiredVehicleType: trip.requiredVehicleType ?? undefined,
                stopPattern:         trip.stopPattern,
                constraints:         trip.constraints ?? undefined,
                notes:               trip.notes ?? undefined,
                markings:            trip.markings ?? undefined,
                bundleId:            copyBundle(trip.bundleId, sel.keptBundleIds),
              },
            })
            tripIdMap.set(trip.id, created.id)
            trips++
          }
          blockTrips.push({ vehicleBlockId: newBlock.id, tripId: tripIdMap.get(trip.id)!, sequence: blockTrips.length + 1 })
        }
        await tx.blockTrip.createMany({ data: blockTrips })

        const deadruns = block.blockDeadruns.filter(d => sel.deadrunIds.has(d.id))
        if (deadruns.length > 0) {
          await tx.blockDeadrun.createMany({
            data: deadruns.map(d => ({
              vehicleBlockId:        newBlock.id,
              type:                  d.type,
              originLocalityId:      d.originLocalityId,
              destinationLocalityId: d.destinationLocalityId,
              departureMinutes:      d.departureMinutes,
              arrivalMinutes:        d.arrivalMinutes,
              bundleId:              copyBundle(d.bundleId, sel.keptBundleIds),
            })),
          })
        }

        const intervals = block.blockIntervals.filter(i => sel.intervalIds.has(i.id))
        if (intervals.length > 0) {
          await tx.blockInterval.createMany({
            data: intervals.map(i => ({
              vehicleBlockId:   newBlock.id,
              intervalTypeId:   i.intervalTypeId,
              departureMinutes: i.departureMinutes,
              arrivalMinutes:   i.arrivalMinutes,
              bundleId:         copyBundle(i.bundleId, sel.keptBundleIds),
            })),
          })
        }
      }

      // the copied groups' crew members follow their new ids, next to this plan's own
      const copiedCrew = Object.fromEntries([...bundleIdMap].flatMap(([from, to]) => (sourceCrew[from] ? [[to, sourceCrew[from]]] : [])))
      if (Object.keys(copiedCrew).length > 0) {
        const constraints = (plan.constraints ?? {}) as VehiclePlanConstraints
        await tx.vehiclePlan.update({ where: { id: planId }, data: { constraints: { ...constraints, bundleCrew: { ...constraints.bundleCrew, ...copiedCrew } } } })
      }

      const pin = { lineScheduleId: dto.lineScheduleId ?? null, isDrifted: false, hasAttributeDrift: false }
      await tx.vehiclePlanLine.upsert({
        where:  { vehiclePlanId_lineId: { vehiclePlanId: planId, lineId } },
        create: { vehiclePlanId: planId, lineId, ...pin },
        update: pin,
      })
      await recomputeLineDrift(tx, planId, lineId)
    }, { timeout: 60_000 })

    const lineScheduleId = dto.lineScheduleId ?? (await this.activateNewLineSchedule(planId, lineId, approvalRef)).id
    await this.recalculate(planId)

    return { blocks: sourceBlocks.length, trips, dissolvedBundles, lineScheduleId }
  }

  async remove(id: string): Promise<void> {
    const plan = await this.prisma.vehiclePlan.findUnique({ where: { id } })
    if (!plan) throw new NotFoundException('VehiclePlan not found')
    if (plan.status !== 'DRAFT') throw new BadRequestException('Only DRAFT plans can be deleted')

    
      await this.prisma.$transaction(async tx => {
      await tx.blockTrip.deleteMany({ where: { vehicleBlock: { vehiclePlanId: id } } })
      await tx.vehicleBlock.deleteMany({ where: { vehiclePlanId: id } })
      await tx.vehiclePlanLine.deleteMany({ where: { vehiclePlanId: id } })
      await tx.vehiclePlan.delete({ where: { id } })
    })
  }

  // Shared by applyDiff's 'adds'/'moves' processing — resolves an existing block by id
  // (scoped to this plan) or spawns a new one. A new block's empresa: the line's when it has a
  // single operator (LineOperator), else that of refBlockId (the block a move pulled its trips
  // from), else the scope's single empresa, else none (NO_COMPANY flags it). Its depot: the ref
  // block's, else the route's home depot, else the one the plan's blocks of that empresa use the
  // most — always among the depots the empresa may use (DepotConfig.operators), else the first.
  private async resolveOrCreateBlock(
    tx: any, planId: string, blockId?: string, refBlockId?: string, origin?: { lineId: string; homeDepotId: string | null },
    // a new block's depot, empresa and vehicle type as proposed by the solver — taken as they are
    proposed?: { depotId: string; branchId: string | null; vehicleType: string },
  ): Promise<string> {
    if (blockId) {
      const block = await tx.vehicleBlock.findFirst({ where: { id: blockId, vehiclePlanId: planId }, select: { id: true } })
      if (!block) throw new NotFoundException('VehicleBlock not found in this plan')
      return block.id
    }
    if (proposed) {
      const [lastBlock, depot] = await Promise.all([
        tx.vehicleBlock.findFirst({ where: { vehiclePlanId: planId }, orderBy: { blockNumber: 'desc' }, select: { blockNumber: true } }),
        tx.transitLocality.findFirst({ where: { id: proposed.depotId, isDepot: true }, select: { id: true } }),
      ])
      if (!depot) throw new BadRequestException('Depósito proposto não encontrado')
      const created = await tx.vehicleBlock.create({
        data: { vehiclePlanId: planId, blockNumber: (lastBlock?.blockNumber ?? 0) + 1, depotId: proposed.depotId, branchId: proposed.branchId, vehicleType: proposed.vehicleType },
      })
      return created.id
    }

    const [lastBlock, refBlock, lineOperators] = await Promise.all([
      tx.vehicleBlock.findFirst({ where: { vehiclePlanId: planId }, orderBy: { blockNumber: 'desc' }, select: { blockNumber: true } }),
      refBlockId ? tx.vehicleBlock.findFirst({ where: { id: refBlockId, vehiclePlanId: planId }, select: { depotId: true, branchId: true } }) : null,
      origin ? tx.lineOperator.findMany({ where: { lineId: origin.lineId }, select: { branchId: true }, take: 2 }) : [],
    ])
    const branchId: string | null = lineOperators.length === 1
      ? lineOperators[0].branchId
      : refBlock ? refBlock.branchId : await this.singleScopeBranchId(tx, planId)

    const depots: { id: string; depot: unknown }[] = await tx.transitLocality.findMany({ where: { isDepot: true }, orderBy: { name: 'asc' }, select: { id: true, depot: true } })
    if (depots.length === 0) throw new BadRequestException('No depot locality configured')
    const allowed = depots.filter(d => {
      const operators = (d.depot as { operators?: string[] } | null)?.operators ?? []
      return !branchId || operators.length === 0 || operators.includes(branchId)
    })
    const isAllowed = (id: string | null | undefined) => !!id && allowed.some(d => d.id === id)
    let depotId: string | undefined = isAllowed(refBlock?.depotId) ? refBlock!.depotId : isAllowed(origin?.homeDepotId) ? origin!.homeDepotId! : undefined
    if (!depotId && branchId && allowed.length > 1) {
      const usage = await tx.vehicleBlock.groupBy({
        by:      ['depotId'],
        where:   { vehiclePlanId: planId, branchId, depotId: { in: allowed.map(d => d.id) } },
        _count:  { _all: true },
        orderBy: { _count: { depotId: 'desc' } },
        take:    1,
      })
      depotId = usage[0]?.depotId
    }
    depotId ??= (allowed[0] ?? depots[0]).id

    const newBlock = await tx.vehicleBlock.create({
      data: { vehiclePlanId: planId, blockNumber: (lastBlock?.blockNumber ?? 0) + 1, depotId, branchId, vehicleType: 'STANDARD' },
    })
    return newBlock.id
  }

  // The plan scope's empresa when it has exactly one ScopeOperator — null otherwise (NO_COMPANY
  // flags it). resolveOrCreateBlock's fallback when the line doesn't settle the empresa.
  private async singleScopeBranchId(db: any, planId: string): Promise<string | null> {
    const operators = await db.scopeOperator.findMany({
      where:  { scope: { vehiclePlans: { some: { id: planId } } } },
      select: { branchId: true },
      take:   2,
    })
    return operators.length === 1 ? operators[0].branchId : null
  }

  // The single write path for every Gantt edit (trip/deadrun/interval patches and
  // deletes, adds, moves) — applies the whole diff inside one transaction, closing
  // with recalculate() before commit. Nothing above ever persists without an
  // up-to-date summary, and a mid-batch failure rolls back everything instead of
  // leaving isStale blocks with no guaranteed follow-up recalculation. Replaces the
  // old N-HTTP-calls-plus-final-rescore flow. See docs/proposal/vehicle-plan-
  // summary-score-consolidation.md §2.4.
  // onProgress: where the write is, for a caller that shows it (the goal generation job)
  async applyDiff(
    planId: string, diff: VehiclePlanDiff,
    onProgress?: (step: 'remove' | 'add' | 'recalculate', done: number, total: number) => void,
  ): Promise<{ blockIdMap: Record<string, string>; removedDuties: number }> {
    const plan = await this.prisma.vehiclePlan.findUnique({
      where:  { id: planId },
      select: { id: true, dayTypeId: true, baseDayTypeId: true, status: true, scopeId: true },
    })
    if (!plan) throw new NotFoundException('VehiclePlan not found')
    // a line pins an OSO of its own, of the plan's day type or of its base (special plans)
    if (diff.lineSchedulePins.length > 0) {
      const schedules = await this.prisma.lineSchedule.findMany({
        where:  { id: { in: diff.lineSchedulePins.map(p => p.lineScheduleId) } },
        select: { id: true, lineId: true, dayTypeId: true },
      })
      const allowed = pinnableDayTypeIds(plan)
      for (const pin of diff.lineSchedulePins) {
        const schedule = schedules.find(s => s.id === pin.lineScheduleId)
        if (!schedule || schedule.lineId !== pin.lineId || !allowed.includes(schedule.dayTypeId)) throw new BadRequestException('OSO não é desta linha e tipo de dia')
      }
    }
    // ACTIVE plans allow punctual edits (trip moves/adds/deletes, markers, intervals)
    // straight from the Gantt — only bulk/structural flows (line regen, solver)
    // stay DRAFT-only, gated in their own methods.
    if (plan.status !== 'DRAFT' && plan.status !== 'ACTIVE') throw new BadRequestException('Only DRAFT or ACTIVE plans can be modified')

    const newBlockIds = new Map<string, string>()

    await this.prisma.$transaction(async (tx: any) => {
      // Resolves a `pending:<tempId>` ref to a real block id, creating one on first
      // reference — covers both a 'new' add from earlier in this same batch (already
      // in newBlockIds by the time step 8 runs) and a block that was never backed by
      // any add (e.g. an empty block created client-side and only ever targeted by a
      // move — see useGanttEditor's handleCreateEmptyBlock).
      const resolveBlockRef = async (ref: string, refBlockId?: string, origin?: { lineId: string; homeDepotId: string | null }): Promise<string> => {
        if (!ref.startsWith('pending:')) return ref
        const tempId   = ref.slice('pending:'.length)
        const existing = newBlockIds.get(tempId)
        if (existing) return existing
        const created = await this.resolveOrCreateBlock(tx, planId, undefined, refBlockId, origin)
        newBlockIds.set(tempId, created)
        return created
      }

      // 0. line-schedule pins — must run before step 9 (isDrifted recomputation),
      // which reads VehiclePlanLine.lineScheduleId to know which LineSchedule a
      // line's current trips are being checked against.
      for (const pin of diff.lineSchedulePins) {
        await tx.vehiclePlanLine.upsert({
          where:  { vehiclePlanId_lineId: { vehiclePlanId: planId, lineId: pin.lineId } },
          create: { vehiclePlanId: planId, lineId: pin.lineId, lineScheduleId: pin.lineScheduleId, isDrifted: false },
          update: { lineScheduleId: pin.lineScheduleId, isDrifted: false },
        })
      }

      // Lines whose {routeId, departureMinutes} trip coverage this diff might
      // change — recomputed against the pinned LineSchedule at the very end
      // (step 9) instead of being judged mutation-by-mutation via the isDrifted
      // latch in trip-mutation.utils.ts, which gets stuck `true` after a delete
      // immediately followed by an equivalent add (e.g. Redistribuir reassigning
      // a trip to a different block/vehicle without touching its departure —
      // the delete alone flags drift and nothing downstream ever clears it).
      // Resolved up front, before any deletes run, since a deleted trip's route
      // can't be looked up afterward.
      // A re-pinned line is always rechecked (the pin above only resets isDrifted).
      const linesToRecheck = new Set<string>(diff.lineSchedulePins.map(p => p.lineId))
      // Attribute patches (stopPattern/markings/requiredVehicleType) don't change
      // coverage, but may change hasAttributeDrift — same recomputation.
      const tripIdsNeedingLineLookup = [
        ...diff.tripDeletes,
        ...diff.tripUpdates
          .filter(u => u.departureMinutes !== undefined || touchesSyncedAttributes(u))
          .map(u => u.id),
      ]
      if (tripIdsNeedingLineLookup.length > 0) {
        const rows = await tx.transitTrip.findMany({
          where:  { id: { in: tripIdsNeedingLineLookup } },
          select: { route: { select: { lineId: true } } },
        })
        for (const r of rows) linesToRecheck.add(r.route.lineId)
      }

      // trip groups this diff creates, and the ones it takes members from — read before step 1
      const tripGroupPatches     = diff.tripUpdates.filter(u => u.bundleId !== undefined)
      const deadrunGroupPatches  = diff.deadrunUpdates.filter(u => u.bundleId !== undefined)
      const intervalGroupPatches = diff.intervalUpdates.filter(u => u.bundleId !== undefined)
      const newBundleIds = new Set(
        [...tripGroupPatches, ...deadrunGroupPatches, ...intervalGroupPatches].flatMap(u => u.bundleId ? [u.bundleId] : []),
      )
      const previous = (rows: { bundleId: string | null }[]) => rows.map(r => r.bundleId!)
      const prevBundleIds = [...new Set([
        ...previous(tripGroupPatches.length ? await tx.transitTrip.findMany({ where: { id: { in: tripGroupPatches.map(u => u.id) }, bundleId: { not: null } }, select: { bundleId: true } }) : []),
        ...previous(deadrunGroupPatches.length ? await tx.blockDeadrun.findMany({ where: { id: { in: deadrunGroupPatches.map(u => u.id) }, bundleId: { not: null } }, select: { bundleId: true } }) : []),
        ...previous(intervalGroupPatches.length ? await tx.blockInterval.findMany({ where: { id: { in: intervalGroupPatches.map(u => u.id) }, bundleId: { not: null } }, select: { bundleId: true } }) : []),
      ])].filter(id => !newBundleIds.has(id))

      // 1. trip time patches
      for (const u of diff.tripUpdates) {
        // constraints (field-level lock) is excluded from `patch` — it never marks
        // isStale/drift (afterTripUpdate keys off departure/arrival only, same as
        // TripService.update), only departure/arrival timing does.
        const patch: { departureMinutes?: number; arrivalMinutes?: number } = {}
        if (u.departureMinutes !== undefined) patch.departureMinutes = u.departureMinutes
        if (u.arrivalMinutes   !== undefined) patch.arrivalMinutes   = u.arrivalMinutes
        const data: typeof patch & { constraints?: unknown; markings?: unknown; notes?: unknown; stopPattern?: unknown; requiredVehicleType?: unknown; bundleId?: string | null } = { ...patch }
        if (u.constraints !== undefined) data.constraints = u.constraints ?? Prisma.DbNull
        if (u.markings    !== undefined) data.markings    = u.markings ?? Prisma.DbNull
        if (u.notes       !== undefined) data.notes       = u.notes
        if (u.stopPattern !== undefined) data.stopPattern = u.stopPattern
        if (u.requiredVehicleType !== undefined) data.requiredVehicleType = u.requiredVehicleType
        if (u.bundleId !== undefined) data.bundleId = u.bundleId
        const existing = await beforeTripUpdate(tx, u.id)
        const result   = await tx.transitTrip.update({ where: { id: u.id }, data })
        await afterTripUpdate(tx, u.id, existing, patch, result)
      }

      // 1b. plan → OSO: copies stopPattern/markings of the updated trips onto the
      // matching departure of the line's pinned LineSchedule — DRAFT or APPROVED only
      // (an APPROVED OSO's departures and times stay frozen, these two attributes don't;
      // SUPERSEDED/ARCHIVED are history). requiredVehicleType never goes this way: it's
      // the OSO's requirement, only ever pulled from it (docs/proposal/
      // plan_oso_attribute_sync_v1.md). Other plans pinning the same schedule keep
      // their trips; only their drift flags are recomputed (step 9b).
      const propagatedScheduleIds = new Set<string>()
      {
        // a trip whose time also changed no longer matches the departure it came from
        const propagate = new Set(diff.propagateTripIds)
        const ids = diff.tripUpdates
          .filter(u => propagate.has(u.id) && u.departureMinutes === undefined)
          .filter(u => u.stopPattern !== undefined || u.markings !== undefined)
          .map(u => u.id)
        if (ids.length > 0) {
          const trips = await tx.transitTrip.findMany({
            where:  { id: { in: ids }, vehiclePlanId: planId },
            select: { routeId: true, departureMinutes: true, stopPattern: true, markings: true, route: { select: { lineId: true } } },
          })
          const pins = await tx.vehiclePlanLine.findMany({
            where:  {
              vehiclePlanId: planId,
              lineId:        { in: [...new Set(trips.map((t: any) => t.route.lineId))] },
              // an OSO borrowed from the base day type is never written from a special plan:
              // the trip stays changed here and the line gets hasAttributeDrift
              lineSchedule:  { status: { in: ['DRAFT', 'APPROVED'] }, dayTypeId: plan.dayTypeId },
            },
            select: { lineId: true, lineScheduleId: true },
          })
          const scheduleIdByLineId = new Map<string, string>(pins.map((p: any) => [p.lineId, p.lineScheduleId]))
          for (const t of trips) {
            const lineScheduleId = scheduleIdByLineId.get(t.route.lineId)
            if (!lineScheduleId) continue
            await tx.lineDeparture.updateMany({
              where: { lineScheduleId, routeId: t.routeId, departureMinutes: t.departureMinutes },
              data:  { stopPattern: t.stopPattern, markings: t.markings ?? Prisma.DbNull },
            })
            propagatedScheduleIds.add(lineScheduleId)
          }
        }
      }

      // 2. deadrun time patches
      for (const u of diff.deadrunUpdates) {
        const dr = await tx.blockDeadrun.findUnique({ where: { id: u.id }, select: { vehicleBlockId: true } })
        if (!dr) throw new NotFoundException('Vazio não encontrado')
        await tx.blockDeadrun.update({
          where: { id: u.id },
          data:  { departureMinutes: u.departureMinutes, arrivalMinutes: u.arrivalMinutes, originLocalityId: u.originLocalityId, destinationLocalityId: u.destinationLocalityId, bundleId: u.bundleId },
        })
        await tx.vehicleBlock.update({ where: { id: dr.vehicleBlockId }, data: { isStale: true } })
      }

      // 3. interval time patches — tolerant of a missing id: the anchor trip may
      // already have been deleted earlier in this same diff, cascading it away
      // (block-interval.utils.ts) before this loop runs.
      for (const u of diff.intervalUpdates) {
        const bi = await tx.blockInterval.findUnique({ where: { id: u.id }, select: { vehicleBlockId: true } })
        if (!bi) continue
        await tx.blockInterval.update({ where: { id: u.id }, data: { departureMinutes: u.departureMinutes, arrivalMinutes: u.arrivalMinutes, bundleId: u.bundleId } })
        await tx.vehicleBlock.update({ where: { id: bi.vehicleBlockId }, data: { isStale: true } })
      }

      // 4. trip deletes — in one batch; their lines' drift is recomputed in step 9
      onProgress?.('remove', 0, diff.tripDeletes.length)
      await applyTripRemovals(tx, diff.tripDeletes)

      // 5. deadrun deletes
      if (diff.deadrunDeletes.length > 0) {
        const found     = await tx.blockDeadrun.findMany({ where: { id: { in: diff.deadrunDeletes } }, select: { id: true, vehicleBlockId: true } })
        const blockIds  = [...new Set(found.map((f: any) => f.vehicleBlockId))]
        await tx.blockDeadrun.deleteMany({ where: { id: { in: found.map((f: any) => f.id) } } })
        for (const blockId of blockIds) await tx.vehicleBlock.update({ where: { id: blockId }, data: { isStale: true } })
      }

      // 6. interval deletes (tolerant, same reasoning as step 3)
      if (diff.intervalDeletes.length > 0) {
        const found = await tx.blockInterval.findMany({ where: { id: { in: diff.intervalDeletes } }, select: { id: true, vehicleBlockId: true } })
        if (found.length > 0) {
          const blockIds = [...new Set(found.map((f: any) => f.vehicleBlockId))]
          await tx.blockInterval.deleteMany({ where: { id: { in: found.map((f: any) => f.id) } } })
          for (const blockId of blockIds) await tx.vehicleBlock.update({ where: { id: blockId }, data: { isStale: true } })
        }
      }

      // Access/return anchored to a trip that only reaches its block through a move in
      // this same diff (trip moved to another block, then a return added to it) —
      // applied after step 8, once the trip is actually there.
      const deferredAnchored: { type: 'ACCESS' | 'RETURN'; blockId: string; blockTripId: string; depotLocalityId: string; window: DeadrunWindow }[] = []

      // 7. adds — walked in order so a 'new' entry's server-assigned block id is
      // available to any later 'pending:<tempId>' entry in the same batch that
      // references it (mirrors the old client-side newBlockIds map).
      for (const [addIndex, entry] of diff.adds.entries()) {
        if (addIndex % 50 === 0) onProgress?.('add', addIndex, diff.adds.length)
        // a trip's line and route pick a new block's empresa and depot (resolveOrCreateBlock)
        const route = entry._kind === 'trip'
          ? await tx.transitRoute.findUnique({
              where:  { id: entry.routeId },
              select: { lineId: true, originLocalityId: true, destinationLocalityId: true, homeDepotId: true },
            })
          : null
        if (entry._kind === 'trip' && !route) throw new NotFoundException('Route not found')
        const origin = route ? { lineId: route.lineId, homeDepotId: route.homeDepotId } : undefined
        const rawBlockId = entry.blockId === 'new' ? undefined : await resolveBlockRef(entry.blockId, undefined, origin)
        let resolvedBlockId: string

        if (entry._kind === 'trip') {

          // Marks the line as present in the plan even without a pinned schedule —
          // isDrifted itself is left to step 9's final recomputation (this line is
          // added to linesToRecheck right below), authoritative for the whole diff
          // instead of judging each add against the schedule in isolation.
          linesToRecheck.add(route.lineId)
          await tx.vehiclePlanLine.upsert({
            where:  { vehiclePlanId_lineId: { vehiclePlanId: planId, lineId: route.lineId } },
            create: { vehiclePlanId: planId, lineId: route.lineId },
            update: {},
          })

          const trip = await tx.transitTrip.create({
            data: {
              vehiclePlanId:       planId,
              dayTypeId:           plan.dayTypeId,
              routeId:             entry.routeId,
              departureMinutes:    entry.departureMinutes,
              arrivalMinutes:      entry.arrivalMinutes,
              requiredVehicleType: entry.requiredVehicleType,
              stopPattern:         entry.stopPattern,
            },
          })

          resolvedBlockId = await this.resolveOrCreateBlock(tx, planId, rawBlockId, undefined, origin, entry.blockId === 'new' ? entry.newBlock : undefined)
          const maxSeq = await tx.blockTrip.aggregate({ where: { vehicleBlockId: resolvedBlockId }, _max: { sequence: true } })
          await tx.blockTrip.create({ data: { vehicleBlockId: resolvedBlockId, tripId: trip.id, sequence: (maxSeq._max.sequence ?? -1) + 1 } })

          // the access/return travel time the user saw on the Gantt — the travelMinutes the
          // client sends — is what gets persisted, same as a pending access/return deadrun
          if (entry.access) {
            await tx.blockDeadrun.create({
              data: {
                vehicleBlockId: resolvedBlockId, type: 'ACCESS',
                originLocalityId: entry.access.localityId, destinationLocalityId: route.originLocalityId,
                departureMinutes: entry.departureMinutes - entry.access.travelMinutes - 1, arrivalMinutes: entry.departureMinutes - 1,
              },
            })
          }
          if (entry.return) {
            await tx.blockDeadrun.create({
              data: {
                vehicleBlockId: resolvedBlockId, type: 'RETURN',
                originLocalityId: route.destinationLocalityId, destinationLocalityId: entry.return.localityId,
                departureMinutes: entry.arrivalMinutes + 1, arrivalMinutes: entry.arrivalMinutes + entry.return.travelMinutes + 1,
              },
            })
          }
          await tx.vehicleBlock.update({ where: { id: resolvedBlockId }, data: { isStale: true } })
        } else if (entry._kind === 'deadrun') {
          resolvedBlockId = await this.resolveOrCreateBlock(tx, planId, rawBlockId)
          if (entry.type === 'ACCESS' || entry.type === 'RETURN') {
            if (!entry.blockTripId) throw new BadRequestException('Acesso/recolhida pendente sem viagem associada')
            const depotLocalityId = entry.type === 'ACCESS' ? entry.originLocality.id : entry.destinationLocality.id
            // the window as left on the Gantt (the user may have resized it off the matrix time)
            const window = { departureMinutes: entry.departureMinutes, arrivalMinutes: entry.arrivalMinutes }
            const anchor = await tx.blockTrip.findUnique({ where: { id: entry.blockTripId }, select: { vehicleBlockId: true } })
            if (anchor && anchor.vehicleBlockId !== resolvedBlockId) deferredAnchored.push({ type: entry.type, blockId: resolvedBlockId, blockTripId: entry.blockTripId, depotLocalityId, window })
            else if (entry.type === 'ACCESS') await applyAddAccess(tx, resolvedBlockId, entry.blockTripId, depotLocalityId, window)
            else                              await applyAddReturn(tx, resolvedBlockId, entry.blockTripId, depotLocalityId, window)
          } else {
            await tx.blockDeadrun.create({
              data: {
                vehicleBlockId: resolvedBlockId, type: 'DISPLACEMENT',
                originLocalityId: entry.originLocality.id, destinationLocalityId: entry.destinationLocality.id,
                departureMinutes: entry.departureMinutes, arrivalMinutes: entry.arrivalMinutes,
              },
            })
            await tx.vehicleBlock.update({ where: { id: resolvedBlockId }, data: { isStale: true } })
          }
        } else {
          resolvedBlockId = await this.resolveOrCreateBlock(tx, planId, rawBlockId)
          await tx.blockInterval.create({
            data: { vehicleBlockId: resolvedBlockId, intervalTypeId: entry.intervalTypeId, departureMinutes: entry.departureMinutes, arrivalMinutes: entry.arrivalMinutes },
          })
          await tx.vehicleBlock.update({ where: { id: resolvedBlockId }, data: { isStale: true } })
        }

        if (entry.blockId === 'new') newBlockIds.set(entry._tempId, resolvedBlockId)
      }

      // 8. moves — "delete wins": a trip/deadrun also pending-deleted in this same
      // diff is dropped from the move instead of erroring (already gone by step 4/5).
      for (const move of diff.moves) {
        const foundTrips    = await tx.blockTrip.findMany({ where: { id: { in: move.blockTripIds } }, select: { id: true, tripId: true } })
        const blockTripIds  = foundTrips.filter((f: any) => !diff.tripDeletes.includes(f.tripId)).map((f: any) => f.id)
        if (blockTripIds.length === 0) continue

        const deadrunIds  = move.deadrunIds.filter(id => !diff.deadrunDeletes.includes(id))
        const fromBlockId = await resolveBlockRef(move.fromBlockId)
        const toBlockId    = await resolveBlockRef(move.toBlockId, fromBlockId)
        await applyMoveTrip(tx, fromBlockId, blockTripIds, toBlockId, move.breakIds, deadrunIds)
      }

      // 8a. access/return deferred from step 7
      for (const d of deferredAnchored) {
        if (d.type === 'ACCESS') await applyAddAccess(tx, d.blockId, d.blockTripId, d.depotLocalityId, d.window)
        else                     await applyAddReturn(tx, d.blockId, d.blockTripId, d.depotLocalityId, d.window)
      }

      // 8b. block-level patches ("Modificar depósito") — after adds/moves, so a
      // `pending:<id>` ref already points at the block created above, and a new block
      // that inherited the old depot from its move source gets the new one explicitly.
      // updateMany tolerates a block the moves above left empty and deleted.
      for (const u of diff.blockUpdates) {
        const blockId = u.id.startsWith('pending:') ? newBlockIds.get(u.id.slice('pending:'.length)) : u.id
        if (!blockId) continue
        await tx.vehicleBlock.updateMany({
          where: { id: blockId, vehiclePlanId: planId },
          data:  { depotId: u.depotId, branchId: u.branchId, isStale: true },
        })
      }

      // 8c. trip groups — a group is ungrouped whole, never split into another one; the new
      // ones are checked against the plan as it now stands (after moves)
      if (prevBundleIds.length > 0) {
        const where = { bundleId: { in: prevBundleIds } }
        const left  = await tx.transitTrip.count({ where: { vehiclePlanId: planId, ...where } })
          + await tx.blockDeadrun.count({ where: { vehicleBlock: { vehiclePlanId: planId }, ...where } })
          + await tx.blockInterval.count({ where: { vehicleBlock: { vehiclePlanId: planId }, ...where } })
        if (left > 0) throw new BadRequestException('Elemento de um grupo existente passado para outro grupo — desagrupe o grupo inteiro antes')
      }
      if (newBundleIds.size > 0) {
        const [{ settings }, crew] = await Promise.all([this.resolveSettings(planId, tx), this.crewConfig.get(plan.scopeId)])
        await validateNewBundles(tx, planId, [...newBundleIds], {
          maxSpan:              settings.maxBlockDurationMinutes ?? Infinity,
          maxContinuousDriving: crew.maxContinuousDrivingMinutes,
        })
      }

      onProgress?.('recalculate', 0, 0)

      // 9. recompute isDrifted for every line whose trip coverage this diff could
      // have changed — one final, authoritative re-derivation per line (see
      // recomputeLineDrift, trip-mutation.utils.ts) instead of judging each
      // mutation in isolation as steps 1/4/7 do along the way.
      for (const lineId of linesToRecheck) {
        await recomputeLineDrift(tx, planId, lineId)
      }

      // 9b. other plans pinning a schedule step 1b just changed now diverge from it
      await recomputeDriftForSchedules(tx, [...propagatedScheduleIds], planId)

      // 9c. "Reordenar carros" — after every add/move/delete, so it sees the final blocks
      if (diff.renumberBlocks) await renumberBlocks(tx, planId)

      // 10. the only write path for summary/score — closes this same transaction so
      // nothing above ever commits without an up-to-date summary.
      await this.recalculate(planId, tx)
    }, { timeout: 30_000 })

    // duties dropped from draft crew plans for holding pieces of blocks this diff removed
    const removedDuties = await this.crewPlans.recalculateForVehiclePlan(planId)
    return { blockIdMap: Object.fromEntries(newBlockIds), removedDuties }
  }

  // "Limpa" uma linha do plano: remove os blocos/viagens materializados (dayType-scoped)
  // e o registro de VehiclePlanLine, se existir. A linha continua disponível pra
  // materializar de novo mais tarde — pertencer ao plano depende só do Scope agora.
  async clearLine(planId: string, lineId: string): Promise<void> {
    const plan = await this.prisma.vehiclePlan.findUnique({
      where:  { id: planId },
      select: { id: true, dayTypeId: true, status: true },
    })
    if (!plan) throw new NotFoundException('VehiclePlan not found')
    if (plan.status !== 'DRAFT') throw new BadRequestException('Only DRAFT plans can be modified')

    await this.clearLinesFromPlan(planId, [lineId], plan.dayTypeId)
    await this.prisma.vehiclePlanLine.deleteMany({ where: { vehiclePlanId: planId, lineId } })
  }

  // Removes this plan's blocks/trips for the given lines (dayType-scoped) — used
  // by re-import (wholesale replacement is the correct semantics there). Delegates
  // the actual safe-removal to removeTripsFromPlan.
  async clearLinesFromPlan(
    planId:    string,
    lineIds:   string[],
    dayTypeId: string,
  ): Promise<void> {
    const trips = await (this.prisma as any).transitTrip.findMany({
      where: {
        vehiclePlanId: planId,
        dayTypeId,
        route:         { lineId: { in: lineIds } },
      },
      select: { id: true },
    })
    await this.removeTripsFromPlan(planId, trips.map((t: any) => t.id))
  }

  // Removes specific trips from this plan's blocks. A trip can legitimately sit in
  // more than one of this plan's blocks (manual reassignments — see duplicate()'s
  // tripIdMap dedup above), so it's only deleted once no block *in this plan*
  // references it anymore. TransitTrip.vehiclePlanId ties every trip to exactly one
  // plan — this is never a cross-plan check. A block left empty is deleted (cascades
  // blockDeadruns); a block that still has other trips is just flagged stale — but
  // first, any BlockInterval/BlockDeadrun anchored to the removed trips (positional,
  // no FK) is deleted too, so a surviving block never keeps a stray interval/deadrun
  // pointing at a trip that's gone.
  // Accepts an optional transaction client so callers that need this to participate
  // in a larger atomic operation can pass their `tx`.
  private async removeTripsFromPlan(planId: string, tripIds: string[], db: any = this.prisma): Promise<void> {
    if (tripIds.length === 0) return

    const affected = await db.blockTrip.findMany({
      where:  { tripId: { in: tripIds }, vehicleBlock: { vehiclePlanId: planId } },
      select: { id: true, vehicleBlockId: true },
    })
    if (affected.length === 0) return

    const blockTripIds = affected.map((bt: any) => bt.id)
    const blockIds      = [...new Set<string>(affected.map((bt: any) => bt.vehicleBlockId))]

    // Intervals/deadruns have no FK to a trip (positional — see block-interval.utils.ts
    // / block-deadrun.utils.ts), so a block that survives this removal (still has
    // other lines' trips) can be left with orphaned rows unless computed up front,
    // before the BlockTrip rows they're anchored against are gone.
    const [anchoredIntervalIds, anchoredDeadrunIds] = await Promise.all([
      Promise.all(blockIds.map(blockId => findIntervalIdsAnchoredToTrips(db, blockId, tripIds))).then(r => r.flat()),
      Promise.all(blockIds.map(blockId => findDeadrunIdsAnchoredToTrips(db, blockId, tripIds))).then(r => r.flat()),
    ])

    await dissolveBundlesOf(db, tripIds)
    await db.blockTrip.deleteMany({ where: { id: { in: blockTripIds } } })

    if (anchoredIntervalIds.length > 0) {
      await db.blockInterval.deleteMany({ where: { id: { in: anchoredIntervalIds } } })
    }
    if (anchoredDeadrunIds.length > 0) {
      await db.blockDeadrun.deleteMany({ where: { id: { in: anchoredDeadrunIds } } })
    }

    for (const blockId of blockIds) {
      const remaining = await db.blockTrip.count({ where: { vehicleBlockId: blockId } })
      if (remaining === 0) {
        await db.vehicleBlock.delete({ where: { id: blockId } })
      } else {
        await db.vehicleBlock.update({ where: { id: blockId }, data: { isStale: true } })
      }
    }

    await db.transitTrip.deleteMany({
      where: { id: { in: tripIds }, vehiclePlanId: planId, blockTrips: { none: {} } },
    })
  }

  // Creates a new OSO (LineSchedule DRAFT) from the schedule-switch modal, already
  // seeded with the departures (LineDeparture) of the trips the line already has
  // *in this plan* — including free-standing ones ("Adicionar viagem").
  // Without this, switching to this freshly-created OSO (SwitchLineScheduleModal,
  // client-side — see switch-schedule-logic.ts) would zero out the line's
  // operation (empty LineDeparture → nothing to recreate).
  async createLineSchedule(
    planId: string,
    lineId: string,
    dto: { approvalRef: string; notes?: string },
  ): Promise<{ id: string }> {
    if (!dto.approvalRef?.trim()) throw new BadRequestException('OSO obrigatória')

    const plan = await this.prisma.vehiclePlan.findUnique({
      where:  { id: planId },
      select: { id: true, scopeId: true, dayTypeId: true, status: true },
    })
    if (!plan) throw new NotFoundException('VehiclePlan not found')
    if (plan.status !== 'DRAFT') throw new BadRequestException('Only DRAFT plans can be modified')

    const line = await this.prisma.transitLine.findUnique({ where: { id: lineId }, select: { scopeId: true } })
    if (!line || line.scopeId !== plan.scopeId) throw new BadRequestException('Linha não pertence ao escopo deste planejamento')

    const existingTrips = await (this.prisma as any).transitTrip.findMany({
      where: {
        vehiclePlanId: planId,
        dayTypeId:     plan.dayTypeId,
        route:         { lineId },
      },
      select: { routeId: true, departureMinutes: true, requiredVehicleType: true, stopPattern: true, markings: true },
    })

    const departureByKey = new Map<string, { routeId: string; departureMinutes: number; requiredVehicleType: string | null; stopPattern: string; markings: unknown }>()
    for (const t of existingTrips as any[]) {
      const key = `${t.routeId}:${t.departureMinutes}`
      if (!departureByKey.has(key)) departureByKey.set(key, t)
    }

    return this.prisma.$transaction(async (tx) => {
      const schedule = await (tx as any).lineSchedule.create({
        data: {
          lineId, dayTypeId: plan.dayTypeId,
          approvalRef: dto.approvalRef.trim(),
          notes:       dto.notes,
          status:      'DRAFT',
        },
      })

      if (departureByKey.size > 0) {
        await (tx as any).lineDeparture.createMany({
          data: [...departureByKey.values()].map(d => ({
            lineScheduleId:      schedule.id,
            routeId:             d.routeId,
            departureMinutes:    d.departureMinutes,
            requiredVehicleType: d.requiredVehicleType ?? undefined,
            stopPattern:         d.stopPattern,
            markings:            d.markings ?? undefined,
          })),
        })
      }

      // copied from this plan's own trips, so the line is pinned to it with nothing diverging
      await (tx as any).vehiclePlanLine.upsert({
        where:  { vehiclePlanId_lineId: { vehiclePlanId: planId, lineId } },
        create: { vehiclePlanId: planId, lineId, lineScheduleId: schedule.id, isDrifted: false, hasAttributeDrift: false },
        update: { lineScheduleId: schedule.id, isDrifted: false, hasAttributeDrift: false },
      })

      return { id: schedule.id }
    })
  }

  // Overwrites the LineDeparture set of a DRAFT schedule already pinned to this
  // line/plan with the current trip set (routeId+departureMinutes) — still a
  // draft, so there's no approval history to preserve. Only callable while the
  // schedule is DRAFT; once approved, the only way to reflect changes is a new
  // version (activateNewLineSchedule). Duration/vehicle type don't factor into
  // the comparison — only the departure time decides whether a trip "matches" a
  // schedule departure. Matching departures get the trip's stopPattern/markings
  // (never requiredVehicleType — that one only flows OSO → plano, see docs/proposal/
  // plan_oso_attribute_sync_v1.md).
  async syncLineSchedule(planId: string, lineId: string): Promise<{ id: string; approvalRef: string }> {
    const plan = await this.prisma.vehiclePlan.findUnique({
      where:  { id: planId },
      select: { id: true, dayTypeId: true, status: true },
    })
    if (!plan) throw new NotFoundException('VehiclePlan not found')
    // the plan is only read here — the DRAFT requirement that matters is the schedule's, below
    if (plan.status !== 'DRAFT' && plan.status !== 'ACTIVE') throw new BadRequestException('Only DRAFT or ACTIVE plans can be synced to a schedule')

    const vpl = await this.prisma.vehiclePlanLine.findUnique({
      where:  { vehiclePlanId_lineId: { vehiclePlanId: planId, lineId } },
      select: { lineScheduleId: true },
    })
    if (!vpl?.lineScheduleId) throw new BadRequestException('Linha não possui OSO vinculada')

    const db = this.prisma as any

    const schedule = await db.lineSchedule.findUnique({
      where:  { id: vpl.lineScheduleId },
      select: { id: true, status: true, approvalRef: true, dayTypeId: true },
    })
    if (!schedule) throw new NotFoundException('LineSchedule not found')
    if (schedule.status !== 'DRAFT') throw new BadRequestException('Only DRAFT schedules can be synced in place')
    // an OSO borrowed from the base day type is never written from a special plan
    if (schedule.dayTypeId !== plan.dayTypeId) throw new BadRequestException(`A OSO ${schedule.approvalRef} é de outro tipo de dia — crie uma OSO própria deste planejamento`)

    const existingTrips = await db.transitTrip.findMany({
      where: {
        vehiclePlanId: planId,
        dayTypeId:     plan.dayTypeId,
        route:         { lineId },
      },
      select: { id: true, routeId: true, departureMinutes: true, requiredVehicleType: true, stopPattern: true, markings: true },
    })

    const tripByKey = new Map<string, any>()
    for (const t of existingTrips) {
      const key = `${t.routeId}:${t.departureMinutes}`
      if (!tripByKey.has(key)) tripByKey.set(key, t)
    }

    const departures = await db.lineDeparture.findMany({
      where:  { lineScheduleId: schedule.id },
      select: { id: true, routeId: true, departureMinutes: true, stopPattern: true, markings: true },
    })
    const departureKeys = new Set(departures.map((d: any) => `${d.routeId}:${d.departureMinutes}`))

    const toDeleteIds = departures
      .filter((d: any) => !tripByKey.has(`${d.routeId}:${d.departureMinutes}`))
      .map((d: any) => d.id)
    const toCreate = [...tripByKey.entries()]
      .filter(([key]) => !departureKeys.has(key))
      .map(([, t]) => t)
    const toUpdate = departures.flatMap((d: any) => {
      const t = tripByKey.get(`${d.routeId}:${d.departureMinutes}`)
      if (!t || (t.stopPattern === d.stopPattern && sameMarkings(t.markings, d.markings))) return []
      return [{ id: d.id, stopPattern: t.stopPattern, markings: t.markings ?? Prisma.DbNull }]
    })

    await this.prisma.$transaction(async (tx0) => {
      const tx = tx0 as any

      if (toDeleteIds.length > 0) {
        await tx.lineDeparture.deleteMany({ where: { id: { in: toDeleteIds } } })
      }

      for (const t of toCreate) {
        await tx.lineDeparture.create({
          data: {
            lineScheduleId:      schedule.id,
            routeId:             t.routeId,
            departureMinutes:    t.departureMinutes,
            requiredVehicleType: t.requiredVehicleType ?? undefined,
            stopPattern:         t.stopPattern,
            markings:            t.markings ?? undefined,
          },
        })
      }

      for (const { id, ...data } of toUpdate) {
        await tx.lineDeparture.update({ where: { id }, data })
      }

      // not a plain reset — requiredVehicleType isn't copied, so attribute drift may remain
      await recomputeLineDrift(tx, planId, lineId)
      await recomputeDriftForSchedules(tx, [schedule.id], planId)
    })

    return { id: schedule.id, approvalRef: schedule.approvalRef }
  }

  // Creates a new DRAFT version of the line's schedule, seeded 1:1 from the trips
  // the line already has *in this plan*, relinks each of them and pins it on
  // VehiclePlanLine right away — unlike createLineSchedule (the manual "Nova OSO"
  // flow, ref required, doesn't pin by itself), this is the automatic activation
  // used by reconcile when the line's current schedule is no longer DRAFT (or
  // doesn't exist yet). Ref is optional because the proposal is normally put
  // together before the granting authority issues the actual processo number —
  // without one, falls back to a DRAFT-XXXX placeholder (generateDraftRef).
  async activateNewLineSchedule(planId: string, lineId: string, approvalRef?: string): Promise<{ id: string; approvalRef: string }> {
    const plan = await this.prisma.vehiclePlan.findUnique({
      where:  { id: planId },
      select: { id: true, scopeId: true, dayTypeId: true, status: true },
    })
    if (!plan) throw new NotFoundException('VehiclePlan not found')
    // changes no trip, only the line's pin — which applyDiff already lets an ACTIVE plan switch
    if (plan.status !== 'DRAFT' && plan.status !== 'ACTIVE') throw new BadRequestException('Only DRAFT or ACTIVE plans can create a schedule')

    const line = await this.prisma.transitLine.findUnique({ where: { id: lineId }, select: { scopeId: true } })
    if (!line || line.scopeId !== plan.scopeId) throw new BadRequestException('Linha não pertence ao escopo deste planejamento')

    const db = this.prisma as any

    const existingTrips = await db.transitTrip.findMany({
      where: {
        vehiclePlanId: planId,
        dayTypeId:     plan.dayTypeId,
        route:         { lineId },
      },
      select: { id: true, routeId: true, departureMinutes: true, requiredVehicleType: true, stopPattern: true, markings: true },
    })

    const departureByKey = new Map<string, any>()
    for (const t of existingTrips) {
      const key = `${t.routeId}:${t.departureMinutes}`
      if (!departureByKey.has(key)) departureByKey.set(key, t)
    }

    const ref = approvalRef?.trim() || await generateDraftRef(this.prisma, lineId, plan.dayTypeId)

    return this.prisma.$transaction(async (tx0) => {
      const tx = tx0 as any

      const schedule = await tx.lineSchedule.create({
        data: { lineId, dayTypeId: plan.dayTypeId, approvalRef: ref, status: 'DRAFT' },
      })

      for (const d of departureByKey.values()) {
        await tx.lineDeparture.create({
          data: {
            lineScheduleId:      schedule.id,
            routeId:             d.routeId,
            departureMinutes:    d.departureMinutes,
            requiredVehicleType: d.requiredVehicleType ?? undefined,
            stopPattern:         d.stopPattern,
            markings:            d.markings ?? undefined,
          },
        })
      }

      await tx.vehiclePlanLine.upsert({
        where:  { vehiclePlanId_lineId: { vehiclePlanId: planId, lineId } },
        create: { vehiclePlanId: planId, lineId, lineScheduleId: schedule.id, isDrifted: false, hasAttributeDrift: false },
        update: { lineScheduleId: schedule.id, isDrifted: false, hasAttributeDrift: false },
      })

      return { id: schedule.id, approvalRef: ref }
    })
  }

  // Departures of the schedule pinned to each of the plan's lines (or just `lineIds`),
  // with the attributes "Atualizar da OSO" copies onto the matching trips — one query
  // instead of one generic line-departure list per line.
  async getOsoDepartures(planId: string, lineIds?: string[]) {
    const pins = await this.prisma.vehiclePlanLine.findMany({
      where:  {
        vehiclePlanId:  planId,
        lineScheduleId: { not: null },
        ...(lineIds?.length ? { lineId: { in: lineIds } } : {}),
      },
      select: {
        lineId:       true,
        lineSchedule: {
          select: {
            id: true, approvalRef: true, status: true,
            departures: { select: { routeId: true, departureMinutes: true, requiredVehicleType: true, stopPattern: true, markings: true } },
          },
        },
      },
    })
    return pins.map(p => ({
      lineId:         p.lineId,
      lineScheduleId: p.lineSchedule!.id,
      approvalRef:    p.lineSchedule!.approvalRef,
      status:         p.lineSchedule!.status,
      departures:     p.lineSchedule!.departures,
    }))
  }

  async getGanttData(planId: string) {
    const plan = await this.prisma.vehiclePlan.findUnique({
      where:   { id: planId },
      include: {
        dayType:     { select: { id: true, name: true, code: true, color: true } },
        baseDayType: { select: { id: true, name: true, code: true, color: true } },
        scope: {
          include: {
            lines: { orderBy: { code: 'asc' }, select: { id: true, name: true, code: true, metrics: true } },
          },
        },
        lines: {
          include: {
            lineSchedule: { select: { id: true, status: true, approvalRef: true, dayTypeId: true } },
          },
        },
      },
    })
    if (!plan) throw new NotFoundException('VehiclePlan not found')

    // Universo de linhas vem do Scope; VehiclePlanLine só existe pras já materializadas
    // neste plano (lineScheduleId/isDrifted) — mesmo shape que o frontend já consome.
    const materializedByLineId = new Map(plan.lines.map(l => [l.lineId, l]))
    // how many other plans pin each of this plan's schedules — shown when saving would
    // propagate attributes to one of them (docs/proposal/plan_oso_attribute_sync_v1.md)
    const scheduleIds = plan.lines.flatMap(l => l.lineScheduleId ? [l.lineScheduleId] : [])
    const sharedCounts = scheduleIds.length === 0 ? [] : await this.prisma.vehiclePlanLine.groupBy({
      by:     ['lineScheduleId'],
      where:  { lineScheduleId: { in: scheduleIds }, vehiclePlanId: { not: planId } },
      _count: { _all: true },
    })
    const sharedCountByScheduleId = new Map(sharedCounts.map(c => [c.lineScheduleId, c._count._all]))
    const lines = plan.scope.lines.map(line => {
      const materialized = materializedByLineId.get(line.id)
      return {
        lineId:            line.id,
        line,
        inPlan:            materialized != null,
        lineScheduleId:    materialized?.lineScheduleId ?? null,
        lineSchedule:      materialized?.lineSchedule ?? null,
        isDrifted:         materialized?.isDrifted ?? false,
        hasAttributeDrift: materialized?.hasAttributeDrift ?? false,
        sharedPlanCount:   materialized?.lineScheduleId ? (sharedCountByScheduleId.get(materialized.lineScheduleId) ?? 0) : 0,
        // pins an OSO of the base day type (special plans): never written from this plan
        isBorrowed:        !!materialized?.lineSchedule && materialized.lineSchedule.dayTypeId !== plan.dayTypeId,
        summary:           materialized?.summary ?? null,
      }
    })
    const planWithLines = { ...plan, lines }

    const blocks = await (this.prisma as any).vehicleBlock.findMany({
      where:   { vehiclePlanId: planId },
      orderBy: { blockNumber: 'asc' },
      include: {
        branch: { select: { id: true, name: true } },
        depot:  { select: { id: true, name: true } },
        blockTrips: {
          orderBy: { sequence: 'asc' },
          include: {
            trip: {
              include: {
                route: {
                  include: {
                    line:                { select: { id: true, name: true, code: true, metrics: true } },
                    originLocality:      { select: { id: true, name: true } },
                    destinationLocality: { select: { id: true, name: true } },
                  },
                },
              },
            },
          },
        },
        blockDeadruns: {
          orderBy: { departureMinutes: 'asc' },
          include: {
            originLocality:      { select: { id: true, name: true } },
            destinationLocality: { select: { id: true, name: true } },
          },
        },
        blockIntervals: {
          orderBy: { departureMinutes: 'asc' },
          include: {
            intervalType: true,
          },
        },
      },
    })

    return { plan: planWithLines, blocks, uncontrolledOperators: await uncontrolledOperators(this.prisma, planId) }
  }

  // The plan starts on `startDate` and becomes the
  // ACTIVE (latest) one of its scope + dayType; the others reaching that day are cut to the day
  // before (SUPERSEDED) or reverted, and their crew plans follow. Without `confirm` nothing is
  // written: the result is the preview.
  async activate(planId: string, startDate: unknown, confirm: boolean): Promise<PlanActivationPreview> {
    const start = parseStartDate(startDate)
    const plan = await this.prisma.vehiclePlan.findUnique({ where: { id: planId }, select: { status: true, scopeId: true, dayTypeId: true, baseDayTypeId: true } })
    if (!plan) throw new NotFoundException('VehiclePlan not found')
    if (plan.status !== 'DRAFT') throw new BadRequestException('Só é possível ativar um planejamento em rascunho')

    const others = (await this.prisma.vehiclePlan.findMany({
      where:  { id: { not: planId }, scopeId: plan.scopeId, dayTypeId: plan.dayTypeId, status: { not: 'DRAFT' } },
      select: { id: true, description: true, validFrom: true, validTo: true },
    })).map(o => ({ ...o, label: o.description || 'Sem descrição' }))
    assertRetroactiveAllowed(others, start)
    const effect = activationEffect(others, start)

    const touched = [...effect.superseded, ...effect.reverted].map(e => e.id)
    const crewPlans = touched.length
      ? (await this.prisma.crewPlan.findMany({
          where:  { vehiclePlanId: { in: touched }, status: { not: 'DRAFT' } },
          select: { id: true, vehiclePlanId: true, description: true, validFrom: true, validTo: true },
        })).map(c => ({ ...c, label: c.description || 'Sem descrição' }))
      : []
    const crewEffect = CrewPlanService.cascade(crewPlans, effect)

    // the plan's trips against its lines' service requirements — warning only. Each line is checked
    // against the day type of the OSO it pins (a special plan's borrowed lines: the base's)
    const [planLines, blockTrips] = await Promise.all([
      this.prisma.vehiclePlanLine.findMany({ where: { vehiclePlanId: planId }, select: { lineId: true, lineSchedule: { select: { dayTypeId: true } } } }),
      this.prisma.blockTrip.findMany({
        where:  { vehicleBlock: { vehiclePlanId: planId } },
        select: { trip: { select: { id: true, routeId: true, departureMinutes: true, arrivalMinutes: true, route: { select: { lineId: true, direction: true } } } } },
      }),
    ])
    const trips = blockTrips.map(({ trip }) => ({
      id: trip.id, lineId: trip.route.lineId, direction: trip.route.direction, routeId: trip.routeId,
      departureMinutes: trip.departureMinutes, arrivalMinutes: trip.arrivalMinutes,
    }))
    const linesByDayType = new Map<string, string[]>()
    for (const l of planLines) {
      const dayTypeId = l.lineSchedule?.dayTypeId ?? plan.dayTypeId
      linesByDayType.set(dayTypeId, [...(linesByDayType.get(dayTypeId) ?? []), l.lineId])
    }
    const requirementWarnings = (await Promise.all([...linesByDayType].map(([dayTypeId, lineIds]) => {
      const ids = new Set(lineIds)
      return uncoveredRequirementWarnings(this.prisma, dayTypeId, lineIds, trips.filter(t => ids.has(t.lineId)))
    }))).flat()

    // a special plan stands for the whole day: a line of the scope left out doesn't run on its days
    const leftOut = plan.baseDayTypeId
      ? await this.prisma.transitLine.findMany({
          where:   { scopeId: plan.scopeId, isActive: true, id: { notIn: planLines.map(l => l.lineId) } },
          orderBy: { code: 'asc' },
          select:  { code: true },
        })
      : []
    const leftOutWarning = leftOut.length ? [`Não operam neste planejamento: ${leftOut.map(l => l.code).join(', ')}`] : []

    if (confirm) {
      await this.prisma.$transaction(async (tx) => {
        await applyEffect(tx.vehiclePlan, effect)
        await applyEffect(tx.crewPlan, crewEffect)
        await tx.vehiclePlan.update({ where: { id: planId }, data: { status: 'ACTIVE', validFrom: toDbDate(start), validTo: null } })
      })
    }
    return {
      startDate: start,
      ...effect,
      crewSuperseded: crewEffect.superseded,
      crewReverted:   crewEffect.reverted,
      warnings: [`Lembre de ativar uma escala a partir de ${fmtDay(start)}`, ...leftOutWarning, ...requirementWarnings],
      applied: confirm,
    }
  }

  // Consolidates TransitLine.metrics into the "Operação" figures shown by the line
  // comparativo — extension is a route characteristic, identical on both sides of the
  // comparison and never persisted. Headways (peakMorningInterval/peakAfternoonInterval/
  // offPeakInterval) are NOT derived here — they come from each side's own
  // VehiclePlanLineSummary (computeLineSummary), computed from that plan's actual
  // scheduled departures, so draft/active/preview can genuinely differ.
  private consolidateOperation(
    metrics: {
      extensionKm?: Partial<Record<'OUTBOUND' | 'INBOUND' | 'CIRCULAR', number>>
    } | null,
  ): { extensionKm: number | null } {
    const ext       = metrics?.extensionKm
    const extValues = [ext?.OUTBOUND, ext?.INBOUND].filter((v): v is number => typeof v === 'number')
    const extensionKm = extValues.length > 0
      ? Math.round((extValues.reduce((a, b) => a + b, 0) / extValues.length) * 100) / 100
      : ext?.CIRCULAR ?? null

    return { extensionKm }
  }

  // Whether the hour bucket [hour, hour+1) overlaps either peak band.
  private isPeakHour(hour: number): boolean {
    const overlaps = (from: number, to: number) => hour < to && hour + 1 > from
    return overlaps(...this.PEAK_MORNING) || overlaps(...this.PEAK_AFTERNOON)
  }

  // Reads the line comparativo: this plan's line summary (draft/proposed side) next
  // to the currently ACTIVE plan's summary for the same line+dayType+scope
  // (current/atual side) — each plan owns its own VehiclePlanLine.summary (populated
  // by recalculate), so there's nothing extra to compute here besides locating the
  // right two rows. When this plan IS the ACTIVE one, there's no separate "atual" to
  // compare against (doc decision: single card in that case).
  async getLineComparison(planId: string, lineId: string) {
    const [plan, planLine, line] = await Promise.all([
      this.prisma.vehiclePlan.findUnique({
        where:  { id: planId },
        select: { status: true, scopeId: true, dayTypeId: true },
      }),
      this.prisma.vehiclePlanLine.findUnique({
        where:   { vehiclePlanId_lineId: { vehiclePlanId: planId, lineId } },
        include: { lineSchedule: { select: { status: true } } },
      }),
      this.prisma.transitLine.findUnique({
        where:  { id: lineId },
        select: { id: true, code: true, name: true, metrics: true },
      }),
    ])
    if (!plan) throw new NotFoundException('VehiclePlan not found')
    if (!line) throw new NotFoundException('Line not found')

    // planLine can legitimately be null — line generated but not yet persisted in this
    // plan. draft.summary stays null and the frontend falls back to previewLineScore()
    // (computed from the client's in-progress merged state) instead of erroring out.
    const draft = {
      planId,
      planStatus:         plan.status,
      lineScheduleStatus: planLine?.lineScheduleId ? (planLine.lineSchedule?.status ?? null) : null,
      summary:            (planLine?.summary as VehiclePlanLineSummary | null) ?? null,
    }

    let active: { planId: string; lineScheduleStatus: string | null; summary: VehiclePlanLineSummary | null } | null = null
    if (plan.status !== 'ACTIVE') {
      const activePlanLine = await this.prisma.vehiclePlanLine.findFirst({
        where:   { lineId, vehiclePlan: { status: 'ACTIVE', scopeId: plan.scopeId, dayTypeId: plan.dayTypeId } },
        include: { lineSchedule: { select: { status: true } } },
      })
      if (activePlanLine) {
        active = {
          planId:             activePlanLine.vehiclePlanId,
          lineScheduleStatus: activePlanLine.lineScheduleId ? (activePlanLine.lineSchedule?.status ?? null) : null,
          summary:            (activePlanLine.summary as VehiclePlanLineSummary | null) ?? null,
        }
      }
    }

    return {
      line:      { id: line.id, code: line.code, name: line.name },
      operation: this.consolidateOperation(line.metrics as any),
      // band bounds the client renders next to each interval label/row — single
      // source of truth is PEAK_MORNING/PEAK_AFTERNOON above, not re-hardcoded client-side.
      // Sibling of `operation` (not nested in it) so it doesn't leak into RowValues.
      peakBands: {
        morning:   this.PEAK_MORNING,
        afternoon: this.PEAK_AFTERNOON,
        offPeak:   [this.PEAK_MORNING[1], this.PEAK_AFTERNOON[0]] as [number, number],
      },
      draft,
      active,
    }
  }

  // The plan-level comparativo: this plan's overview next to the ACTIVE plan's for the
  // same scope+dayType (none when this plan IS the active one). Reads only persisted
  // data — VehiclePlan.summary/VehicleBlock.summary are written by recalculate(), so
  // unsaved Gantt edits aren't reflected (the client flags that). With `branchId` both sides
  // are narrowed to that operator's vehicles (see planOverview); `branches` always lists every
  // controlled operator with vehicles in either plan (the uncontrolled companies' are out of
  // the summary).
  async getPlanComparison(planId: string, branchId?: string) {
    const plan = await this.prisma.vehiclePlan.findUnique({
      where:  { id: planId },
      select: { status: true, scopeId: true, dayTypeId: true },
    })
    if (!plan) throw new NotFoundException('VehiclePlan not found')

    const activePlan = plan.status === 'ACTIVE' ? null : await this.prisma.vehiclePlan.findFirst({
      where:  { status: 'ACTIVE', scopeId: plan.scopeId, dayTypeId: plan.dayTypeId },
      select: { id: true, description: true, validFrom: true },
    })

    const planIds = activePlan ? [planId, activePlan.id] : [planId]
    const uncontrolled = await uncontrolledBranchIds(this.prisma, planId)
    const [draft, active, branchBlocks] = await Promise.all([
      this.planOverview(planId, branchId),
      activePlan ? this.planOverview(activePlan.id, branchId) : null,
      this.prisma.vehicleBlock.findMany({
        where:    { vehiclePlanId: { in: planIds }, blockTrips: { some: {} }, ...controlledBlocks(uncontrolled) },
        distinct: ['branchId'],
        select:   { branch: { select: { id: true, name: true } } },
      }),
    ])
    const branches = branchBlocks
      .map(b => b.branch ?? { id: UNASSIGNED_BRANCH, name: 'Sem empresa' })
      .sort((a, b) => Number(a.id === UNASSIGNED_BRANCH) - Number(b.id === UNASSIGNED_BRANCH) || a.name.localeCompare(b.name, 'pt-BR'))

    return {
      peakBands: {
        morning:   this.PEAK_MORNING,
        afternoon: this.PEAK_AFTERNOON,
        offPeak:   [this.PEAK_MORNING[1], this.PEAK_AFTERNOON[0]] as [number, number],
      },
      branches,
      draft:  { planId, planStatus: plan.status, ...draft },
      active: activePlan && active ? { planId: activePlan.id, description: activePlan.description, validFrom: activePlan.validFrom, ...active } : null,
    }
  }

  // The lines this plan changed against the one it replaces: the plan in force while it's a draft,
  // then the one in force right before it (by validity, so it keeps answering after activation).
  // Inferred from the two plans; the generation log adds the goal behind each line, when there is one.
  async getPlanChanges(planId: string) {
    const plan = await this.prisma.vehiclePlan.findUnique({
      where:  { id: planId },
      select: { status: true, scopeId: true, dayTypeId: true, validFrom: true },
    })
    if (!plan) throw new NotFoundException('VehiclePlan not found')

    const sameDayType = { id: { not: planId }, scopeId: plan.scopeId, dayTypeId: plan.dayTypeId }
    const select      = { id: true, description: true, validFrom: true, validTo: true }
    const previous = plan.status === 'DRAFT'
      ? await this.prisma.vehiclePlan.findFirst({ where: { ...sameDayType, status: 'ACTIVE' }, select })
      : plan.validFrom && await this.prisma.vehiclePlan.findFirst({
          where:   { ...sameDayType, status: { not: 'DRAFT' }, validTo: { lt: plan.validFrom } },
          orderBy: { validTo: 'desc' },
          select,
        })
    if (!previous) return { previous: null, lines: [] }

    const [current, before, generations] = await Promise.all([
      this.changePlan(planId), this.changePlan(previous.id), this.lineGenerations(planId),
    ])
    return { previous, lines: planLineChanges(current, before, generations) }
  }

  private async changePlan(planId: string): Promise<ChangePlan> {
    const [lines, trips] = await Promise.all([
      this.prisma.vehiclePlanLine.findMany({
        where:  { vehiclePlanId: planId },
        select: {
          lineId: true, isDrifted: true, summary: true,
          line:         { select: { code: true, name: true } },
          lineSchedule: { select: { id: true, approvalRef: true, status: true, notes: true } },
        },
      }),
      this.prisma.transitTrip.findMany({
        where:  { vehiclePlanId: planId, blockTrips: { some: {} } },
        select: { routeId: true, departureMinutes: true, route: { select: { lineId: true } } },
      }),
    ])
    return { lines, trips: trips.map(t => ({ lineId: t.route.lineId, routeId: t.routeId, departureMinutes: t.departureMinutes })) }
  }

  // the last generation of each line in this plan, by lineId
  private async lineGenerations(planId: string): Promise<Map<string, LineGeneration>> {
    const jobs = await this.prisma.job.findMany({
      where:   { type: LINE_GENERATION_JOB, input: { path: ['planId'], equals: planId } },
      orderBy: { createdAt: 'desc' },
      select:  { createdAt: true, input: true, output: true, createdBy: { select: { name: true } } },
    })
    const latest = new Map<string, LineGeneration>()
    for (const job of jobs) {
      const { lineId } = job.input as { lineId: string }
      if (latest.has(lineId)) continue
      const output = job.output as { goal?: VehiclePlanGoal; changes?: GoalWindowChange[]; summary?: { totalTrips?: number } } | null
      latest.set(lineId, {
        createdAt: job.createdAt,
        userName:  job.createdBy.name,
        trips:     output?.summary?.totalTrips ?? null,
        goal:      output?.goal ? { kind: output.goal.kind, amount: output.goal.amount } : null,
        changes:   output?.changes ?? [],
      })
    }
    return latest
  }

  // Side-by-side comparison of 2–3 plans of the same scope+dayType (the list's "Comparar"):
  // each plan's overview, its lines with the OSO they're pinned to (the client flags lines
  // that diverge between plans) and its crew plans. Plans are compared by their score under
  // the inherited settings, computed live: the stored one may predate a settings change, or
  // come from the plan's own settings.
  async comparePlans(ids: string[]) {
    const unique = [...new Set(ids)]
    if (unique.length < 2 || unique.length > 3) throw new BadRequestException('Selecione de 2 a 3 planejamentos para comparar')

    const plans = await this.prisma.vehiclePlan.findMany({
      where:  { id: { in: unique } },
      select: {
        id: true, description: true, status: true, validFrom: true, validTo: true, generatedAt: true,
        scopeId: true, dayTypeId: true, settings: true,
        scope:   { select: { name: true } },
        dayType: { select: { name: true } },
        lines:   {
          select: {
            lineId: true, lineScheduleId: true, isDrifted: true,
            line:         { select: { code: true, name: true } },
            lineSchedule: { select: { approvalRef: true } },
          },
        },
        crewPlans: {
          select:  { id: true, description: true, status: true, generatedAt: true, summary: true, settings: true },
          orderBy: { createdAt: 'desc' },
        },
      },
    })
    if (plans.length !== unique.length) throw new NotFoundException('VehiclePlan not found')
    if (plans.some(p => p.scopeId !== plans[0].scopeId || p.dayTypeId !== plans[0].dayTypeId)) {
      throw new BadRequestException('Somente planejamentos do mesmo escopo e tipo de dia podem ser comparados')
    }

    const inherited = await this.planningConfig.get(plans[0].scopeId)
    const byId = new Map(plans.map(p => [p.id, p]))
    const result = await Promise.all(unique.map(async id => {
      const p = byId.get(id)!
      const overview = await this.planOverview(id)
      const isCustom = !!p.settings
      return {
        planId:      p.id,
        description: p.description,
        status:      p.status,
        validFrom:   p.validFrom,
        validTo:     p.validTo,
        generatedAt: p.generatedAt,
        ...overview,
        score: {
          own:  overview.summary?.score ?? null,
          base: await this.inheritedPlanScore(id, inherited),
          isCustom,
        },
        lines: p.lines
          .map(l => ({ lineId: l.lineId, code: l.line.code, name: l.line.name, lineScheduleId: l.lineScheduleId, approvalRef: l.lineSchedule?.approvalRef ?? null, isDrifted: l.isDrifted }))
          .sort((a, b) => a.code.localeCompare(b.code, 'pt-BR', { numeric: true })),
        crewPlans: p.crewPlans.map(c => ({
          id: c.id, description: c.description, status: c.status, generatedAt: c.generatedAt,
          summary: c.summary as CrewPlanSummary | null, isCustom: !!c.settings,
        })),
      }
    }))

    return {
      scope:     plans[0].scope.name,
      dayType:   plans[0].dayType.name,
      peakBands: {
        morning:   this.PEAK_MORNING,
        afternoon: this.PEAK_AFTERNOON,
        offPeak:   [this.PEAK_MORNING[1], this.PEAK_AFTERNOON[0]] as [number, number],
      },
      plans: result,
    }
  }

  // The plan's score under `cfg` instead of its own settings — same scoring as
  // recalculate(), nothing written.
  private async inheritedPlanScore(planId: string, cfg: PlanningSettings): Promise<number | null> {
    const uncontrolled = await uncontrolledBranchIds(this.prisma, planId)
    const [plan, blocks, matrix] = await Promise.all([
      this.prisma.vehiclePlan.findUnique({
        where:  { id: planId },
        select: { scope: { select: { operators: { select: { branchId: true, share: true } } } } },
      }),
      this.prisma.vehicleBlock.findMany({ where: { vehiclePlanId: planId, ...controlledBlocks(uncontrolled) }, include: SCORING_BLOCK_INCLUDE }),
      this.prisma.travelTimeMatrix.findMany(),
    ])
    const withTrips = blocks.filter(b => b.blockTrips.length > 0)
    if (!plan || withTrips.length === 0) return null

    const matrixKm: Record<string, number> = {}
    for (const m of matrix) matrixKm[`${m.originId}:${m.destinationId}`] = m.distanceKm
    const planTrips  = withTrips.flatMap(b => b.blockTrips.map(bt => ({ departureMinutes: bt.trip.departureMinutes, arrivalMinutes: bt.trip.arrivalMinutes })))
    const aggregates = withTrips.map(b => buildAggregateFromPersisted(b, matrixKm))
    return scoreFromAggregates(aggregates, planTrips, cfg, operatorShares(plan.scope.operators)).score
  }

  // One side of getPlanComparison: the persisted plan summary plus the breakdowns the
  // summary doesn't carry (fleet/km by depot, vehicle type and empresa, vehicles in a
  // trip per hour, pending counts). With `branchId`, everything is over that operator's
  // vehicles only: its lines are the ones it runs, its summary is branchSummary's. Without it,
  // over every vehicle but the uncontrolled companies'. Either way a line shared with vehicles
  // left out has its demand split by each side's part of the supply.
  private async planOverview(planId: string, branchId?: string) {
    const [plan, blocks, { settings: planningCfg }, uncontrolled] = await Promise.all([
      this.prisma.vehiclePlan.findUnique({
        where:  { id: planId },
        select: {
          summary: true,
          dayType:     { select: { code: true } },
          baseDayType: { select: { code: true, name: true } },
          lines:   { select: { lineId: true, isDrifted: true, hasAttributeDrift: true, line: { select: { metrics: true } } } },
        },
      }),
      this.prisma.vehicleBlock.findMany({
        where:  { vehiclePlanId: planId },
        select: {
          vehicleType: true,
          summary:     true,
          hasIssues:   true,
          isStale:     true,
          depot:       { select: { id: true, name: true } },
          branch:      { select: { id: true, name: true } },
          blockTrips:  { select: { trip: { select: { departureMinutes: true, arrivalMinutes: true, route: { select: { lineId: true, direction: true } } } } } },
        },
      }),
      this.resolveSettings(planId),
      uncontrolledBranchIds(this.prisma, planId),
    ])
    if (!plan) throw new NotFoundException('VehiclePlan not found')

    const allWithTrips = blocks.filter(b => b.blockTrips.length > 0)
    const withTrips    = allWithTrips.filter(b => branchId
      ? (b.branch?.id ?? UNASSIGNED_BRANCH) === branchId
      : !isUncontrolled(uncontrolled, { branchId: b.branch?.id ?? null }))
    const lineIds      = new Set(withTrips.flatMap(b => b.blockTrips.map(bt => bt.trip.route.lineId)))
    const lines        = branchId ? plan.lines.filter(l => lineIds.has(l.lineId)) : plan.lines
    const storedSummary = (plan.summary as VehiclePlanSummary | null) ?? null

    type Bucket = { key: string; label: string; fleet: number; km: number }
    const group = (keyOf: (b: typeof withTrips[number]) => { key: string; label: string }): Bucket[] => {
      const map = new Map<string, Bucket>()
      for (const b of withTrips) {
        const { key, label } = keyOf(b)
        const entry = map.get(key) ?? { key, label, fleet: 0, km: 0 }
        entry.fleet++
        entry.km += (b.summary as VehicleBlockSummary | null)?.totalKm ?? 0
        map.set(key, entry)
      }
      return [...map.values()].sort((a, b) => b.fleet - a.fleet)
    }

    // vehicles with a trip overlapping each hour — hours past 24 stay as-is (next-day service)
    const fleetByHour = new Map<number, number>()
    for (const b of withTrips) {
      const hours = new Set<number>()
      for (const { trip } of b.blockTrips) {
        for (let h = Math.floor(trip.departureMinutes / 60); h * 60 < trip.arrivalMinutes; h++) hours.add(h)
      }
      for (const h of hours) fleetByHour.set(h, (fleetByHour.get(h) ?? 0) + 1)
    }

    // supply × demand per hour over the lines with demand recorded for the day type — a line
    // without it would add supply only and make the plan look over-served. A special plan
    // takes its base day type's demand for lines without one of their own.
    const dayTypes: DayTypeCodes = [plan.dayType?.code, plan.baseDayType?.code]
    const supplyDemand = Array.from({ length: 24 }, (_, hour) => ({ hour, demand: 0, supply: 0 }))
    let demandLines = 0, demandFromBaseLines = 0
    for (const pl of lines) {
      const { demand, fromFallback } = lineDemandFor(pl.line.metrics as LineGenMetrics | null, dayTypes)
      if (Object.keys(demand).length === 0) continue
      if (fromFallback) demandFromBaseLines++
      const seriesOf = (from: typeof withTrips) => {
        const lineBlocks = from.filter(b => b.blockTrips.some(bt => bt.trip.route.lineId === pl.lineId))
        const trips = lineBlocks.flatMap(b => b.blockTrips
          .filter(bt => bt.trip.route.lineId === pl.lineId)
          .map(bt => ({ departureMinutes: bt.trip.departureMinutes, vehicleType: b.vehicleType as string, direction: bt.trip.route.direction as string })))
        return this.computeHourlySeries(dayTypes, pl.line.metrics, trips, lineBlocks.map(b => b.vehicleType), planningCfg.vehicleCapacity)
      }
      const series = seriesOf(withTrips)
      const whole  = withTrips.length < allWithTrips.length ? seriesOf(allWithTrips) : series
      // these vehicles' part of the line's supply — in the hour, or over the day in an hour nobody
      // serves; all of it on a line without a trip
      const part = (own: number, all: number) => all > 0 ? own / all : 1
      const dayPart = part(series.kpis.totalDailySupply, whole.kpis.totalDailySupply)
      for (const h of series.hours) {
        const supply = whole.hours[h.hour].supply
        supplyDemand[h.hour].demand += h.demand * (supply > 0 ? part(h.supply, supply) : dayPart)
        supplyDemand[h.hour].supply += h.supply
      }
      demandLines++
    }
    for (const h of supplyDemand) h.demand = Math.round(h.demand)

    return {
      // a plan never calculated has no summary for its operators either
      summary:             branchId && storedSummary ? await this.branchSummary(planId, branchId, planningCfg) : storedSummary,
      lineCount:           lines.length,
      tripCount:           withTrips.reduce((sum, b) => sum + b.blockTrips.length, 0),
      issueBlocks:         withTrips.filter(b => b.hasIssues).length,
      staleBlocks:         withTrips.filter(b => b.isStale).length,
      driftedLines:        lines.filter(l => l.isDrifted || l.hasAttributeDrift).length,
      byDepot:             group(b => ({ key: b.depot.id, label: b.depot.name })),
      byVehicleType:       group(b => ({ key: b.vehicleType, label: VEHICLE_TYPE_LABELS[b.vehicleType] ?? b.vehicleType })),
      byBranch:            group(b => ({ key: b.branch?.id ?? UNASSIGNED_BRANCH, label: b.branch?.name ?? 'Sem empresa' })),
      fleetByHour:         [...fleetByHour.entries()].sort((a, b) => a[0] - b[0]).map(([hour, fleet]) => ({ hour, fleet })),
      supplyDemandByHour:  supplyDemand,
      demandLines,
      // lines whose demand is the base day type's (special plan), and that day type's name
      demandFromBaseLines,
      baseDayTypeName:     plan.baseDayType?.name ?? null,
    }
  }

  // The plan summary over one operator's vehicles. Km and minutes are the blocks' stored ones, so
  // the operators add up to the plan. The score is the plan's calculation over these vehicles
  // alone: the minimum fleet is the one their own trips need, and the operator shares are left
  // out (they compare operators). null: no vehicles of this operator in the plan
  private async branchSummary(planId: string, branchId: string, cfg: PlanningSettings): Promise<VehiclePlanSummary | null> {
    const [blocks, matrix] = await Promise.all([
      this.prisma.vehicleBlock.findMany({
        where:   { vehiclePlanId: planId, branchId: branchId === UNASSIGNED_BRANCH ? null : branchId, blockTrips: { some: {} } },
        include: SCORING_BLOCK_INCLUDE,
      }),
      this.prisma.travelTimeMatrix.findMany(),
    ])
    if (blocks.length === 0) return null

    const matrixKm: Record<string, number> = {}
    for (const m of matrix) matrixKm[`${m.originId}:${m.destinationId}`] = m.distanceKm
    const tripsOf = (b: typeof blocks[number]) => b.blockTrips.map(bt => ({ departureMinutes: bt.trip.departureMinutes, arrivalMinutes: bt.trip.arrivalMinutes }))
    const { score } = scoreFromAggregates(blocks.map(b => buildAggregateFromPersisted(b, matrixKm)), blocks.flatMap(tripsOf), cfg)
    const sum = (key: keyof VehicleBlockSummary) => blocks.reduce((s, b) => s + ((b.summary as VehicleBlockSummary | null)?.[key] ?? 0), 0)

    return {
      score,
      fleetCount:        blocks.length,
      deadrunKm:         sum('deadrunKm'),
      productiveKm:      sum('productiveKm'),
      totalKm:           sum('totalKm'),
      deadrunMinutes:    sum('deadrunMinutes'),
      productiveMinutes: sum('productiveMinutes'),
      totalMinutes:      sum('totalMinutes'),
      ...planPeakFleets(blocks.map(b => ({ trips: tripsOf(b), deadruns: b.blockDeadruns, intervals: b.blockIntervals }))),
    }
  }

  // Shared by getLineHourlySeries (persisted trips) and previewLineHourly (client's
  // in-progress merged trips, stateless) — the only difference between the two call
  // sites is where `trips`/`blockVehicleTypes` come from. `blockVehicleTypes` is one
  // entry per distinct vehicle touching the line — avgCapacity averages over vehicles,
  // not trips, so a vehicle running more trips than another doesn't skew it.
  // `baseDayTypeName`: a special plan's base day type — named in the response when its demand
  // stood in for the line's own (demandFrom)
  private computeHourlySeries(
    dayTypes:          DayTypeCodes,
    lineMetrics:       unknown,
    trips:             { departureMinutes: number; vehicleType: string; direction: string }[],
    blockVehicleTypes: string[],
    capacityByType:    Record<string, number>,
    baseDayTypeName?:  string | null,
  ) {
    const metrics = lineMetrics as LineGenMetrics | null
    const renewal     = metrics?.renewalIndex?.overall ?? 0
    const { demand: demandByDir, fromFallback } = lineDemandFor(metrics, dayTypes) as { demand: Record<string, Record<string, number>>; fromFallback: boolean }

    const capacity = (vehicleType: string) => capacityByType[vehicleType] ?? 0

    // Supply bucketed both overall (for the aggregate hours/kpis below) and per
    // direction (for the "Oferta · Demanda" tab's per-direction charts) — demand is
    // already saved per direction (line.metrics.demand[dayType][direction][hour]).
    const supplyByHour    = new Array(24).fill(0)
    const supplyByHourDir = new Map<string, number[]>()
    for (const t of trips) {
      const hour   = Math.floor(t.departureMinutes / 60) % 24
      const amount = capacity(t.vehicleType) * (1 + renewal / 100)
      supplyByHour[hour] += amount
      const dirArr = supplyByHourDir.get(t.direction) ?? new Array(24).fill(0)
      dirArr[hour] += amount
      supplyByHourDir.set(t.direction, dirArr)
    }
    const capacities  = blockVehicleTypes.map(capacity)
    const avgCapacity = capacities.length > 0 ? Math.round(capacities.reduce((a, b) => a + b, 0) / capacities.length) : 0

    const demandByHour = new Array(24).fill(0)
    for (const hourly of Object.values(demandByDir ?? {})) {
      for (const [hourStr, v] of Object.entries(hourly)) {
        demandByHour[Number(hourStr) % 24] += v
      }
    }

    const r3 = (n: number) => Math.round(n * 1000) / 1000

    const hours = Array.from({ length: 24 }, (_, hour) => {
      const demand  = Math.round(demandByHour[hour])
      const supply  = Math.round(supplyByHour[hour])
      const deficit = Math.max(0, demand - supply)
      // No vehicle running this hour but real demand exists: definitely saturated
      // (worse than any finite ratio), pinned at 2 (the chart's practical max)
      // instead of an unbounded/Infinity value that would skew peakLoadFactor.
      const loadFactor = supply > 0 ? r3(demand / supply) : (demand > 0 ? 2 : 0)
      return { hour, demand, supply, loadFactor, deficit, isPeak: this.isPeakHour(hour) }
    })

    const totalDailyDemand   = hours.reduce((s, h) => s + h.demand, 0)
    const totalDailySupply   = hours.reduce((s, h) => s + h.supply, 0)
    const avgLoadFactor      = totalDailySupply > 0 ? r3(totalDailyDemand / totalDailySupply) : 0
    const saturatedHoursCount = hours.filter(h => h.loadFactor > 1).length
    const totalUnmetDemand   = hours.reduce((s, h) => s + h.deficit, 0)
    const peakLoadFactor     = hours.reduce((m, h) => Math.max(m, h.loadFactor), 0)

    const directionOrder = ['OUTBOUND', 'INBOUND', 'CIRCULAR']
    const directions = [...new Set([...Object.keys(demandByDir ?? {}), ...supplyByHourDir.keys()])]
      .sort((a, b) => directionOrder.indexOf(a) - directionOrder.indexOf(b))
    const byDirection = directions.map(direction => {
      const demandHours = demandByDir?.[direction] ?? {}
      const supplyArr    = supplyByHourDir.get(direction) ?? new Array(24).fill(0)
      return {
        direction,
        hours: Array.from({ length: 24 }, (_, hour) => ({
          hour,
          demand: Math.round(demandHours[String(hour)] ?? 0),
          supply: Math.round(supplyArr[hour]),
        })),
      }
    })

    return {
      hours,
      byDirection,
      demandFrom: fromFallback ? baseDayTypeName ?? null : null,
      kpis: {
        totalDailyDemand, totalDailySupply, avgLoadFactor, saturatedHoursCount, totalUnmetDemand, peakLoadFactor,
        avgCapacity, renewalIndex: renewal,
      },
    }
  }

  // Real hourly oferta×demanda for the "Oferta · Demanda" tab of the line comparativo
  // — this plan's actual generated trips only (never the ACTIVE counterpart: unlike
  // the Comparativo tab, this is a single series for whichever plan is loaded, doc
  // decision). Supply buckets each trip's departure hour with the same
  // capacity-per-trip formula recalculate uses for occupancyIndex (planning settings' vehicleCapacity
  // × renewal); demand comes straight from the line's real imported demand curve.
  async getLineHourlySeries(planId: string, lineId: string) {
    const { plan, line } = await this.resolvePlanAndLine(planId, lineId)
    const blockTrips = await this.prisma.blockTrip.findMany({
      where:  { vehicleBlock: { vehiclePlanId: planId }, trip: { route: { lineId } } },
      select: {
        trip:         { select: { departureMinutes: true, route: { select: { direction: true } } } },
        vehicleBlock: { select: { id: true, vehicleType: true } },
      },
    })

    const trips = blockTrips.map(bt => ({
      departureMinutes: bt.trip.departureMinutes,
      vehicleType:       bt.vehicleBlock.vehicleType,
      direction:         bt.trip.route.direction,
    }))
    const blockVehicleTypes = Array.from(new Map(blockTrips.map(bt => [bt.vehicleBlock.id, bt.vehicleBlock.vehicleType])).values())
    const { settings } = await this.resolveSettings(planId)
    return this.computeHourlySeries([plan.dayType?.code, plan.baseDayType?.code], line.metrics, trips, blockVehicleTypes, settings.vehicleCapacity, plan.baseDayType?.name)
  }

  // Stateless counterpart of getLineHourlySeries — same series/kpis, but computed from
  // the client's in-progress merged state (mirrors previewLineScore) instead of
  // persisted BlockTrip rows, for a line not yet saved in this plan.
  async previewLineHourly(planId: string, lineId: string, dto: PreviewLineScoreDto) {
    const { plan, line } = await this.resolvePlanAndLine(planId, lineId)

    const trips = dto.blocks.flatMap(b => {
      const vehicleType = this.resolveVehicleType(b.vehicleType)
      return b.trips.map(t => ({ departureMinutes: t.departureMinutes, vehicleType, direction: t.direction }))
    })
    const blockVehicleTypes = dto.blocks.map(b => this.resolveVehicleType(b.vehicleType))
    const { settings } = await this.resolveSettings(planId)
    return this.computeHourlySeries([plan.dayType?.code, plan.baseDayType?.code], line.metrics, trips, blockVehicleTypes, settings.vehicleCapacity, plan.baseDayType?.name)
  }
}
