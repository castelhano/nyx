import { VEHICLE_TYPES, validateBlock, type PlanningSettings, type VehicleTypeValue } from '@nyx/schemas'
import { buildAggregateFromPersisted, type BlockAggregate } from '../vehicle-plan/scoring/block-aggregate'
import { PlanScoreState, type OperatorShares } from '../vehicle-plan/scoring/plan-scoring.calc'
import type { DeadrunKind, ProposalBlock, VehicleSolverParams, VehicleSolverSummary } from './vehicle-solver.types'
import { coverChains } from './vehicle-solver.cover'

// Vehicle solver — the model and the construction (pure, no Prisma). See
// docs/architecture/transit/solver.md.
//
// A block is decided by its trips, operator (branchId), depot and vehicle type. It is only
// ever held in its *materialized* form: the deadruns (ACCESS / RETURN / DISPLACEMENT) and
// intervals it would be persisted with — so its aggregate comes from the same builder
// recalculate() uses on persisted rows, and the proposal's score is the score the plan gets
// once applied.
//
// Hard rules (a block that breaks one is never built):
//  - each trip can follow the previous one: same place with at least the minimum layover
//    (minLayoverMinutes, or the line's own turnaround where its cycle registers a shorter one),
//    or a DISPLACEMENT through the matrix in time;
//  - the depot reaches the first trip and is reached from the last one (matrix);
//  - one vehicle type accepted by every trip (requiredVehicleType, else the line's allowed);
//  - the depot serves the block's operator (TransitLocality.depot.operators);
//  - with restrictToBranchLines ("Consistir linha da empresa"), the operator runs every line of
//    the block's trips (LineOperator — a line with none: any operator);
//  - depot capacity, total and per vehicle type (counting the locked blocks);
//  - a stop longer than maxNoStandWaitMinutes (planning setting; never below the link's own
//    layover) only stays where the vehicle may stand (RouteLocality.allowsVehicleStand of the
//    arriving trip's destination or the next trip's origin); anywhere else it goes back to the
//    depot and out again, and with no time for that round trip the two trips can't follow each
//    other. Where it may stand it waits with its crew: from the interval's min on, the stop is an
//    interval where the crew may leave it (leaveAtDest / leaveAtOrigin), else it goes back to the
//    depot too — with no time for the round trip it just waits, without an interval;
//  - a vehicle arriving where its route doesn't allow a line change (RouteLocality
//    .allowsLineChange off — passengers stay aboard for the way back) only goes on as another
//    line from that same place through the depot, unless the seed already has that link (a
//    planner made it by hand); going on from elsewhere, after a DISPLACEMENT, is fine.
//
// A trip group (bundleId) is one SolverTrip: it moves as a unit, from its first trip's
// departure to its last one's arrival, and its inside — the trips and the deadruns / intervals
// between them — is never touched, only expanded when the block is materialized. A group that
// holds its own ACCESS (RETURN) starts (ends) its block, at that deadrun's depot.

// minutes between a trip and the deadrun next to it — same as the import's normalization
export const DEADRUN_GAP = 1

// a trip of a group, as the aggregate and the issues check read it
export interface BundleTrip {
  id:        string
  lineId:    string
  lineCode:  string
  origin:    string
  dest:      string
  dep:       number
  arr:       number
  direction: string
  line:      { metrics: unknown; vehicleTypes: unknown }
  // TransitRoute.homeDepotId — the depot the block running it should rather use
  homeDepot: string | null
}

export interface SolverTrip {
  id:        string
  lineId:    string
  lineCode:  string
  origin:    string
  dest:      string
  dep:       number
  arr:       number
  direction: string
  // the line as the aggregate builder reads it (extensionKm, preferred type)
  line:      { metrics: unknown; vehicleTypes: unknown }
  // TransitRoute.homeDepotId — the depot the block running it should rather use
  homeDepot: string | null
  // hard rule: requiredVehicleType, else the line's allowed types; null = any type
  allowed:   VehicleTypeValue[] | null
  preferred: VehicleTypeValue | null
  // the vehicle may stand (interval) at this trip's origin / destination — the route's
  // RouteLocality.allowsVehicleStand there
  standAtOrigin: boolean
  standAtDest:   boolean
  // the crew may leave the vehicle there (allowsMealBreak on a stand point, or a depot) — where an
  // interval may go
  leaveAtOrigin: boolean
  leaveAtDest:   boolean
  // the vehicle may go on as another line after this trip (a group: after its last trip) — the
  // route's RouteLocality.allowsLineChange at its destination
  lineChangeAtDest: boolean
  // a trip group: its trips in order and its rows, kept as they are; fromDepot / toDepot: the
  // depot of the group's own ACCESS / RETURN
  bundle?:   { trips: BundleTrip[]; rows: Rows; fromDepot?: string; toDepot?: string }
}

// the trips a unit stands for
export const expand = (t: SolverTrip): BundleTrip[] => t.bundle?.trips ?? [t]

export interface SolverDepot {
  id:        string
  // branchIds allowed; empty = any operator
  operators: string[]
  capacity:  { vehicleType: VehicleTypeValue | null; max: number }[]
}

