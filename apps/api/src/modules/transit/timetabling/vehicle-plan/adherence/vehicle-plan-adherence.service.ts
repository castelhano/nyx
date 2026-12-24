import { BadRequestException, Injectable } from '@nestjs/common'
import {
  analyzeAdherence, adherenceQuerySchema, ADHERENCE_REFERENCES,
  type AdherenceUnit, type AdherenceIntensity, type AdherenceMode,
} from '@nyx/schemas'
import { PrismaService } from '../../../../../prisma/prisma.service'
import { GoalContextLoader } from '../goal/goal-context.loader'
import { VehiclePlanGoalService, type GoalOptions } from '../goal/vehicle-plan-goal.service'

export interface AdherenceResult {
  // the plan, its lines (names, empresas running them) and its scope's empresas — the goal's options
  options:      GoalOptions
  // what the need is sized at, and the longest headway a cut may leave (maxGap's ideal)
  // and the most of a band's frequency a cut may take (null: no limit)
  reference:    { peakHours: [number, number][]; peak: number; offPeak: number; maxCutShare: number | null; maxHeadway: number }
  // the query as applied
  branchIds:    string[]
  families:     boolean
  intensity:    AdherenceIntensity
  mode:         AdherenceMode
  units:        AdherenceUnit[]
  // names of the day types a demand was borrowed from (AdherenceUnit.demandFrom)
  dayTypeNames: Record<string, string>
}

// Adherence — supply × demand per line of a plan. Reads only; the adjustment is made in the goal.
@Injectable()
export class VehiclePlanAdherenceService {
  constructor(
    private readonly prisma:   PrismaService,
    private readonly contexts: GoalContextLoader,
    private readonly goals:    VehiclePlanGoalService,
  ) {}

  async analyze(planId: string, query: unknown): Promise<AdherenceResult> {
    const parsed = adherenceQuerySchema.safeParse(query ?? {})
    if (!parsed.success) throw new BadRequestException(parsed.error.issues.map(i => i.message))
    const { branches: branchIds, families, intensity, peaks, mode } = parsed.data

    const [options, { context, lineInputs, planCode, baseCode, parentOf }] = await Promise.all([
      this.goals.options(planId),
      this.contexts.load(planId),
    ])
    const units = analyzeAdherence(context, lineInputs, { planDayTypeCode: planCode, baseDayTypeCode: baseCode, parentOf, families, branchIds, intensity, peaks, mode })

    const borrowed = [...new Set(units.map(u => u.demandFrom).filter((c): c is string => !!c))]
    const dayTypes = borrowed.length > 0
      ? await this.prisma.dayType.findMany({ where: { code: { in: borrowed } }, select: { code: true, name: true } })
      : []

    return {
      options,
      reference:    {
        peakHours: peaks, ...ADHERENCE_REFERENCES[intensity],
        maxHeadway: context.criteria.maxGap.idealMax,
      },
      branchIds,
      families,
      intensity,
      mode,
      units,
      dayTypeNames: Object.fromEntries(dayTypes.map(d => [d.code, d.name])),
    }
  }
}
