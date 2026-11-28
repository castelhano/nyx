import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common'
import {
  vehiclePlanGoalSchema, vehiclePlanGoalGenerateSchema, buildGoalContext, suggestGoalLevers, evaluateGoal,
  lineVehicleCapacity, goalSeedWindows, goalBandSplits, goalGenerationWindows, assignBlockBranches, distributeDepots, buildGoalLineAdds,
  generateRounds, assignRoundsToBlocks, goalLineEnds, trimRoundsToService, routeStopFractions, repairFragment, DEFAULT_MANEUVER_MARGIN_MINUTES, GOAL_NO_BRANCH,
  type VehiclePlanGoal, type GoalContext, type GoalLever, type GoalEvaluation, type GoalWindowChange,
  type GoalBlockInput, type GoalLineInput, type GoalRouteRef, type LineGenMetrics, type LineVehicleTypes,
  type Direction, type GenAnchor, type VehiclePlanDiff, type GoalKind,
} from '@nyx/schemas'
import { PrismaService } from '../../../../../prisma/prisma.service'
import { TransitGeneralConfigService } from '../../../settings/transit-general-config.service'
import { VehiclePlanService } from '../vehicle-plan.service'
import { vehicleStandRule } from '../block-issues.utils'

export interface GoalOptions {
  plan:     { id: string; description: string | null; status: string; dayTypeName: string }
  // branchIds: the empresas whose blocks run the line in this plan
  lines:    { lineId: string; code: string; name: string; branchIds: string[] }[]
  branches: { id: string; name: string; abbr: string }[]
}

export interface GoalAnalysis {
  goal:       VehiclePlanGoal
  context:    GoalContext
  levers:     GoalLever[]
  evaluation: GoalEvaluation
}

export interface GoalGenerationLine {
  lineId:   string
  code:     string
  trips:    number
  blocks:   number
  // cut bands: fleet and cycle before → after (the cycle made whole for the new headway)
  changes:  GoalWindowChange[]
  warnings: string[]
}

export interface GoalGenerationResult {
  kind:      GoalKind
  // the plan's peak before, the goal's ceiling, the generated plan's peak (same measure)
  reference: number
  ceiling:   number
  after:     number
  // productive km of the goal's empresas before, the generated plan's, and the km goal (null:
  // fleet goal)
  kmBefore:  number
  kmAfter:   number
  kmTarget:  number | null
  reached:   boolean
  lines:     GoalGenerationLine[]
  skipped:   { lineId: string; code: string; reason: string }[]
  // trips at or past midnight are kept as they were (the generation windows end at 24 h)
  keptAfterMidnight: number
  // blocks of other lines that ran trips of a regenerated line: they keep their other trips, and get
  // their access / return back when it hung on a removed trip
  fragments: number
  warnings:  string[]
}

interface LoadedContext {
  context:    GoalContext
  lineInputs: GoalLineInput[]
  planCode:   string
}

// Goal planning (docs/proposal/plan_goal_planning_v1.md) — the analysis only reads the plan; the
// generation regenerates the lines with cuts in it (a draft) through applyDiff.
@Injectable()
export class VehiclePlanGoalService {
  constructor(
    private readonly prisma:        PrismaService,
    private readonly plans:         VehiclePlanService,
    private readonly generalConfig: TransitGeneralConfigService,
  ) {}

  // what the goal form offers: the plan's lines (with the empresas running them) and its scope's empresas
  async options(planId: string): Promise<GoalOptions> {
    const [plan, runs] = await Promise.all([this.prisma.vehiclePlan.findUnique({
      where:  { id: planId },
      select: {
        id: true, description: true, status: true,
        dayType: { select: { name: true } },
        lines:   { select: { lineId: true, line: { select: { code: true, name: true } } } },
        scope:   { select: { operators: { select: { branchId: true, abbr: true, branch: { select: { name: true } } } } } },
      },
    }), this.prisma.vehicleBlock.findMany({
      where:  { vehiclePlanId: planId, branchId: { not: null } },
      select: { branchId: true, blockTrips: { select: { trip: { select: { route: { select: { lineId: true } } } } } } },
    })])
    if (!plan) throw new NotFoundException('VehiclePlan not found')

    const branchesByLine = new Map<string, Set<string>>()
    for (const block of runs) {
      for (const { trip } of block.blockTrips) {
        const set = branchesByLine.get(trip.route.lineId) ?? new Set<string>()
        if (block.branchId) set.add(block.branchId)
        branchesByLine.set(trip.route.lineId, set)
      }
    }
    return {
      plan:     { id: plan.id, description: plan.description, status: plan.status, dayTypeName: plan.dayType.name },
      lines:    plan.lines
        .map(l => ({ lineId: l.lineId, code: l.line.code, name: l.line.name, branchIds: [...(branchesByLine.get(l.lineId) ?? [])] }))
        .sort((a, b) => a.code.localeCompare(b.code, 'pt-BR', { numeric: true })),
      branches: plan.scope.operators
        .map(o => ({ id: o.branchId, name: o.branch.name, abbr: o.abbr }))
        .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')),
    }
  }