// a locked block — fixed, but it counts in the score and in the depots' capacity
export interface LockedBlock {
  depotId:     string
  branchId:    string | null
  vehicleType: VehicleTypeValue
  hasIssues:   boolean
  aggregate:   BlockAggregate
}

// the plan's current (non-locked) blocks — the search's starting point with start: current
export interface SeedBlock {
  depotId:     string
  branchId:    string | null
  vehicleType: VehicleTypeValue
  tripIds:     string[]
}

export interface VehicleSolverInput {
  // what the search optimizes — the plan's settings reweighted by the chosen direction
  settings:  PlanningSettings
  // what the proposals are reported with — the plan's own settings, the score it gets once applied
  reportSettings: PlanningSettings
  // the trips to place (all of the plan's but the locked blocks')
  trips:     SolverTrip[]
  locked:    LockedBlock[]
  // empty with start: scratch
  seed:      SeedBlock[]
  start:     'current' | 'scratch'
  // the construction's last stage (scratch only); 'optimize': the whole construction, then the search
  stopAfter: VehicleSolverParams['stopAfter']
  // lineId → its family: the parent line's id (parentLineId), else its own
  lineFamily: Record<string, string>
  // two localities this close by the matrix (km) are one place: no displacement between them
  // (general sameLocalityMaxKm; 0: only the same locality)
  sameLocalityMaxKm: number
  // every trip of the plan, locked ones included (the fleet floor)
  planTrips: { departureMinutes: number; arrivalMinutes: number }[]
  matrix:    Record<string, { minutes: number; km: number }>
  depots:    SolverDepot[]
  // the Scope's operators (branchIds); none = blocks without operator
  operators: string[]
  shares:    OperatorShares
  // default interval type's range — null: no intervals are placed
  interval:  { min: number; max: number } | null
  // a stop this long or longer is an interval (where the vehicle may stand — see waitLimit for
  // where it may wait at all)
  standThreshold:  number
  // the issues check (validateBlock) — the default interval type's max
  maxStandMinutes: number | null
  // lineId → branchIds operating it, when settings.restrictToBranchLines — null: the rule is off
  lineOperators:   Map<string, string[]> | null
  // Redistribuir (line stage, vehicle-solver.cover lineChains): per trip, the most its arrival may
  // be pulled in so the next trip can follow (its cycle "apertado") — none: never
  shrink?:         Record<string, number>
  // per trip: the line's own turnaround after it (its cycle window's interval) — a stop at the
  // same place is at least this, besides minLayoverMinutes
  layoverAfter?:   Record<string, number>
  // per trip (a group: its last trip): the turnaround the line's cycle registers after it (its
  // cycle window's interval, that direction's) — the stop may be this short where it's below
  // minLayoverMinutes (e.g. 1 min downtown, where the timetable turns the vehicle right around);
  // none: minLayoverMinutes
  turnaround?:     Record<string, number>
}

export interface Rows {
  deadruns:  ProposalBlock['deadruns']
  intervals: ProposalBlock['intervals']
}

export interface WorkBlock {
  trips:       SolverTrip[]
  depotId:     string
  branchId:    string | null
  vehicleType: VehicleTypeValue
  rows:        Rows
  agg:         BlockAggregate
  // the tiebreak between proposals of the same fleet and score (see compareTie): minutes out of
  // the depot standing still, past the minimum layover of each stop — and Σ of those stops
  // squared, the higher the more the waiting is gathered in few long stops
  idle:          number
  concentration: number
}

type Edge = { minutes: number; km: number }

// ── capacity ─────────────────────────────────────────────────────────────────

export class Capacity {
  private readonly total  = new Map<string, number>()
  private readonly byType = new Map<string, number>()

  constructor(private readonly depots: Map<string, SolverDepot>) {}

  fits(depotId: string, type: VehicleTypeValue): boolean {
    const depot = this.depots.get(depotId)
    if (!depot) return false
    for (const rule of depot.capacity) {
      const used = rule.vehicleType == null ? this.total.get(depotId) ?? 0
        : rule.vehicleType === type ? this.byType.get(`${depotId}:${type}`) ?? 0 : -1
      if (used >= 0 && used + 1 > rule.max) return false
    }
    return true
  }

  add(depotId: string, type: VehicleTypeValue, sign: 1 | -1 = 1): void {
    this.total.set(depotId, (this.total.get(depotId) ?? 0) + sign)
    const key = `${depotId}:${type}`
    this.byType.set(key, (this.byType.get(key) ?? 0) + sign)
  }

  remove(depotId: string, type: VehicleTypeValue): void { this.add(depotId, type, -1) }
}

// ── model ────────────────────────────────────────────────────────────────────

