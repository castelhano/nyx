// "Patamares de operação" of the line report: stretches of the day where the line runs the same
// way — same cars taking turns, same interval. Read from the plan's actual trips, so a plan
// edited by hand has them too.
//
// The cars taking turns come from the rotation: between two departures of the same car, how many
// departures the line had. Counting it that way, and not by the gap to the previous departure,
// keeps cars that run bunched (308: 19' and 38' alternating) in a single band.

export type BandDirection = 'OUTBOUND' | 'INBOUND' | 'CIRCULAR'

export interface BandTrip {
  carId:            string
  direction:        BandDirection
  departureMinutes: number
  arrivalMinutes:   number
}

export interface OperationBand {
  // first and last departure of the band
  from:     number
  to:       number
  fleet:    number
  outbound: number
  inbound:  number
  circular: number
  // average full cycle (ida + volta and their layovers); on a one-way service, the trip and the
  // empty return
  cycleMinutes:    number | null
  // average gap between departures the same way; null when the line had none before
  intervalMinutes: number | null
}

// intervals this close (minutes, or share of the interval) read as the same band
const INTERVAL_TOLERANCE_MINUTES = 3
const INTERVAL_TOLERANCE_SHARE   = 0.2
// a car idle longer than this within its rotation was waiting, and that's no part of the cycle
const MAX_CYCLE_IDLE_MINUTES = 30
// away from the line longer than this, the car left it and came back
const MAX_STAY_IDLE_MINUTES = 90
// a lone longer gap between two alike bands (the car's meal break) stays in them up to this
const LONE_GAP_SHARE = 1.5
// a line with no regular pattern (F01) is read more loosely until it fits a table
const MAX_BANDS = 8

interface Round {
  carId:     string
  departure: number
  trips:     BandTrip[]
  // up to the car's next departure; null when it doesn't come back or waits too long to
  cycle:     number | null
  // up to the last arrival, for a band with no full cycle
  ended:     number
  // departures of the line from this car's previous one until this one; null on its first
  rotation:  number | null
  gap:       number | null
}

interface Group { rounds: Round[] }

const average = (values: number[]) => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null

const sameInterval = (a: number, b: number, share: number) =>
  Math.abs(a - b) <= Math.max(INTERVAL_TOLERANCE_MINUTES, Math.min(a, b) * share)

function byCar(trips: BandTrip[]): Map<string, BandTrip[]> {
  const cars = new Map<string, BandTrip[]>()
  for (const t of [...trips].sort((a, b) => a.departureMinutes - b.departureMinutes)) {
    cars.set(t.carId, [...(cars.get(t.carId) ?? []), t])
  }
  return cars
}

// a service whose cars don't come back in service (308B: idas in the morning, voltas in the
// afternoon) has no ida + volta cycle, each direction is read on its own
export function isOneWayService(trips: BandTrip[]): boolean {
  const legs = trips.filter(t => t.direction !== 'CIRCULAR')
  let turns = 0
  for (const own of byCar(legs).values()) {
    turns += own.filter((t, i) => i > 0 && own[i - 1].direction !== t.direction).length
  }
  return legs.length > 1 && turns < legs.length / 4
}

function buildRounds(trips: BandTrip[], oneWay: boolean): Round[] {
  const rounds: Round[] = []
  for (const [carId, own] of byCar(trips)) {
    const lead = own.some(t => t.direction === 'OUTBOUND') ? 'OUTBOUND' : 'INBOUND'
    const opened: BandTrip[][] = []
    for (const t of own) {
      const open = opened.at(-1)
      const returns = !oneWay && open?.length === 1 && open[0].direction === lead && t.direction !== lead && t.direction !== 'CIRCULAR'
      if (returns) open.push(t)
      else opened.push([t])
    }
    for (const [i, group] of opened.entries()) {
      const riding = group.reduce((sum, t) => sum + t.arrivalMinutes - t.departureMinutes, 0)
      const next   = opened[i + 1]?.[0].departureMinutes
      const span   = next === undefined ? null : next - group[0].departureMinutes
      const ended  = group.at(-1)!.arrivalMinutes - group[0].departureMinutes
      // a one-way car comes back empty, about as long as the trip
      const idle   = MAX_CYCLE_IDLE_MINUTES + (oneWay ? riding : 0)
      const whole  = oneWay || group.length === 2 || group[0].direction === 'CIRCULAR'
      const cycle  = whole && span !== null && span - riding <= idle ? span : null
      rounds.push({
        carId, departure: group[0].departureMinutes, trips: group, cycle,
        ended: ended - riding <= idle ? ended : riding, rotation: null, gap: null,
      })
    }
  }
  return rounds.sort((a, b) => a.departure - b.departure)
}

const leadOf = (round: Round) => round.trips[0].direction

// rotation and gap, among the rounds leaving the same way
function measure(rounds: Round[]): void {
  const lastOf = new Map<string, number>()
  rounds.forEach((round, i) => {
    const previous = lastOf.get(round.carId)
    if (previous !== undefined) round.rotation = i - previous
    if (i > 0) round.gap = round.departure - rounds[i - 1].departure
    lastOf.set(round.carId, i)
  })
  // a car's first departure belongs to the rotation it is joining
  for (let i = rounds.length - 2; i >= 0; i--) rounds[i].rotation ??= rounds[i + 1].rotation
}

const intervalOf = (group: Group) => average(group.rounds.flatMap(r => (r.gap === null ? [] : [r.gap])))