  async analyze(planId: string, body: unknown): Promise<GoalAnalysis> {
    const parsed = vehiclePlanGoalSchema.safeParse(body)
    if (!parsed.success) throw new BadRequestException(parsed.error.issues.map(i => i.message))
    const goal = parsed.data
    const { context } = await this.loadContext(planId, goalBandSplits(goal))
    const levers = suggestGoalLevers(context, goal)
    return { goal, context, levers, evaluation: evaluateGoal(context, goal, levers) }
  }

  // "Gerar tabelas": regenerates every line with a cut — the cut bands at the new fleet, the others at
  // the plan's own frequency — and applies it all in one applyDiff (a draft only)
  async generate(planId: string, body: unknown, userId: string | undefined): Promise<GoalGenerationResult> {
    const parsed = vehiclePlanGoalGenerateSchema.safeParse(body)
    if (!parsed.success) throw new BadRequestException(parsed.error.issues.map(i => i.message))
    const { goal, levers } = parsed.data

    const plan = await this.prisma.vehiclePlan.findUnique({ where: { id: planId }, select: { status: true, dayTypeId: true, baseDayTypeId: true } })
    if (!plan) throw new NotFoundException('VehiclePlan not found')
    if (plan.status !== 'DRAFT') throw new BadRequestException('Só um plano rascunho pode ser gerado — crie uma cópia do plano')

    const splits = goalBandSplits(goal)
    const { context, lineInputs, planCode } = await this.loadContext(planId, splits)
    const before = evaluateGoal(context, goal, levers)

    const lineIds = [...new Set(levers.map(l => l.lineId))]
    const [routes, trips, oldBlocks, requirements, localities, matrix, stand, general] = await Promise.all([
      this.prisma.transitRoute.findMany({
        where:  { lineId: { in: lineIds }, isActive: true },
        select: {
          id: true, lineId: true, direction: true, isPrimary: true, originLocalityId: true, destinationLocalityId: true, homeDepotId: true,
          localities: { select: { localityId: true, sequence: true, deltaMinutes: true, deltaKm: true } },
        },
      }),
      this.prisma.transitTrip.findMany({
        where:  { vehiclePlanId: planId, route: { lineId: { in: lineIds } } },
        select: { id: true, departureMinutes: true, route: { select: { lineId: true, direction: true } }, blockTrips: { select: { vehicleBlockId: true }, take: 1 } },
      }),
      this.prisma.vehicleBlock.findMany({
        where:  { vehiclePlanId: planId, blockTrips: { some: { trip: { route: { lineId: { in: lineIds } } } } } },
        select: { branchId: true, depotId: true, blockTrips: { select: { trip: { select: { route: { select: { lineId: true } } } } } } },
      }),
      this.prisma.lineServiceRequirement.findMany({
        where:  { lineId: { in: lineIds }, dayTypeId: { in: [plan.dayTypeId, ...(plan.baseDayTypeId ? [plan.baseDayTypeId] : [])] } },
        select: { id: true, lineId: true, dayTypeId: true, direction: true, kind: true, localityId: true, label: true, earliestMinutes: true, latestMinutes: true },
      }),
      this.prisma.transitLocality.findMany({ select: { id: true, name: true, isDepot: true } }),
      this.prisma.travelTimeMatrix.findMany({ select: { originId: true, destinationId: true, baseMinutes: true, speedRatio: true } }),
      vehicleStandRule(this.prisma, this.generalConfig),
      this.generalConfig.get(),
    ])
    const intervalType = general.defaultIntervalTypeId
      ? await this.prisma.intervalType.findUnique({ where: { id: general.defaultIntervalTypeId }, select: { id: true, minMinutes: true, maxMinutes: true } })
      : null

    // matrix minutes as the plan editor and the solver round them (block-issues.utils travelMinutesOf)
    const matrixMinutes = new Map(matrix.map(m => [`${m.originId}:${m.destinationId}`, Math.round(m.baseMinutes * m.speedRatio)]))
    const travel        = (from: string, to: string) => matrixMinutes.get(`${from}:${to}`)
    const localityName = new Map(localities.map(l => [l.id, l.name]))
    const depotIds     = localities.filter(l => l.isDepot).map(l => l.id)
    const linesById    = new Map(context.lines.map(l => [l.lineId, l]))
    const inputsById   = new Map(lineInputs.map(l => [l.lineId, l]))

    const diff: VehiclePlanDiff = {
      tripUpdates: [], deadrunUpdates: [], intervalUpdates: [], tripDeletes: [], deadrunDeletes: [], intervalDeletes: [],
      adds: [], lineSchedulePins: [], blockUpdates: [], propagateTripIds: [], renumberBlocks: false, moves: [],
    }
    const result: GoalGenerationResult = {
      kind: goal.kind, reference: before.reference, ceiling: before.ceiling, after: before.reference,
      kmBefore: before.kmBefore, kmAfter: before.kmBefore, kmTarget: before.kmTarget, reached: false,
      lines: [], skipped: [], keptAfterMidnight: 0, fragments: 0, warnings: [],
    }
    const logs: { lineId: string; dayTypeCode: string; output: unknown }[] = []

    for (const lineId of lineIds) {
      const line  = linesById.get(lineId)
      const input = inputsById.get(lineId)
      if (!line || !input) continue
      const skip = (reason: string) => result.skipped.push({ lineId, code: line.code, reason })

      if (line.alerts.includes('NO_CYCLE')) { skip('Sem ciclo cadastrado em parte do dia — a linha não pode ser regenerada inteira'); continue }
      if (line.alerts.includes('ONE_WAY'))  { skip('Sentido único em parte do dia — a geração em ida e volta não reproduz a linha'); continue }

      // one route per direction: the primary, else any active one
      const routeRows = new Map<Direction, (typeof routes)[number]>()
      for (const r of routes.filter(x => x.lineId === lineId)) {
        const cur = routeRows.get(r.direction)
        if (!cur || (r.isPrimary && !cur.isPrimary)) routeRows.set(r.direction, r)
      }
      const routeByDir: Partial<Record<Direction, GoalRouteRef>> = {}
      for (const [dir, r] of routeRows) {
        routeByDir[dir] = { routeId: r.id, originLocalityId: r.originLocalityId, destinationLocalityId: r.destinationLocalityId, homeDepotId: r.homeDepotId }
      }
      if (!routeByDir.OUTBOUND || !routeByDir.INBOUND) { skip('Sem rota cadastrada de ida e de volta'); continue }

      const lineTrips = trips.filter(t => t.route.lineId === lineId)
      const sameDay   = lineTrips.filter(t => t.departureMinutes < 1440)
      if (sameDay.length === 0) { skip('Sem viagens no plano'); continue }
      result.keptAfterMidnight += lineTrips.length - sameDay.length

      // the new OSO keeps the day's first and last trips, and the other end's opening and closing
      // when a car starts or ends there (goalLineEnds)
      const ends = goalLineEnds(sameDay.map(t => ({ direction: t.route.direction, departureMinutes: t.departureMinutes, blockId: t.blockTrips[0]?.vehicleBlockId ?? null })))!
      const { opStart, opEnd } = ends

      // marcos → anchors, of the day type the line's data comes from, measured on the generation's routes
      const reqDayTypeId = input.dayTypeCode === planCode ? plan.dayTypeId : plan.baseDayTypeId
      const anchors: GenAnchor[] = []
      for (const r of requirements.filter(q => q.lineId === lineId && q.dayTypeId === reqDayTypeId)) {
        const route = routeRows.get(r.direction)
        if (!route) continue
        let fraction = r.kind === 'BOARDING' ? 0 : 1
        if (r.localityId) {
          const stop = routeStopFractions(route.localities).find(s => s.localityId === r.localityId)
          if (!stop) continue
          fraction = stop.fraction
        }
        anchors.push({ id: r.id, label: r.label, direction: r.direction, fraction, from: r.earliestMinutes, to: r.latestMinutes })
      }

      const cuts = new Map(levers.filter(l => l.lineId === lineId).map(l => [l.bandIndex, l.cut]))
      const seed = goalSeedWindows(input.metrics, input.dayTypeCode, input.capacity, splits)
      const { windows, changes } = goalGenerationWindows(seed, line.bands, cuts)
      const generated = generateRounds(windows, opStart, opEnd, ends.firstDirection, ends.lastDirection, [...ends.anchors, ...anchors])
      const rounds    = trimRoundsToService(generated.rounds, opStart, opEnd)
      const warnings  = generated.warnings
      const blocks = assignRoundsToBlocks(rounds, DEFAULT_MANEUVER_MARGIN_MINUTES)
      if (blocks.length === 0) { skip('O gerador não produziu viagens — revise as janelas de ciclo da linha'); continue }

      // empresa per block from the bands' split; depots as each empresa's blocks of the line used them
      const branches = assignBlockBranches(blocks, line.bands, windows)
      const depotWeights = new Map<string, Map<string, number>>()
      for (const b of oldBlocks.filter(x => x.blockTrips.some(bt => bt.trip.route.lineId === lineId))) {
        const key = b.branchId ?? GOAL_NO_BRANCH
        const m = depotWeights.get(key) ?? new Map<string, number>()
        m.set(b.depotId, (m.get(b.depotId) ?? 0) + 1)
        depotWeights.set(key, m)
      }
      const blockDepots = new Array<string | null>(blocks.length).fill(null)
      for (const key of new Set(branches)) {
        const idx = branches.flatMap((b, i) => (b === key ? [i] : []))
        const weights = [...(depotWeights.get(key) ?? new Map<string, number>()).entries()].map(([depotId, count]) => ({ depotId, count }))
        distributeDepots(idx.length, weights).forEach((d, k) => { blockDepots[idx[k]] = d })
      }

      const built = buildGoalLineAdds({
        blocks, routes: routeByDir, blockDepots, blockBranches: branches,
        localityName: id => localityName.get(id) ?? '?',
        travel, standMinutes: stand.minMinutes, standAllowed: stand.allowed,
        intervalType, depotIds,
      })

      diff.tripDeletes.push(...sameDay.map(t => t.id))
      diff.adds.push(...built.adds)
      diff.blockUpdates.push(...built.blockUpdates)

      // the closing pass and the first/last-trip anchors are the goal's own rule, not news to the user
      const ownRule = (w: string) => w.startsWith('Última viagem (') || /^Reforço inserido para o marco "(Primeira|Última) viagem/.test(w)
      const lineWarnings = [...warnings.filter(w => !ownRule(w)), ...built.warnings]
      result.lines.push({ lineId, code: line.code, trips: built.trips, blocks: blocks.length, changes, warnings: lineWarnings })
      logs.push({
        lineId, dayTypeCode: input.dayTypeCode,
        output: {
          source: 'goal-planning', goal, lineId, lineCode: line.code, dayTypeCode: input.dayTypeCode,
          params: { opStart, opEnd, firstTripDirection: 'OUTBOUND', lastTripDirection: 'INBOUND', maneuverMargin: DEFAULT_MANEUVER_MARGIN_MINUTES },
          cuts: [...cuts.entries()].map(([bandIndex, cut]) => ({ bandIndex, cut })),
          windows, changes,
          summary: { blockCount: blocks.length, totalTrips: built.trips },
          warnings: lineWarnings,
        },
      })
    }

    if (result.lines.length === 0) {
      throw new BadRequestException('Nenhuma linha pôde ser gerada: ' + result.skipped.map(s => `${s.code} — ${s.reason}`).join('; '))
    }

    // fragments: a block that ran a regenerated line together with others keeps the others' trips,
    // made whole again (repairFragment) — its access / return and the moves between what's left
    const deleted = new Set(diff.tripDeletes)
    const touched = await this.prisma.vehicleBlock.findMany({
      where:  { vehiclePlanId: planId, blockTrips: { some: { tripId: { in: [...deleted] } } } },
      select: {
        id: true, depotId: true,
        blockDeadruns:  { select: { id: true, type: true, departureMinutes: true } },
        blockIntervals: { select: { id: true, departureMinutes: true } },
        blockTrips: { select: { id: true, trip: { select: {
          id: true, departureMinutes: true, arrivalMinutes: true,
          route: { select: { originLocalityId: true, destinationLocalityId: true } },
        } } } },
      },
    })
    let unresolved = 0
    for (const block of touched) {
      const repair = repairFragment({
        blockId: block.id, depotId: block.depotId,
        trips: block.blockTrips.map(bt => ({
          blockTripId:           bt.id,
          departureMinutes:      bt.trip.departureMinutes,
          arrivalMinutes:        bt.trip.arrivalMinutes,
          originLocalityId:      bt.trip.route.originLocalityId,
          destinationLocalityId: bt.trip.route.destinationLocalityId,
          removed:               deleted.has(bt.trip.id),
        })),
        deadruns:  block.blockDeadruns,
        intervals: block.blockIntervals,
        travel,
        localityName: id => localityName.get(id) ?? '?',
      })
      if (block.blockTrips.some(bt => !deleted.has(bt.trip.id))) result.fragments++
      diff.deadrunDeletes.push(...repair.deadrunDeletes)
      diff.intervalDeletes.push(...repair.intervalDeletes)
      diff.adds.push(...repair.adds)
      unresolved += repair.unresolved
    }
    if (unresolved > 0) result.warnings.push(`${unresolved} ligação(ões) em carros de outras linhas sem tempo na matriz ou sem tempo hábil — revise no Gantt`)

    await this.plans.applyDiff(planId, diff)
    for (const log of logs) {
      await this.plans.logGeneration(planId, log.lineId, log.dayTypeCode, log.output, userId ?? '').catch(() => undefined)
    }

    // verification: the generated plan measured as the analysis measures it (no cuts on top)
    const after    = evaluateGoal((await this.loadContext(planId, splits)).context, goal, [])
    result.after   = after.reference
    result.kmAfter = after.kmBefore
    switch (goal.kind) {
      case 'FLEET_REDUCE':   result.reached = result.after <= result.ceiling; break
      case 'FLEET_INCREASE': result.reached = result.after >= result.ceiling; break
      case 'KM_REDUCE':      result.reached = result.kmAfter <= result.kmTarget! + 0.5 && result.after <= result.reference; break
      case 'KM_INCREASE':    result.reached = result.kmAfter >= result.kmTarget! - 0.5 && result.after <= result.reference; break
    }
    return result
  }