export class VehicleModel {
  readonly tripById:  Map<string, SolverTrip>
  // every trip id → the unit it belongs to (itself, or its group)
  readonly unitOf:    Map<string, SolverTrip>
  readonly depotById: Map<string, SolverDepot>
  readonly matrixKm:  Record<string, number> = {}
  readonly minLayover: number
  readonly maxSpan:    number
  // operators a block may have — [null] when the Scope has none
  readonly branches:   (string | null)[]
  private readonly depotsByBranch = new Map<string | null, SolverDepot[]>()
  // `${prev.id}>${cur.id}` of the seed's back-to-back trips at the same place: such a link stays
  // allowed below the minimum layover — the plan has it on purpose (e.g. a trip that runs on as
  // another line), and splitting it would cost a vehicle
  private readonly keptLinks = new Set<string>()
  // `${prev.id}>${cur.id}` of every consecutive pair in a seed block — made by hand, so it stays
  // allowed: a line change where the route doesn't allow one, and a displacement faster than the
  // matrix (DEADRUN_TOO_SHORT is only info), squeezed into the time the plan gives it
  private readonly seedLinks = new Set<string>()

  constructor(readonly input: VehicleSolverInput) {
    this.tripById  = new Map(input.trips.map(t => [t.id, t]))
    this.unitOf    = new Map(input.trips.flatMap(t => expand(t).map(x => [x.id, t] as const)))
    this.depotById = new Map(input.depots.map(d => [d.id, d]))
    for (const [key, e] of Object.entries(input.matrix)) this.matrixKm[key] = e.km
    this.minLayover = input.settings.minLayoverMinutes
    this.maxSpan    = input.settings.maxBlockDurationMinutes ?? Infinity
    this.branches   = input.operators.length ? input.operators : [null]
    for (const b of this.branches) {
      this.depotsByBranch.set(b, input.depots.filter(d => !b || !d.operators.length || d.operators.includes(b)))
    }
    for (const s of input.seed) {
      const units = [...new Set(s.tripIds.flatMap(id => this.unitOf.get(id) ?? []))].sort((a, b) => a.dep - b.dep)
      for (let i = 1; i < units.length; i++) {
        const link = `${units[i - 1].id}>${units[i].id}`
        this.seedLinks.add(link)
        if (units[i - 1].dest === units[i].origin) this.keptLinks.add(link)
      }
    }
  }

  // the same place: the same locality, or one within sameLocalityMaxKm by the matrix (two
  // platforms of a terminal) — the vehicle goes on without a displacement
  samePlace(from: string, to: string): boolean {
    if (from === to) return true
    const km = this.input.sameLocalityMaxKm
    return km > 0 && (this.input.matrix[`${from}:${to}`]?.km ?? Infinity) <= km
  }

  edge(from: string, to: string): Edge | null {
    if (from === to) return { minutes: 0, km: 0 }
    return this.input.matrix[`${from}:${to}`] ?? null
  }

  depotsFor(branchId: string | null): SolverDepot[] {
    return this.depotsByBranch.get(branchId) ?? []
  }

  // the operators that run every line of these trips — null: any (rule off, or no line restricted)
  lineBranches(trips: SolverTrip[]): Set<string> | null {
    const map = this.input.lineOperators
    if (!map) return null
    let allowed: Set<string> | null = null
    for (const t of trips.flatMap(expand)) {
      const ops = map.get(t.lineId)
      if (!ops?.length) continue
      allowed = new Set(allowed ? ops.filter(b => allowed!.has(b)) : ops)
    }
    return allowed
  }

  branchAllows(trips: SolverTrip[], branchId: string | null): boolean {
    const allowed = this.lineBranches(trips)
    return !allowed || (!!branchId && allowed.has(branchId))
  }

  depotAllows(depotId: string, branchId: string | null): boolean {
    const d = this.depotById.get(depotId)
    return !!d && (!branchId || !d.operators.length || d.operators.includes(branchId))
  }

  // `cur` can be the next trip of a vehicle that just ran `prev` — through one of `depots` when
  // the stop between them can't stay where it is (the block's depot is checked when materialized)
  canFollow(prev: SolverTrip, cur: SolverTrip, depots: SolverDepot[] = this.input.depots): boolean {
    if (prev.bundle?.toDepot || cur.bundle?.fromDepot) return false // the group ends / starts its block
    if (this.viaDepotOnly(prev, cur)) return depots.some(d => this.depotRoundTrip(prev, cur, d.id) != null)
    const stand = this.standMinutes(prev, cur)
    if (stand == null) return false
    if (this.waitOf(prev, cur, stand) <= this.waitLimit(prev) || prev.standAtDest || cur.standAtOrigin) return true
    return depots.some(d => this.depotRoundTrip(prev, cur, d.id) != null)
  }

  // the wait a stop of `stand` minutes is, as the plan's check measures it (validateBlock: from one
  // movement's end to the next one's start): through a displacement the minute between it and the
  // trip waiting on it counts too
  private waitOf(prev: SolverTrip, cur: SolverTrip, stand: number): number {
    return this.samePlace(prev.dest, cur.origin) ? stand : stand + DEADRUN_GAP
  }

  // the longest wait after `prev` where the vehicle may not stand: the planning setting, never
  // below the layover the link needs anyway (minLayoverMinutes, the line's own turnaround)
  private waitLimit(prev: SolverTrip): number {
    return Math.max(this.input.settings.maxNoStandWaitMinutes, this.layoverOf(prev))
  }

