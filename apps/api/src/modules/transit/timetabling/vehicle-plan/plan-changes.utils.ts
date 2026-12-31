import type { GoalWindowChange, VehiclePlanGoal, VehiclePlanLineSummary } from '@nyx/schemas'

// What a plan changed against the one it replaces (the summary's "Detalhes" tab). Everything is
// inferred from the two plans: nothing about it is stored.

export interface ChangeTrip { lineId: string; routeId: string; departureMinutes: number }

export interface ChangePlanLine {
  lineId:       string
  isDrifted:    boolean
  summary:      unknown
  line:         { code: string; name: string }
  lineSchedule: { id: string; approvalRef: string; status: string; notes: string | null } | null
}

export interface ChangePlan { lines: ChangePlanLine[]; trips: ChangeTrip[] }

// The line's last generation in this plan, from its log (VehiclePlanService.logGeneration). The
// plan may have been edited since. goal: null when it didn't come from the goal screen
export interface LineGeneration {
  createdAt: Date
  userName:  string
  trips:     number | null
  goal:      Pick<VehiclePlanGoal, 'kind' | 'amount'> | null
  // the cuts are the adherence's suggestion: the goal only says what they reach
  fromAdherence: boolean
  changes:   GoalWindowChange[]
}

// what logGeneration stored — the goal's fields only when it came from the goal screen
export interface GenerationLog {
  goal?:          VehiclePlanGoal
  fromAdherence?: boolean
  changes?:       GoalWindowChange[]
  summary?:       { totalTrips?: number }
}

export function readGenerationLog(output: GenerationLog | null): Pick<LineGeneration, 'trips' | 'goal' | 'fromAdherence' | 'changes'> {
  const goal = output?.goal
  return {
    trips:         output?.summary?.totalTrips ?? null,
    goal:          goal ? { kind: goal.kind, amount: goal.amount } : null,
    // logs from before the flag: only the adherence sends band limits (splits)
    fromAdherence: output?.fromAdherence ?? (goal?.splits ?? []).length > 0,
    changes:       output?.changes ?? [],
  }
}

export interface PlanLineChangeSide { trips: number; fleet: number | null; km: number | null; approvalRef: string | null }

export interface PlanLineChange {
  lineId:     string
  code:       string
  name:       string
  // null: the line isn't in that plan
  before:     PlanLineChangeSide | null
  after:      PlanLineChangeSide | null
  // the plan's trips differ from the OSO it pins (or it pins none): the new OSO is still to be made
  osoPending: boolean
  // the new OSO's description — null while it's still the previous plan's
  notes:      string | null
  generation: LineGeneration | null
}

const byLine = (trips: ChangeTrip[]) => {
  const map = new Map<string, string[]>()
  for (const t of trips) {
    const key = `${t.routeId}:${t.departureMinutes}`
    const own = map.get(t.lineId)
    if (own) own.push(key)
    else map.set(t.lineId, [key])
  }
  for (const keys of map.values()) keys.sort()
  return map
}

// A line changed when it entered or left the plan, pins another OSO or runs other departures.
export function planLineChanges(current: ChangePlan, previous: ChangePlan, generations: Map<string, LineGeneration>): PlanLineChange[] {
  const [tripsNow, tripsBefore] = [byLine(current.trips), byLine(previous.trips)]
  const now    = new Map(current.lines.map(l => [l.lineId, l]))
  const before = new Map(previous.lines.map(l => [l.lineId, l]))

  const side = (l: ChangePlanLine | undefined, trips: string[]): PlanLineChangeSide | null => {
    if (!l) return null
    const summary = l.summary as VehiclePlanLineSummary | null
    return { trips: trips.length, fleet: summary?.fleetSize ?? null, km: summary?.dailyKm ?? null, approvalRef: l.lineSchedule?.approvalRef ?? null }
  }

  return [...new Set([...now.keys(), ...before.keys()])].flatMap(lineId => {
    const n = now.get(lineId), b = before.get(lineId)
    const nowTrips = tripsNow.get(lineId) ?? [], beforeTrips = tripsBefore.get(lineId) ?? []
    const newOso   = n?.lineSchedule?.id !== b?.lineSchedule?.id
    if (n && b && !newOso && nowTrips.join() === beforeTrips.join()) return []
    return [{
      lineId,
      code:       (n ?? b)!.line.code,
      name:       (n ?? b)!.line.name,
      before:     side(b, beforeTrips),
      after:      side(n, nowTrips),
      osoPending: !!n && (!n.lineSchedule || n.isDrifted),
      notes:      newOso ? n?.lineSchedule?.notes ?? null : null,
      generation: n ? generations.get(lineId) ?? null : null,
    }]
  }).sort((x, y) => x.code.localeCompare(y.code, 'pt-BR', { numeric: true }))
}