  // the analysis context of the plan as it is now, its bands cut at `splits` (goalBandSplits)
  private async loadContext(planId: string, splits: number[]): Promise<LoadedContext> {
    const [plan, blocks, { settings }] = await Promise.all([
      this.prisma.vehiclePlan.findUnique({
        where:  { id: planId },
        select: {
          dayTypeId:     true,
          baseDayTypeId: true,
          dayType:       { select: { code: true } },
          baseDayType:   { select: { code: true } },
          lines: { select: { lineId: true, isDrifted: true, line: { select: { code: true, metrics: true, vehicleTypes: true } } } },
        },
      }),
      this.prisma.vehicleBlock.findMany({
        where:  { vehiclePlanId: planId },
        select: {
          id: true, branchId: true, constraints: true,
          blockTrips: { select: { trip: { select: {
            departureMinutes: true, arrivalMinutes: true, bundleId: true,
            route: { select: { lineId: true, direction: true } },
          } } } },
        },
      }),
      this.plans.resolveSettings(planId),
    ])
    if (!plan) throw new NotFoundException('VehiclePlan not found')

    const lineIds = plan.lines.map(l => l.lineId)
    const dayTypeIds = [plan.dayTypeId, ...(plan.baseDayTypeId ? [plan.baseDayTypeId] : [])]
    const [requirements, routes] = await Promise.all([
      this.prisma.lineServiceRequirement.findMany({
        where:  { lineId: { in: lineIds }, dayTypeId: { in: dayTypeIds } },
        select: { lineId: true, dayTypeId: true, direction: true, label: true, earliestMinutes: true, latestMinutes: true },
      }),
      this.prisma.transitRoute.findMany({
        where:  { lineId: { in: lineIds }, isActive: true },
        select: { lineId: true, direction: true, isPrimary: true, originLocalityId: true, destinationLocalityId: true },
      }),
    ])
    // km per direction: the line's registered extension, else the matrix distance of its primary route
    // (the same fallback as the line summary)
    const primary = new Map<string, (typeof routes)[number]>()
    for (const r of routes) {
      const key = `${r.lineId}:${r.direction}`
      const cur = primary.get(key)
      if (!cur || (r.isPrimary && !cur.isPrimary)) primary.set(key, r)
    }
    const pairs = [...primary.values()].map(r => ({ originId: r.originLocalityId, destinationId: r.destinationLocalityId }))
    const distances = pairs.length > 0
      ? await this.prisma.travelTimeMatrix.findMany({ where: { OR: pairs }, select: { originId: true, destinationId: true, distanceKm: true } })
      : []
    const distanceOf = new Map(distances.map(d => [`${d.originId}:${d.destinationId}`, d.distanceKm]))
    const kmByDirection = (lineId: string, metrics: { extensionKm?: Record<string, number> } | null) => {
      const out: Partial<Record<Direction, number>> = {}
      for (const dir of ['OUTBOUND', 'INBOUND', 'CIRCULAR'] as Direction[]) {
        const r  = primary.get(`${lineId}:${dir}`)
        const km = metrics?.extensionKm?.[dir] ?? (r ? distanceOf.get(`${r.originLocalityId}:${r.destinationLocalityId}`) : undefined)
        if (km != null) out[dir] = km
      }
      return out
    }

    const lockedTrips  = new Map<string, number>()
    const bundledTrips = new Map<string, number>()
    const blockInputs: GoalBlockInput[] = blocks.map(b => {
      const locked = !!(b.constraints as { locked?: boolean } | null)?.locked
      return {
        id:       b.id,
        branchId: b.branchId,
        trips:    b.blockTrips.map(({ trip }) => {
          const lineId = trip.route.lineId
          if (locked)        lockedTrips.set(lineId, (lockedTrips.get(lineId) ?? 0) + 1)
          if (trip.bundleId) bundledTrips.set(lineId, (bundledTrips.get(lineId) ?? 0) + 1)
          return { lineId, direction: trip.route.direction, departureMinutes: trip.departureMinutes, arrivalMinutes: trip.arrivalMinutes }
        }),
      }
    })

    const planCode = plan.dayType.code
    const baseCode = plan.baseDayType?.code ?? null

    const lineInputs: GoalLineInput[] = plan.lines.map(pl => {
      const metrics = pl.line.metrics as LineGenMetrics | null
      // a special plan reads its base day type's data while the line has none of its own
      const hasOwn = !!(metrics?.windows?.[planCode] || metrics?.demand?.[planCode])
      const useBase = !hasOwn && !!baseCode
      const dayTypeCode = useBase && baseCode ? baseCode : planCode
      const reqDayTypeId = useBase ? plan.baseDayTypeId : plan.dayTypeId
      return {
        lineId:       pl.lineId,
        code:         pl.line.code,
        metrics,
        dayTypeCode,
        capacity:     lineVehicleCapacity(settings.vehicleCapacity, (pl.line.vehicleTypes as LineVehicleTypes | null)?.preferred),
        requirements: requirements
          .filter(r => r.lineId === pl.lineId && r.dayTypeId === reqDayTypeId)
          .map(r => ({ label: r.label, direction: r.direction, earliestMinutes: r.earliestMinutes, latestMinutes: r.latestMinutes })),
        lockedTrips:  lockedTrips.get(pl.lineId) ?? 0,
        bundledTrips: bundledTrips.get(pl.lineId) ?? 0,
        isDrifted:    pl.isDrifted,
        kmByDirection: kmByDirection(pl.lineId, pl.line.metrics as { extensionKm?: Record<string, number> } | null),
      }
    })

    const context = buildGoalContext(blockInputs, lineInputs, { demandMatch: settings.line.demandMatch, maxGap: settings.line.maxGap }, splits)
    return { context, lineInputs, planCode }
  }
}