  // the depots a block running these trips may use: those of the operators that run all its lines
  depotsForTrips(trips: SolverTrip[]): SolverDepot[] {
    const branches = this.lineBranches(trips)
    if (!branches) return this.input.depots
    const ids = new Set([...branches].flatMap(b => this.depotsFor(b).map(d => d.id)))
    return this.input.depots.filter(d => ids.has(d.id))
  }

  // `cur` runs another line than the one `prev` arrived on, from the same place, where that route
  // keeps its passengers aboard: the vehicle has to go back to the depot in between. When `cur`
  // starts elsewhere the vehicle leaves empty anyway (a DISPLACEMENT) — no one stays aboard, as
  // with a RETURN — so the line change goes through (e.g. a retorno reservado trip ending downtown)
  private viaDepotOnly(prev: SolverTrip, cur: SolverTrip): boolean {
    if (prev.lineChangeAtDest || this.seedLinks.has(`${prev.id}>${cur.id}`)) return false
    if (!this.samePlace(prev.dest, cur.origin)) return false
    return expand(prev)[expand(prev).length - 1].lineId !== expand(cur)[0].lineId
  }

  // the least stop after `prev`: minLayoverMinutes, or the line's own turnaround there when its
  // cycle registers a shorter one — and, Redistribuir, at least the turnaround it keeps
  private layoverOf(prev: SolverTrip): number {
    const base = Math.min(this.minLayover, this.input.turnaround?.[prev.id] ?? this.minLayover)
    return Math.max(base, this.input.layoverAfter?.[prev.id] ?? 0)
  }

  // the stop between two trips: same place, at least the layover; elsewhere, what's
  // left after the displacement — null when they can't follow each other
  private standMinutes(prev: SolverTrip, cur: SolverTrip): number | null {
    const layover = this.layoverOf(prev)
    if (prev.dest === cur.origin) {
      const stop = cur.dep - prev.arr
      return stop >= layover || (stop >= 0 && this.keptLinks.has(`${prev.id}>${cur.id}`)) ? stop : null
    }
    // another locality of the same place: the layover has to cover the way between them too
    if (this.samePlace(prev.dest, cur.origin)) {
      const stop = cur.dep - prev.arr
      return stop >= Math.max(layover, this.edge(prev.dest, cur.origin)!.minutes) ? stop : null
    }
    const e = this.edge(prev.dest, cur.origin)
    if (!e) return null
    // the displacement leaves a minute after the arrival and gets there a minute before the
    // departure — a gap at each end
    const stop = cur.dep - prev.arr - 2 * DEADRUN_GAP - e.minutes
    if (stop >= 0) return stop
    // the seed's displacement, faster than the matrix: no stop left (it needs a minute at each end)
    return cur.dep - prev.arr >= 2 * DEADRUN_GAP && this.seedLinks.has(`${prev.id}>${cur.id}`) ? 0 : null
  }

  // RETURN after `prev` and ACCESS before `cur` through this depot — null when they don't fit
  private depotRoundTrip(prev: SolverTrip, cur: SolverTrip, depotId: string): { retArr: number; accDep: number } | null {
    const toDepot = this.edge(prev.dest, depotId), fromDepot = this.edge(depotId, cur.origin)
    if (!toDepot || !fromDepot) return null
    const retArr = prev.arr + DEADRUN_GAP + toDepot.minutes
    const accDep = cur.dep - DEADRUN_GAP - fromDepot.minutes
    return retArr <= accDep ? { retArr, accDep } : null
  }

  chainOk(trips: SolverTrip[]): boolean {
    for (let i = 1; i < trips.length; i++) if (!this.canFollow(trips[i - 1], trips[i])) return false
    return true
  }

  // vehicle types accepted by every trip, best first: the one most trips prefer, then
  // STANDARD, then the enum order; empty = no common type
  typeCandidates(trips: SolverTrip[]): VehicleTypeValue[] {
    let allowed: Set<VehicleTypeValue> | null = null
    const prefs = new Map<VehicleTypeValue, number>()
    for (const t of trips) {
      if (t.allowed) allowed = new Set(allowed ? t.allowed.filter(a => allowed!.has(a)) : t.allowed)
      if (t.preferred) prefs.set(t.preferred, (prefs.get(t.preferred) ?? 0) + 1)
      if (allowed && !allowed.size) return []
    }
    return VEHICLE_TYPES
      .filter(v => !allowed || allowed.has(v))
      .sort((a, b) => (prefs.get(b) ?? 0) - (prefs.get(a) ?? 0) || (b === 'STANDARD' ? 1 : 0) - (a === 'STANDARD' ? 1 : 0))
  }

