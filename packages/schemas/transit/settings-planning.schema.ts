import { z } from 'zod'
import { withMeta } from '../with-meta'
import { VEHICLE_TYPES } from './vehicle-type'

// Banded reward — value maps to [0,1] via floor/idealMin/idealMax/ceiling, weighted
// by `modifier` in the score's weighted average. Used both for criteria with a fixed
// universal acceptable range (lineTransfer...) and for criteria
// expressed as a self-contained ratio/coefficient of variation (preferredVehicleType,
// the line's distributionVariance) — see docs/proposal/vehicle_plan_score_formula_v1.md §4.3.
export const rangeCriterionSchema = z.object({
  active:   z.boolean(),
  modifier: z.number().min(0).max(100),
  floor:    z.number().min(0),
  idealMin: z.number().min(0),
  idealMax: z.number().min(0),
  ceiling:  z.number().min(0),
})

// Banded reward whose floor is never a config constant — it's inferred at runtime
// from the plan/line being scored (theoretical minimum km, peak vehicle requirement).
// idealMax/ceiling are expressed as % over that inferred floor, not absolute values —
// see docs/proposal/vehicle_plan_score_formula_v1.md §6.2.
export const anchoredCriterionSchema = z.object({
  active:              z.boolean(),
  idealMaxOverPercent: z.number().min(0),
  ceilingOverPercent:  z.number().min(0),
  weight:              z.number().min(0),
})

// Defaults measured with the vehicle solver on real plans (weekday, Saturday, Sunday). The
// solver never trades a vehicle for any of them (VehicleImprover: the fleet comes first) — they
// rank the proposals of the same fleet.
const rangeDefault = {
  // line transfers per 100 trips, over the whole plan — the ceiling must stay above what a
  // construction reaches (≈ 6 on a weekday): past it the criterion bottoms out and transfers
  // become free
  lineTransfer:         { active: true, modifier: 50, floor: 0,   idealMin: 0,   idealMax: 0,   ceiling: 4   },
  // % of the trips of lines with a preferred vehicle type (TransitLine.vehicleTypes) running
  // in another type — the required type is a hard rule of the solver, not a criterion
  preferredVehicleType: { active: true, modifier: 30, floor: 0,   idealMin: 0,   idealMax: 0,   ceiling: 35  },
  // % of the trips of routes with a home depot (TransitRoute.homeDepotId) running in a block of
  // another depot — a preference, not a rule: the solver tries the route's depot first and only
  // leaves it when it doesn't fit or the rest of the score pays for it
  preferredDepot:       { active: true, modifier: 30, floor: 0,   idealMin: 0,   idealMax: 0,   ceiling: 20  },
  // largest gap (p.p.) between an operator's share of the fleet and its ScopeOperator.share,
  // among the operators with a share (normalized over them), the share taken as the closest split
  // in whole vehicles — docs/architecture/transit/solver.md
  operatorShareFleet:   { active: true, modifier: 35, floor: 0,   idealMin: 0,   idealMax: 0,   ceiling: 3   },
  // same, over productive km (deadrun km would otherwise buy a closer split)
  operatorShareKm:      { active: true, modifier: 20, floor: 0,   idealMin: 0,   idealMax: 0,   ceiling: 2   },
}

const anchoredDefault = {
  // realized totalKm / theoretical minimum (= sum of trip km, deadrun zero)
  totalKm:    { active: true, idealMaxOverPercent: 8,  ceilingOverPercent: 30, weight: 40 },
  // realized fleetCount / theoretical minimum (peak vehicle requirement)
  fleetUsage: { active: true, idealMaxOverPercent: 0,  ceilingOverPercent: 20, weight: 120 },
}

// Criteria scoped to a single line's own operation — never influenced by
// interlining/reuse decisions across lines (those are plan-level, see §2.1 of the
// proposal doc). Independent weighted-average pool from the plan-level one above.
const lineDefault = {
  // hourly occupancy (demand/supply), banded both sides, evaluated per direction
  demandMatch:          { active: true, modifier: 25, floor: 0, idealMin: 50, idealMax: 90,  ceiling: 130 },
  // coefficient of variation of headway gaps within a direction (%)
  headwayRegularity:    { active: true, modifier: 20, floor: 0, idealMin: 0,  idealMax: 25,  ceiling: 70  },
  // largest gap between consecutive departures, minutes
  maxGap:               { active: true, modifier: 15, floor: 0, idealMin: 0,  idealMax: 60,  ceiling: 180 },
  // peak-hour supply share vs peak-hour demand share, % (100 = perfectly matched)
  peakConcentration:    { active: true, modifier: 15, floor: 0, idealMin: 80, idealMax: 120, ceiling: 200 },
  // coefficient of variation of km/vehicle contributed to this line (%)
  distributionVariance: { active: true, modifier: 15, floor: 0, idealMin: 0,  idealMax: 20,  ceiling: 60  },
  // realized fleetSize / theoretical minimum (peak vehicle requirement, this line only)
  fleetUsage:           { active: true, idealMaxOverPercent: 10, ceilingOverPercent: 50, weight: 25 },
}

