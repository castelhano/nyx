import { z } from 'zod'

// Goal planning (docs/architecture/transit/goal-planning.md) — what the user asks for.
export const GOAL_KINDS = ['FLEET_REDUCE', 'FLEET_INCREASE', 'KM_REDUCE', 'KM_INCREASE'] as const
export type GoalKind = (typeof GOAL_KINDS)[number]

export const isFleetGoal  = (kind: GoalKind) => kind === 'FLEET_REDUCE' || kind === 'FLEET_INCREASE'
export const isReduceGoal = (kind: GoalKind) => kind === 'FLEET_REDUCE' || kind === 'KM_REDUCE'

// where a km goal may cut or add trips: the whole day, outside the two peaks, or between two hours
export const goalKmWindowSchema = z.object({
  mode: z.enum(['ALL', 'OFF_PEAK', 'RANGE']).default('ALL'),
  // RANGE only — decimal hours, half-hour steps (the bands are cut at these limits)
  from: z.number().min(0).max(24).nullable().default(null),
  to:   z.number().min(0).max(24).nullable().default(null),
})
export type GoalKmWindow = z.infer<typeof goalKmWindowSchema>

export const vehiclePlanGoalSchema = z.object({
  kind: z.enum(GOAL_KINDS).default('FLEET_REDUCE'),
  // FLEET_*: cars — no half hour above (peak − amount), or up to (peak + amount) more where the
  // supply is short; KM_*: % of the productive km
  amount: z.number().positive().max(500),
  kmWindow: goalKmWindowSchema.default({ mode: 'ALL', from: null, to: null }),
  // empresas the goal is measured on — empty: the whole plan
  branchIds:     z.array(z.uuid()).default([]),
  // lines the suggestion may touch — empty: every line of the plan
  lineIds:       z.array(z.uuid()).default([]),
  // lines the suggestion never touches
  lockedLineIds: z.array(z.uuid()).default([]),
  // most cars a single band of a line may lose (or gain) — null: no limit (a band keeps at least 1)
  maxCutPerBand: z.number().int().min(1).nullable().default(null),
  // longest headway a cut may leave — null: the line criterion maxGap.ceiling
  maxHeadwayMinutes: z.number().int().min(1).nullable().default(null),
  // lines with no demand data enter only after the ones with demand run out
  useLinesWithoutDemand: z.boolean().default(true),
  // FEWEST_LINES: concentrate the changes on as few lines as possible (each line changed diverges
  // from its OSO); LEAST_IMPACT: the smallest change per line, spread over more lines
  strategy: z.enum(['FEWEST_LINES', 'LEAST_IMPACT']).default('FEWEST_LINES'),
  // more hours the bands are cut at (decimal) — the adherence's band limits, so its cuts land on the
  // same bands here
  splits: z.array(z.number().min(0).max(30)).max(200).default([]),
}).superRefine((goal, ctx) => {
  if (isFleetGoal(goal.kind) && !Number.isInteger(goal.amount)) {
    ctx.addIssue({ code: 'custom', path: ['amount'], message: 'Meta de frota em carros inteiros' })
  }
  if (!isFleetGoal(goal.kind) && goal.amount > 100) {
    ctx.addIssue({ code: 'custom', path: ['amount'], message: 'Meta de km em % (até 100)' })
  }
  const w = goal.kmWindow
  if (w.mode === 'RANGE' && (w.from == null || w.to == null || w.to <= w.from)) {
    ctx.addIssue({ code: 'custom', path: ['kmWindow'], message: 'Informe o início e o fim da faixa da meta de km' })
  }
})
export type VehiclePlanGoal      = z.infer<typeof vehiclePlanGoalSchema>
export type VehiclePlanGoalInput = z.input<typeof vehiclePlanGoalSchema>

// "Gerar tabelas" — the goal as analyzed and the changes the user kept (dropped lines left out);
// cut > 0 takes cars out of the band, cut < 0 adds them
export const vehiclePlanGoalGenerateSchema = z.object({
  goal:   vehiclePlanGoalSchema,
  levers: z.array(z.object({
    lineId:    z.uuid(),
    bandIndex: z.number().int().min(0),
    cut:       z.number().int().refine(v => v !== 0),
  })).min(1),
  // lines whose cuts came from the adherence ("Ajustar") — only for the log: their goal was worked out
  // from the cuts, not asked for
  adherenceLineIds: z.array(z.uuid()).default([]),
  // trunks the planner confirmed for interleaving (either order) — trunkRoles picks who fits into whom
  interleave: z.array(z.object({ lineId: z.uuid(), partnerLineId: z.uuid() })).default([]),
})
export type VehiclePlanGoalGenerate = z.infer<typeof vehiclePlanGoalGenerateSchema>