  // the deadruns and intervals around the trips, from this depot — null when the depot can't
  // reach the first trip, be reached from the last or take a stop that can't stay where it is
  // (the chain itself must already hold)
  materialize(trips: SolverTrip[], depotId: string): (Rows & { idle: number; concentration: number }) | null {
    const first = trips[0], last = trips[trips.length - 1]
    // a group's own ACCESS / RETURN stands for the block's, from its depot only
    const ownAccess = first.bundle?.fromDepot, ownReturn = last.bundle?.toDepot
    if ((ownAccess && ownAccess !== depotId) || (ownReturn && ownReturn !== depotId)) return null
    const access = this.edge(depotId, first.origin)
    const back   = this.edge(last.dest, depotId)
    if ((!access && !ownAccess) || (!back && !ownReturn)) return null

    const deadruns: Rows['deadruns'] = []
    const intervals: Rows['intervals'] = []
    let idle = 0, concentration = 0
    const deadrun = (type: DeadrunKind, from: string, to: string, dep: number, arr: number) =>
      deadruns.push({ type, originLocalityId: from, destinationLocalityId: to, departureMinutes: dep, arrivalMinutes: arr })

    // a trip from / to the depot itself is the block's way out / in — no ACCESS / RETURN of its own
    if (!ownAccess && first.origin !== depotId) deadrun('ACCESS', depotId, first.origin, first.dep - DEADRUN_GAP - access!.minutes, first.dep - DEADRUN_GAP)
    for (const t of trips) {
      if (!t.bundle) continue
      deadruns.push(...t.bundle.rows.deadruns)
      intervals.push(...t.bundle.rows.intervals)
    }
    for (let i = 1; i < trips.length; i++) {
      const prev = trips[i - 1], cur = trips[i]
      const viaDepot = this.viaDepotOnly(prev, cur)
      // null only when the link holds through the depot alone (viaDepotOnly)
      const stand = this.standMinutes(prev, cur)
      // longer than a vehicle may wait where it can't stand: it stands where it may, else recolhe
      const long  = stand != null && this.waitOf(prev, cur, stand) > this.waitLimit(prev)
      // a trip ending / starting at the depot: the vehicle waits parked there — it leaves through
      // an ACCESS (not a displacement) and comes back through a RETURN, no interval
      const fromDepot = prev.dest === depotId, toDepot = cur.origin === depotId
      if (fromDepot || toDepot) {
        if (fromDepot && !toDepot) deadrun('ACCESS', depotId, cur.origin, cur.dep - DEADRUN_GAP - this.edge(depotId, cur.origin)!.minutes, cur.dep - DEADRUN_GAP)
        if (toDepot && !fromDepot) deadrun('RETURN', prev.dest, depotId, prev.arr + DEADRUN_GAP, prev.arr + DEADRUN_GAP + this.edge(prev.dest, depotId)!.minutes)
        continue
      }
      // as long as an interval: it may only stay where its crew may leave it — or, with no time to
      // go to the depot and back, waits with it
      const leaveFrom = this.input.interval?.min || Infinity
      const asLong    = long && this.waitOf(prev, cur, stand) >= leaveFrom
      const mayLeave  = prev.leaveAtDest || cur.leaveAtOrigin
      const mustReturn = viaDepot || (long && !prev.standAtDest && !cur.standAtOrigin)
      const rt = mustReturn || (asLong && !mayLeave) ? this.depotRoundTrip(prev, cur, depotId) : null
      if (mustReturn && !rt) return null
      if (rt) {
        deadrun('RETURN', prev.dest, depotId, prev.arr + DEADRUN_GAP, rt.retArr)
        deadrun('ACCESS', depotId, cur.origin, rt.accDep, cur.dep - DEADRUN_GAP)
        continue
      }
      // waits where it may: at the next trip's origin (displacing first) or, when only the arrival
      // allows it, at the arrival — displacing at the end, right before the next trip, however
      // short the wait (none at a point where the vehicle may not stand)
      let standFrom = prev.arr, standTo = cur.dep
      if (!this.samePlace(prev.dest, cur.origin)) {
        const e = this.edge(prev.dest, cur.origin)!
        const room = cur.dep - prev.arr - 2 * DEADRUN_GAP - e.minutes >= 0
        if ((!cur.standAtOrigin && (long || (prev.standAtDest && room))) || (asLong && prev.leaveAtDest && !cur.leaveAtOrigin)) {
          standTo = cur.dep - DEADRUN_GAP - e.minutes
          deadrun('DISPLACEMENT', prev.dest, cur.origin, standTo, cur.dep - DEADRUN_GAP)
        } else {
          // a seed displacement faster than the matrix takes just the time there is (standMinutes)
          standFrom = Math.min(prev.arr + DEADRUN_GAP + e.minutes, cur.dep - DEADRUN_GAP)
          deadrun('DISPLACEMENT', prev.dest, cur.origin, prev.arr + DEADRUN_GAP, standFrom)
        }
      }
      const interval = this.input.interval
      if (interval && (mayLeave || leaveFrom === Infinity) && standTo - standFrom >= interval.min) intervals.push({ departureMinutes: standFrom, arrivalMinutes: standTo })
      const wait = Math.max(0, standTo - standFrom - this.layoverOf(prev))
      idle += wait
      concentration += wait * wait
    }
    if (!ownReturn && last.dest !== depotId) deadrun('RETURN', last.dest, depotId, last.arr + DEADRUN_GAP, last.arr + DEADRUN_GAP + back!.minutes)
    return { deadruns, intervals, idle, concentration }
  }

