// Pure computation for "trocar OSO" (line-schedule switch) inside a VehiclePlan's
// Gantt — mirrors line-generator.ts (packages/schemas)'s separation (logic here, UI in
// SwitchLineScheduleModal.tsx). Unlike the schedule generator, trips here aren't
// generated from frequency windows: they come 1:1 from the target LineSchedule's
// approved LineDeparture rows, so departureMinutes is fixed and only arrivalMinutes needs
// computing here — the blocks come from the server (solver/line-blocks: the solver's line stage,
// with the empty returns of a one-way line).

// one block as the server proposes it (ProposalBlock): trip ids = the candidates' _tempId
export interface ProposedLineBlock {
  depotId:     string
  branchId:    string | null
  vehicleType: string
  tripIds:     string[]
  deadruns:    { type: 'ACCESS' | 'RETURN' | 'DISPLACEMENT'; originLocalityId: string; destinationLocalityId: string; departureMinutes: number; arrivalMinutes: number }[]
  intervals:   { departureMinutes: number; arrivalMinutes: number }[]
}
export interface LineBlocksProposal {
  blocks:       ProposedLineBlock[]
  intervalType: { id: string; code: string; name: string; isPaid: boolean; minMinutes: number | null; maxMinutes: number | null } | null
}

import { getTravelTime } from './travel-time'
import { resolveCycleWindow, type LineMetrics, type FixedTripCandidate } from '@nyx/schemas'

export interface LineDepartureForSwitch {
  id:                   string
  routeId:              string
  departureMinutes:     number
  requiredVehicleType?: string | null
  stopPattern?:         'LOCAL' | 'LIMITED' | 'EXPRESS'
  route: {
    direction:             string
    originLocalityId:      string
    destinationLocalityId: string
  }
}

// One operational departure, as both LineDeparture and TransitTrip identify it.
export interface DepartureKey {
  routeId:          string
  departureMinutes: number
}

/** Counts how a target schedule differs from the line's current trips, by the same
 *  {routeId, departureMinutes} key the server's drift check uses (recomputeLineDrift).
 *  Zero on both sides means linking that schedule leaves the line without drift, so
 *  there's nothing to recreate. */
export function compareDepartures(
  departures: DepartureKey[],
  trips:      DepartureKey[],
): { missing: number; extra: number } {
  const keyOf         = (d: DepartureKey) => `${d.routeId}:${d.departureMinutes}`
  const departureKeys = new Set(departures.map(keyOf))
  const tripKeys      = new Set(trips.map(keyOf))
  return {
    missing: [...departureKeys].filter(k => !tripKeys.has(k)).length,
    extra:   [...tripKeys].filter(k => !departureKeys.has(k)).length,
  }
}

export interface ScheduleSwitchResult {
  trips:    FixedTripCandidate[]
  warnings: string[]
}

/** Resolves arrivalMinutes for every departure of the target schedule — cycle time
 *  from TransitLine.metrics.windows first, travel-time matrix as fallback. A departure with neither
 *  cycle nor matrix data gets a warning and is skipped (can't safely place a trip
 *  whose duration is unknown). */
export async function computeScheduleSwitch(
  departures:  LineDepartureForSwitch[],
  metrics:     LineMetrics | null | undefined,
  dayTypeCode: string,
): Promise<ScheduleSwitchResult> {
  const warnings:   string[]             = []
  const candidates: FixedTripCandidate[] = []

  for (const d of departures) {
    const window  = resolveCycleWindow(metrics, dayTypeCode, d.route.direction, d.departureMinutes)
    const minutes = window?.minutes ?? await getTravelTime(d.route.originLocalityId, d.route.destinationLocalityId)
    if (minutes == null) {
      warnings.push(`Sem dado de ciclo/tempo de viagem para a partida de ${d.departureMinutes}min`)
      continue
    }
    candidates.push({
      _tempId:               crypto.randomUUID(),
      routeId:               d.routeId,
      originLocalityId:      d.route.originLocalityId,
      destinationLocalityId: d.route.destinationLocalityId,
      departureMinutes:      d.departureMinutes,
      arrivalMinutes:        d.departureMinutes + Math.round(minutes),
      requiredVehicleType:   d.requiredVehicleType ?? undefined,
      stopPattern:           d.stopPattern,
    })
  }

  return { trips: candidates, warnings }
}