function groupRounds(rounds: Round[]): Group[] {
  let groups = groupWithin(rounds, INTERVAL_TOLERANCE_SHARE)
  for (let share = 0.4; groups.length > MAX_BANDS && share <= 1; share += 0.2) groups = groupWithin(rounds, share)
  return groups
}

function groupWithin(rounds: Round[], share: number): Group[] {
  const groups: Group[] = []
  for (const round of rounds) {
    const open = groups.at(-1)
    if (open && open.rounds.at(-1)!.rotation === round.rotation) {
      // a single car's gap is its own interval, with no bunching to average out
      const interval = intervalOf(open)
      if (round.rotation !== 1 || interval === null || round.gap === null || sameInterval(interval, round.gap, share)) {
        open.rounds.push(round)
        continue
      }
    }
    groups.push({ rounds: [round] })
  }
  return mergeAlike(absorbLoneGaps(mergeAlike(groups, share), share), share)
}

const join = (...groups: Group[]): Group => ({ rounds: groups.flatMap(g => g.rounds) })

function absorbLoneGaps(groups: Group[], share: number): Group[] {
  const result = [...groups]
  for (let i = 1; i < result.length - 1;) {
    const [before, lone, after] = [result[i - 1], result[i], result[i + 1]].map(intervalOf)
    const alone = result[i].rounds.length === 1 && before !== null && lone !== null && after !== null
    if (alone && sameInterval(before, after, share) && lone <= Math.max(before, after) * LONE_GAP_SHARE) {
      result.splice(i - 1, 3, join(result[i - 1], result[i], result[i + 1]))
    } else i++
  }
  return result
}

function mergeAlike(groups: Group[], share: number): Group[] {
  const result = [...groups]
  for (let i = 0; i < result.length - 1;) {
    const a = intervalOf(result[i])
    const b = intervalOf(result[i + 1])
    if (a === null || b === null || sameInterval(a, b, share)) {
      result.splice(i, 2, join(result[i], result[i + 1]))
      i = Math.max(0, i - 1)
    } else i++
  }
  return result
}

// cars taking turns, at the busiest departure: in service by then and still leaving at it or
// later — one on its last trip back is no longer part of the rotation
function fleetOf(departures: number[], lineTrips: BandTrip[]): number {
  const stretches: { from: number; to: number }[] = []
  for (const own of byCar(lineTrips).values()) {
    own.forEach((t, i) => {
      if (i > 0 && t.departureMinutes - own[i - 1].arrivalMinutes <= MAX_STAY_IDLE_MINUTES) stretches.at(-1)!.to = t.departureMinutes
      else stretches.push({ from: t.departureMinutes, to: t.departureMinutes })
    })
  }
  return Math.max(...departures.map(d => stretches.filter(s => s.from <= d && s.to >= d).length))
}

function toBand(group: Group, strayTrips: BandTrip[], lineTrips: BandTrip[]): OperationBand {
  const trips = [...group.rounds.flatMap(r => r.trips), ...strayTrips]
  const count = (direction: BandDirection) => trips.filter(t => t.direction === direction).length
  const round = (v: number | null) => (v === null ? null : Math.round(v))
  const cycles = group.rounds.flatMap(r => (r.cycle === null ? [] : [r.cycle]))
  const whole  = group.rounds.filter(r => r.trips.length === 2)
  const ended  = (whole.length ? whole : group.rounds).map(r => r.ended)
  const departures = [...group.rounds.map(r => r.departure), ...strayTrips.map(t => t.departureMinutes)]
  return {
    from:            Math.min(...departures),
    to:              Math.max(...group.rounds.map(r => r.departure)),
    fleet:           fleetOf(group.rounds.map(r => r.departure), lineTrips),
    outbound:        count('OUTBOUND'),
    inbound:         count('INBOUND'),
    circular:        count('CIRCULAR'),
    cycleMinutes:    round(average(cycles.length ? cycles : ended)),
    intervalMinutes: round(intervalOf(group)),
  }
}

export function buildOperationBands(trips: BandTrip[]): OperationBand[] {
  if (trips.length === 0) return []
  const oneWay = isOneWayService(trips)
  const rounds = buildRounds(trips, oneWay)

  if (oneWay) {
    return (['OUTBOUND', 'INBOUND', 'CIRCULAR'] as BandDirection[])
      .flatMap(direction => {
        const own = rounds.filter(r => leadOf(r) === direction)
        measure(own)
        return groupRounds(own).map(g => toBand(g, [], trips))
      })
      .sort((a, b) => a.from - b.from)
  }

  // the line is read by the direction most rounds start on; a lone volta (the first of a car that
  // begins the day at the other end) is counted in the band it leaves in
  const directions: BandDirection[] = ['OUTBOUND', 'INBOUND', 'CIRCULAR']
  const lead   = directions.reduce((best, d) => (rounds.filter(r => leadOf(r) === d).length > rounds.filter(r => leadOf(r) === best).length ? d : best))
  const main   = rounds.filter(r => leadOf(r) === lead)
  const strays = rounds.filter(r => leadOf(r) !== lead).flatMap(r => r.trips)
  measure(main)
  const groups = groupRounds(main)
  const groupOf = (t: BandTrip) => Math.max(0, groups.filter(g => g.rounds[0].departure <= t.departureMinutes).length - 1)
  return groups.map((g, i) => toBand(g, strays.filter(t => groupOf(t) === i), trips))
}