  // the block with everything derived — null when the depot can't serve its trips
  build(trips: SolverTrip[], branchId: string | null, depotId: string, vehicleType: VehicleTypeValue): WorkBlock | null {
    const materialized = this.materialize(trips, depotId)
    if (!materialized) return null
    const { idle, concentration, ...rows } = materialized
    const agg = buildAggregateFromPersisted({
      vehicleType, branchId, depotId,
      blockTrips: trips.flatMap(expand).map(t => ({
        trip: {
          departureMinutes: t.dep, arrivalMinutes: t.arr,
          route: { lineId: t.lineId, originLocalityId: t.origin, destinationLocalityId: t.dest, direction: t.direction, homeDepotId: t.homeDepot, line: t.line },
        },
      })),
      blockDeadruns:  rows.deadruns,
      blockIntervals: rows.intervals,
    }, this.matrixKm)
    return { trips, depotId, branchId, vehicleType, rows, agg, idle, concentration }
  }

  // The best depot × vehicle type for these trips and operator that fits the capacity: the
  // type the trips prefer most, then the depot with the least deadrun km. `depotId` limits the
  // search to that depot (a move keeps the block where it is). Doesn't touch `cap`.
  place(trips: SolverTrip[], branchId: string | null, cap: Capacity, depotId?: string): WorkBlock | null {
    if (!this.branchAllows(trips, branchId)) return null
    const types  = this.typeCandidates(trips)
    const depots = depotId ? [this.depotById.get(depotId)!].filter(d => d && this.depotAllows(d.id, branchId)) : this.depotsFor(branchId)
    for (const type of types) {
      let best: WorkBlock | null = null
      for (const d of depots) {
        if (!cap.fits(d.id, type)) continue
        const b = this.build(trips, branchId, d.id, type)
        // the routes' home depot first (preferredDepot), then the least deadrun km
        if (b && (!best || b.agg.homeDepotMissCount < best.agg.homeDepotMissCount
          || (b.agg.homeDepotMissCount === best.agg.homeDepotMissCount && b.agg.deadrunKm < best.agg.deadrunKm))) best = b
      }
      if (best) return best
    }
    return null
  }

  newScore(): PlanScoreState {
    const state = new PlanScoreState(this.input.settings, this.input.planTrips, this.input.shares)
    for (const l of this.input.locked) state.add(l.aggregate)
    return state
  }

  newCapacity(): Capacity {
    const cap = new Capacity(this.depotById)
    for (const l of this.input.locked) cap.add(l.depotId, l.vehicleType)
    return cap
  }
}

// ── construction ─────────────────────────────────────────────────────────────

export class SolverError extends Error {}