// nominal passengers per vehicle (seated + standing) of each type — supply for the line score
// (occupancy, oferta × demanda), the line schedule generator and the goal planning analysis; a
// plan works with types, never with a physical vehicle (Vehicle.totalCapacity is the fleet's
// own, per vehicle). Defaults = the values the line score used while they were hardcoded
const vehicleCapacityDefault = { STANDARD: 80, ARTICULATED: 120, BI_ARTICULATED: 160, MICRO_BUS: 30, MINIBUS: 20, VAN: 15 }

export const planningSettingsSchema = withMeta(z.object({
  // least time a vehicle stays at the terminal between two trips at the same place — a hard
  // rule of the vehicle solver, and the import's normalization target
  minLayoverMinutes:        z.number().int().min(0).max(60).default(5),
  // longest a vehicle may wait between two trips where no route lets it stand
  // (RouteLocality.allowsVehicleStand) — longer, it goes back to the depot in between, and with no
  // time for that round trip the trips can't follow each other. Never below minLayoverMinutes (nor,
  // for the solver, below the line's own turnaround). A hard rule of the vehicle solver, the line
  // and goal generators, and the plan's STAND_NOT_ALLOWED check
  maxNoStandWaitMinutes:    z.number().int().min(0).max(120).default(10),
  // "Consistir linha da empresa" — a hard rule of the vehicle solver: a block only goes to an
  // empresa that operates every line of its trips (LineOperator; a line with none: any)
  restrictToBranchLines:    z.boolean().default(false),
  // a vehicle block's longest span, first departure to last arrival — a hard rule of the vehicle
  // solver and of trip groups (minutes); null (the default): no limit. Off by default: the
  // crew's limits are the crew settings' — this is the vehicle's own (a depot window for
  // fueling / cleaning, an electric bus's range)
  maxBlockDurationMinutes:  z.number().int().min(60).max(1440).nullable().default(null),
  stopNoImprovementMinutes: z.number().int().min(1).max(1440).default(10),
  stopMaxTotalMinutes:      z.number().int().min(1).max(4320).default(240),

  // own default: settings stored before it existed still parse
  vehicleCapacity: z.record(z.enum(VEHICLE_TYPES), z.number().int().min(1).max(500)).default(vehicleCapacityDefault),

  range: z.object({
    lineTransfer:         rangeCriterionSchema,
    // own defaults: settings stored before these criteria existed still parse
    preferredVehicleType: rangeCriterionSchema.default(rangeDefault.preferredVehicleType),
    preferredDepot:       rangeCriterionSchema.default(rangeDefault.preferredDepot),
    operatorShareFleet:   rangeCriterionSchema.default(rangeDefault.operatorShareFleet),
    operatorShareKm:      rangeCriterionSchema.default(rangeDefault.operatorShareKm),
  }).default(rangeDefault),

  anchored: z.object({
    totalKm:    anchoredCriterionSchema,
    fleetUsage: anchoredCriterionSchema,
  }).default(anchoredDefault),

  line: z.object({
    demandMatch:          rangeCriterionSchema,
    headwayRegularity:    rangeCriterionSchema,
    maxGap:               rangeCriterionSchema,
    peakConcentration:    rangeCriterionSchema,
    distributionVariance: rangeCriterionSchema,
    fleetUsage:           anchoredCriterionSchema,
  }).default(lineDefault),
}), {
  // Servido junto de General/Schedule pela página custom `transit/settings` — não deve
  // aparecer como resource próprio no sidebar/discovery.
  label:  'Configurações de Planejamento',
  hidden: true,
})

export type PlanningSettings   = z.infer<typeof planningSettingsSchema>
export type RangeCriterion     = z.infer<typeof rangeCriterionSchema>
export type AnchoredCriterion  = z.infer<typeof anchoredCriterionSchema>
