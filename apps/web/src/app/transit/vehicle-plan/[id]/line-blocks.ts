// A line's trips placed by the server (POST solver/line-blocks — the vehicle solver's line stage:
// the fewest vehicles, a one-way line going back empty when that saves one, a cycle pulled in
// within Redistribuir's margins first) and staged as the Gantt's pending changes: each block's
// trips (the first one opens it with the proposed depot / empresa / vehicle type, access and
// return), its other deadruns and its intervals. Used by "Recriar viagens" (OSO) and Redistribuir.

import { apiFetch } from '@/lib/auth'
import { extractError } from '@/lib/utils'
import type { LineMetrics } from '@nyx/schemas'
import type { PendingAddEntry } from './components/AddTripModal'

// one trip to place (tempId: the pending entry's)
export interface LineTripDraft {
  tempId:                string
  routeId:               string
  direction:             string
  originLocalityId:      string
  destinationLocalityId: string
  departureMinutes:      number
  arrivalMinutes:        number
  requiredVehicleType?:  string | null
  stopPattern?:          'LOCAL' | 'LIMITED' | 'EXPRESS'
  // the line's own turnaround after it (its cycle window's interval)
  minLayover?:           number
  // Redistribuir: the most its arrival may be pulled in
  maxShrink?:            number
}

// one block as the server proposes it: trip ids = the drafts' tempId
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
  // tempId → its arrival pulled in (Redistribuir)
  arrivals:     Record<string, number>
  intervalType: { id: string; code: string; name: string; isPaid: boolean; minMinutes: number | null; maxMinutes: number | null } | null
}

export async function proposeLineBlocks(planId: string, lineId: string, drafts: LineTripDraft[]): Promise<LineBlocksProposal> {
  const res = await apiFetch(`/transit/vehicle-plan/${planId}/solver/line-blocks`, {
    method: 'POST',
    body:   JSON.stringify({
      lineId,
      trips: drafts.map(d => ({
        tempId: d.tempId, routeId: d.routeId, departureMinutes: d.departureMinutes, arrivalMinutes: d.arrivalMinutes,
        requiredVehicleType: d.requiredVehicleType ?? null, minLayover: d.minLayover ?? 0, maxShrink: d.maxShrink ?? 0,
      })),
    }),
  })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(extractError(json))
  return json as LineBlocksProposal
}

// the arrival a draft ends up with
export const arrivalOf = (p: LineBlocksProposal, d: LineTripDraft) => p.arrivals[d.tempId] ?? d.arrivalMinutes

export function stageLineBlocks(
  proposal: LineBlocksProposal,
  blocks:   ProposedLineBlock[],
  drafts:   LineTripDraft[],
  line:     { lineId: string; lineCode: string; lineName: string; lineMetrics: LineMetrics | null },
  localityName: (id: string) => string,
  onPendingAdd: (entry: PendingAddEntry) => void,
): void {
  const byId = new Map(drafts.map(d => [d.tempId, d]))
  const ref = (id: string) => ({ id, name: localityName(id) })
  const { intervalType } = proposal
  for (const block of blocks) {
    const anchor = block.tripIds[0]
    const trips  = block.tripIds.map(id => byId.get(id)!)
    const first  = trips[0], last = trips[trips.length - 1]
    // the access before the first trip and the return after the last one go with them; the rest
    // (empty returns, a trip to the depot between peaks) are the block's own deadruns
    const access = block.deadruns.find(d => d.type === 'ACCESS' && d.arrivalMinutes <= first.departureMinutes)
    const back   = block.deadruns.find(d => d.type === 'RETURN' && d.departureMinutes >= arrivalOf(proposal, last))
    for (const t of trips) {
      onPendingAdd({
        _kind:               'trip',
        _tempId:             t.tempId,
        routeId:             t.routeId,
        direction:           t.direction,
        lineId:              line.lineId,
        lineCode:            line.lineCode,
        lineName:            line.lineName,
        lineMetrics:         line.lineMetrics,
        originLocality:      ref(t.originLocalityId),
        destinationLocality: ref(t.destinationLocalityId),
        departureMinutes:    t.departureMinutes,
        arrivalMinutes:      arrivalOf(proposal, t),
        blockId:             t === first ? 'new' : `pending:${anchor}`,
        requiredVehicleType: t.requiredVehicleType ?? undefined,
        stopPattern:         t.stopPattern,
        ...(t === first ? { newBlock: { depotId: block.depotId, branchId: block.branchId, vehicleType: block.vehicleType } } : {}),
        ...(t === first && access ? { access: { localityId: access.originLocalityId, travelMinutes: access.arrivalMinutes - access.departureMinutes } } : {}),
        ...(t === last && back ? { return: { localityId: back.destinationLocalityId, travelMinutes: back.arrivalMinutes - back.departureMinutes } } : {}),
      })
    }
    for (const d of block.deadruns) {
      if (d === access || d === back) continue
      onPendingAdd({
        _kind: 'deadrun', _tempId: crypto.randomUUID(),
        originLocality: ref(d.originLocalityId), destinationLocality: ref(d.destinationLocalityId),
        departureMinutes: d.departureMinutes, arrivalMinutes: d.arrivalMinutes, blockId: `pending:${anchor}`,
      })
    }
    if (intervalType) for (const i of block.intervals) {
      onPendingAdd({
        _kind: 'break', _tempId: crypto.randomUUID(),
        intervalTypeId: intervalType.id, intervalTypeCode: intervalType.code, intervalTypeName: intervalType.name, isPaid: intervalType.isPaid,
        minMinutes: intervalType.minMinutes, maxMinutes: intervalType.maxMinutes,
        departureMinutes: i.departureMinutes, arrivalMinutes: i.arrivalMinutes, blockId: `pending:${anchor}`,
      })
    }
  }
}