const clock = (m: number) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`

// operator, depot and type per chain: the operator furthest below its share target (when the
// Scope has shares), else the cheapest placement. `placed`: blocks already there (they hold
// capacity and count in the shares)
function placeChains(model: VehicleModel, chains: SolverTrip[][], placed: WorkBlock[] = []): WorkBlock[] {
  const cap = model.newCapacity()
  for (const b of placed) cap.add(b.depotId, b.vehicleType)
  const shares = model.input.shares
  const sharedOps = model.branches.filter(b => b && (shares[b] ?? 0) > 0) as string[]
  const shareTotal = sharedOps.reduce((s, b) => s + shares[b], 0)
  const total = chains.length + model.input.locked.length + placed.length
  const assigned = new Map<string | null, number>()
  for (const l of [...model.input.locked, ...placed]) assigned.set(l.branchId, (assigned.get(l.branchId) ?? 0) + 1)
  const deficit = (b: string | null) => sharedOps.length > 1 && b && shares[b]
    ? (shares[b] / shareTotal) * total - (assigned.get(b) ?? 0)
    : -Infinity

  const blocks: WorkBlock[] = []
  // the most restricted chains first (fewest vehicle types), then the longest — they have the
  // fewest options to spare
  const options = new Map(chains.map(c => [c, model.typeCandidates(c).length]))
  const queue = [...chains].sort((a, b) => options.get(a)! - options.get(b)! || b.length - a.length)
  while (queue.length) {
    const trips = queue.shift()!
    let best: WorkBlock | null = null
    for (const branch of model.branches) {
      const b = model.place(trips, branch, cap)
      if (!b) continue
      if (!best) { best = b; continue }
      const d = deficit(branch) - deficit(best.branchId)
      if (d > 0.5 || (Math.abs(d) <= 0.5 && b.agg.deadrunKm < best.agg.deadrunKm)) best = b
    }
    // the chain only held through a depot this operator can't use (a stop that must go back
    // to the depot), or the capacity ran out: try its halves
    if (!best && trips.length > 1) {
      const half = trips.length >> 1
      queue.unshift(trips.slice(0, half), trips.slice(half))
      continue
    }
    if (!best) {
      const t = trips[0]
      throw new SolverError(`Nenhuma garagem atende o carro que começa às ${clock(t.dep)} — verifique a matriz de tempos, as garagens das empresas e a capacidade`)
    }
    cap.add(best.depotId, best.vehicleType)
    assigned.set(best.branchId, (assigned.get(best.branchId) ?? 0) + 1)
    blocks.push(best)
  }
  return blocks
}

// The plan's current blocks as the starting point: each one split where a link breaks a rule
// (too short a layover — except the ones it already has back to back at the same place, see
// keptLinks —, a displacement the matrix has no pair for, a stop where the vehicle may not stand
// and no time for the depot, no common vehicle type; a displacement faster than the matrix stays,
// see seedLinks), kept in its depot when that
// still holds, else placed again (each split costs a vehicle: joining the piece to another block
// was tried and scored worse). Trips no block has (added since) are chained and placed like the
// construction does. A string when a block can't be placed anywhere.
function seedBlocks(model: VehicleModel): { blocks: WorkBlock[]; brokenLinks: string[] } | string {
  const cap = model.newCapacity()
  const covered = new Set<string>()
  const blocks: WorkBlock[] = []
  const brokenLinks: string[] = []
  for (const s of model.input.seed) {
    // a group split across blocks goes whole to the first one
    const ordered = [...new Set(s.tripIds.flatMap(id => model.unitOf.get(id) ?? []))].filter(t => !covered.has(t.id)).sort((a, b) => a.dep - b.dep)
    if (!ordered.length) continue
    for (const t of ordered) covered.add(t.id)
    const runs: SolverTrip[][] = [[ordered[0]]]
    for (let i = 1; i < ordered.length; i++) {
      const run = runs[runs.length - 1]
      const prev = run[run.length - 1], cur = ordered[i]
      if (model.canFollow(prev, cur) && model.typeCandidates([...run, cur]).length) run.push(cur)
      else {
        runs.push([cur])
        brokenLinks.push(`${expand(prev)[expand(prev).length - 1].lineCode} ${clock(prev.arr)} → ${cur.lineCode} ${clock(cur.dep)}`)
      }
    }
    for (const run of runs) {
      const keep = model.typeCandidates(run).includes(s.vehicleType) && model.depotAllows(s.depotId, s.branchId) && model.branchAllows(run, s.branchId) && cap.fits(s.depotId, s.vehicleType)
      const b = (keep ? model.build(run, s.branchId, s.depotId, s.vehicleType) : null)
        ?? model.place(run, s.branchId, cap)
        ?? model.branches.map(br => model.place(run, br, cap)).find(Boolean)
      if (!b) return `o carro atual que começa às ${clock(run[0].dep)} não cabe em nenhuma garagem (capacidade, garagens das empresas ou matriz de tempos)`
      cap.add(b.depotId, b.vehicleType)
      blocks.push(b)
    }
  }
  const loose = model.input.trips.filter(t => !covered.has(t.id))
  if (loose.length) blocks.push(...placeChains(model, coverChains(model, 'complete', loose), blocks))
  return { blocks, brokenLinks }
}

export function rawScoreOf(model: VehicleModel, blocks: WorkBlock[]): number {
  const state = model.newScore()
  for (const b of blocks) state.add(b.agg)
  return state.rawScore()
}

// what ranks the proposals of a generation's searches: the fewest vehicles, then the raw score
// (in [-1, 1], so a vehicle always outweighs it) — see VehicleImprover
export function rankOf(model: VehicleModel, blocks: WorkBlock[]): number {
  return rawScoreOf(model, blocks) - 10 * blocks.length
}

// two ranks (or raw scores) this close are a tie — below any real difference, above float drift
export const RANK_TIE = 1e-12

export interface Tiebreak { idle?: number; concentration?: number }

// the tiebreak of these blocks (WorkBlock.idle / concentration)
export const tiebreakOf = (blocks: WorkBlock[]): Required<Tiebreak> => ({
  idle:          blocks.reduce((s, b) => s + b.idle, 0),
  concentration: blocks.reduce((s, b) => s + b.concentration, 0),
})

// Between solutions of the same fleet and score: < 0 when a is better — less time standing still
// out of the depot, then the same waiting gathered in fewer, longer stops (one vehicle running
// straight through and another with one long gap beats two with medium gaps). Only a tiebreak:
// it never pays for a vehicle, a km or any criterion. A proposal saved before it existed has
// neither: any other wins.
export function compareTie(a: Tiebreak, b: Tiebreak): number {
  const idle = (a.idle ?? Infinity) - (b.idle ?? Infinity)
  if (idle !== 0 && !Number.isNaN(idle)) return idle
  return (b.concentration ?? -Infinity) - (a.concentration ?? -Infinity) || 0
}

// Proposal a beats b: a better rank (fleet, then score), else the tiebreak
export function betterProposal(a: { rank: number } & Tiebreak, b: { rank: number } & Tiebreak): boolean {
  if (Math.abs(a.rank - b.rank) > RANK_TIE) return a.rank > b.rank
  return compareTie(a, b) < 0
}

// The first proposal and where it came from: the plan's blocks (start: current), else the
// construction by line (coverChains, up to stopAfter) — also when the plan has no blocks to
// rebuild or one of them can't be placed
export function constructBlocks(model: VehicleModel): { blocks: WorkBlock[]; from: 'current' | 'construction'; brokenLinks: string[]; fallback: string | null } {
  const { start, seed, trips } = model.input
  if (!trips.length) return { blocks: [], from: 'construction', brokenLinks: [], fallback: null }
  let fallback: string | null = null
  if (start === 'current') {
    const seeded = seed.length ? seedBlocks(model) : 'o planejamento não tem carros a refazer'
    if (typeof seeded !== 'string') return { ...seeded, from: 'current', fallback: null }
    fallback = seeded
  }
  const stage = model.input.stopAfter === 'optimize' ? 'complete' : model.input.stopAfter
  return { blocks: placeChains(model, coverChains(model, stage)), from: 'construction', brokenLinks: [], fallback }
}

// ── output ───────────────────────────────────────────────────────────────────

// the line a block runs the most trips of (ties: the one it runs first)
function mainLineCode(b: WorkBlock): string {
  const counts = new Map<string, number>()
  for (const t of b.trips.flatMap(expand)) counts.set(t.lineCode, (counts.get(t.lineCode) ?? 0) + 1)
  let best = b.trips[0].lineCode
  for (const [code, n] of counts) if (n > counts.get(best)!) best = code
  return best
}

// in numbering order: by main line (codes compared numerically — 105 < 1050 < A14), then start
export function toProposalBlocks(blocks: WorkBlock[]): ProposalBlock[] {
  const line = new Map(blocks.map(b => [b, mainLineCode(b)]))
  return [...blocks]
    .sort((a, b) => line.get(a)!.localeCompare(line.get(b)!, 'pt-BR', { numeric: true }) || a.trips[0].dep - b.trips[0].dep)
    .map(b => ({
      depotId: b.depotId, branchId: b.branchId, vehicleType: b.vehicleType,
      tripIds: b.trips.flatMap(expand).map(t => t.id), deadruns: b.rows.deadruns, intervals: b.rows.intervals,
    }))
}

export function blockHasIssues(model: VehicleModel, b: WorkBlock): boolean {
  return validateBlock({
    depotId: b.depotId, branchId: b.branchId,
    trips: b.trips.flatMap(expand).map(t => ({ departureMinutes: t.dep, arrivalMinutes: t.arr, originLocalityId: t.origin, destinationLocalityId: t.dest })),
    deadruns: b.rows.deadruns, intervals: b.rows.intervals,
    maxStandMinutes: model.input.maxStandMinutes,
    samePlace: (from, to) => model.samePlace(from, to),
  }).length > 0
}

type SummaryBlock = { depotId: string; branchId: string | null; vehicleType: VehicleTypeValue; aggregate: BlockAggregate; hasIssues: boolean }

export function summarizeBlocks(
  settings: PlanningSettings, planTrips: VehicleSolverInput['planTrips'], shares: OperatorShares, blocks: SummaryBlock[],
): VehicleSolverSummary {
  const state = new PlanScoreState(settings, planTrips, shares)
  const byBranch = new Map<string | null, { fleet: number; km: number }>()
  const byDepot  = new Map<string, { depotId: string; vehicleType: VehicleTypeValue; fleet: number }>()
  let issueBlocks = 0
  for (const b of blocks) {
    state.add(b.aggregate)
    const br = byBranch.get(b.branchId) ?? { fleet: 0, km: 0 }
    br.fleet++
    br.km += b.aggregate.productiveKm + b.aggregate.deadrunKm
    byBranch.set(b.branchId, br)
    const key = `${b.depotId}:${b.vehicleType}`
    const dp = byDepot.get(key) ?? { depotId: b.depotId, vehicleType: b.vehicleType, fleet: 0 }
    dp.fleet++
    byDepot.set(key, dp)
    if (b.hasIssues) issueBlocks++
  }
  const r = state.result()
  const round = (n: number) => Math.round(n * 100) / 100
  const criteria = state.criteria().map(c => ({ key: c.key, weight: c.weight, value: Math.round(c.value * 1e4) / 1e4 }))
  return {
    score: r.score, fleetCount: r.fleetCount,
    deadrunKm: round(r.deadrunKm), productiveKm: round(r.productiveKm), totalKm: round(r.totalKm),
    issueBlocks,
    byBranch: [...byBranch.entries()].map(([branchId, v]) => ({ branchId, fleet: v.fleet, km: round(v.km) })),
    byDepot:  [...byDepot.values()],
    criteria,
  }
}

// a proposal: the rebuilt blocks next to the locked ones
export function summarizeProposal(model: VehicleModel, blocks: WorkBlock[]): VehicleSolverSummary {
  const { reportSettings, planTrips, shares, locked } = model.input
  return summarizeBlocks(reportSettings, planTrips, shares, [
    ...locked,
    ...blocks.map(b => ({ depotId: b.depotId, branchId: b.branchId, vehicleType: b.vehicleType, aggregate: b.agg, hasIssues: blockHasIssues(model, b) })),
  ])
}

