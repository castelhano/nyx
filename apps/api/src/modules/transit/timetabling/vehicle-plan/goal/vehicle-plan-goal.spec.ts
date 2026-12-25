import { describe, expect, it } from 'vitest'
import {
  buildGoalContext, suggestGoalLevers, goalPeakReached, FLEET_TOLERANCE, bandDepartures, serviceSpan, cutCost, trunkPartners, evaluateGoal, splitBandFleet, vehiclePlanGoalSchema, goalBandSplits, bandInKmWindow,
  type GoalBlockInput, type GoalLineInput, type GoalCriteria, type LineGenMetrics, type Direction, type GoalTrunk,
} from '@nyx/schemas'

const L1 = '00000000-0000-4000-8000-000000000001'
const L2 = '00000000-0000-4000-8000-000000000002'
const A  = '00000000-0000-4000-8000-00000000000a'
const B  = '00000000-0000-4000-8000-00000000000b'
const L3 = '00000000-0000-4000-8000-000000000003'
const L4 = '00000000-0000-4000-8000-000000000004'

const criteria: GoalCriteria = {
  demandMatch: { active: true, modifier: 25, floor: 0, idealMin: 50, idealMax: 90,  ceiling: 130 },
  maxGap:      { active: true, modifier: 15, floor: 0, idealMin: 0,  idealMax: 60,  ceiling: 180 },
}

// one cycle window all day: 25 + 5 each way = 60 min round trip
const metrics = (demand?: Record<string, number>): LineGenMetrics => ({
  windows: { U: {
    OUTBOUND: [{ from: 4, to: 23.5, minutes: 25, intervalMinutes: 5 }],
    INBOUND:  [{ from: 4, to: 23.5, minutes: 25, intervalMinutes: 5 }],
  } },
  ...(demand ? { demand: { U: { OUTBOUND: demand, INBOUND: demand } } } : {}),
})

const line = (lineId: string, m: LineGenMetrics, extra: Partial<GoalLineInput> = {}): GoalLineInput => ({
  lineId, code: lineId, metrics: m, dayTypeCode: 'U', capacity: 80,
  requirements: [], lockedTrips: 0, bundledTrips: 0, isDrifted: false, kmByDirection: { OUTBOUND: 10, INBOUND: 10 }, ...extra,
})

/** `fleet` vehicles shuttling the line from 04:00 to 24:00 every `cycle` minutes, staggered so
 *  departures are evenly spaced — one block per vehicle. */
function shuttle(lineId: string, fleet: number, branchOf: (i: number) => string | null = () => A, from = 240, to = 1440): GoalBlockInput[] {
  const cycle = 60
  return Array.from({ length: fleet }, (_, i) => {
    const trips = []
    for (let start = from + i * cycle / fleet; start + cycle <= to; start += cycle) {
      trips.push({ lineId, direction: 'OUTBOUND' as Direction, departureMinutes: Math.round(start),      arrivalMinutes: Math.round(start + 25) })
      trips.push({ lineId, direction: 'INBOUND'  as Direction, departureMinutes: Math.round(start + 30), arrivalMinutes: Math.round(start + 55) })
    }
    return { id: `${lineId}-${i}`, branchId: branchOf(i), trips }
  })
}

const goal = (amount: number, extra: object = {}) => vehiclePlanGoalSchema.parse({ kind: 'FLEET_REDUCE', amount, ...extra })

describe('goal analysis — fleet by frequency', () => {
  it('measures a line by cycle ÷ headway', () => {
    const ctx = buildGoalContext(shuttle(L1, 5), [line(L1, metrics())], criteria)
    const busy = ctx.lines[0].bands.filter(b => b.departures > 0 && b.cycleMinutes > 0)
    expect(busy.length).toBeGreaterThan(0)
    for (const b of busy) expect(b.fleet).toBe(5)
    const ev = evaluateGoal(ctx, goal(1), [])
    expect(ev.reference).toBe(5)
  })

  it('measures a low-frequency line by its rate, not by the departures that fall inside a band', () => {
    // 105: 50-min headway at the peaks, 100 off them — 07:45, 09:25, 11:05 around a 08:00–11:00 band
    const deps = [315, 365, 415, 465, 565, 665, 765, 865, 915, 965, 1015, 1070, 1180, 1300]
    // one departure inside it, but the band runs at about a 100-min headway: 07:45 spreads over
    // 07:20–08:35 (35 of 75 min in it), 09:25 whole, 11:05 over 10:15–11:55 (45 of 100)
    expect(bandDepartures(deps, 480, 660)).toBeCloseTo(35 / 75 + 1 + 45 / 100)
    // a half hour at a 50-min headway is 0.6 of a departure, not 1 (headway 30) nor 0
    expect(bandDepartures(deps, 900, 930)).toBeCloseTo(0.6)
    expect(bandDepartures(deps, 0, 1440)).toBeCloseTo(deps.length)
    // the service ends half the last gap after the last departure — a band past it isn't diluted
    expect(serviceSpan(deps)).toEqual([290, 1360])
  })

  it('cuts where occupancy has slack before where it is tight', () => {
    // same fleet; L1 carries little, L2 is close to its ideal occupancy
    const blocks = [...shuttle(L1, 6), ...shuttle(L2, 6)]
    const ctx = buildGoalContext(blocks, [
      line(L1, metrics(Object.fromEntries(Array.from({ length: 24 }, (_, h) => [String(h), 100])))),
      line(L2, metrics(Object.fromEntries(Array.from({ length: 24 }, (_, h) => [String(h), 400])))),
    ], criteria)
    const levers = suggestGoalLevers(ctx, goal(2))
    const ev = evaluateGoal(ctx, goal(2), levers)
    expect(ev.reached).toBe(true)
    expect(levers.every(l => l.lineId === L1)).toBe(true)
  })

  it('takes lines without demand only after the ones with demand', () => {
    const blocks = [...shuttle(L1, 6), ...shuttle(L2, 6)]
    const ctx = buildGoalContext(blocks, [
      line(L1, metrics(Object.fromEntries(Array.from({ length: 24 }, (_, h) => [String(h), 100])))),
      line(L2, metrics()),
    ], criteria)
    expect(ctx.lines[1].alerts).toContain('NO_DEMAND')
    const levers = suggestGoalLevers(ctx, goal(1))
    expect(levers.map(l => l.lineId)).toEqual([L1])
    const none = suggestGoalLevers(ctx, goal(1, { lockedLineIds: [L1], useLinesWithoutDemand: false }))
    expect(none).toEqual([])
  })

  it('never leaves a band without a vehicle nor past the headway limit', () => {
    const ctx = buildGoalContext(shuttle(L1, 2), [line(L1, metrics())], criteria)
    const levers = suggestGoalLevers(ctx, goal(5, { maxHeadwayMinutes: 45 }))
    // 2 → 1 would leave a 60 min headway
    expect(levers).toEqual([])
    expect(evaluateGoal(ctx, goal(5, { maxHeadwayMinutes: 45 }), levers).reached).toBe(false)
  })

  it('counts a shared line only for the filtered empresa, after rounding the split', () => {
    // 3 vehicles of A, 2 of B on the same line
    const blocks = shuttle(L1, 5, i => (i < 3 ? A : B))
    const ctx = buildGoalContext(blocks, [line(L1, metrics())], criteria)
    const band = ctx.lines[0].bands.find(b => b.fleet === 5)!
    expect(splitBandFleet(band, 5)).toEqual({ [A]: 3, [B]: 2 })
    expect(splitBandFleet(band, 4)).toEqual({ [A]: 2, [B]: 2 })

    const g = goal(1, { branchIds: [A] })
    const ev = evaluateGoal(ctx, g, suggestGoalLevers(ctx, g))
    expect(ev.reference).toBeCloseTo(3)
    expect(ev.reached).toBe(true)
    expect(ev.levers.every(l => l.gain >= 1)).toBe(true)
  })
  it('completes the goal with other lines when one is dropped, keeping the cuts in place', () => {
    const demand = (v: number) => Object.fromEntries(Array.from({ length: 24 }, (_, h) => [String(h), v]))
    const blocks = [...shuttle(L1, 6), ...shuttle(L2, 6)]
    const ctx = buildGoalContext(blocks, [line(L1, metrics(demand(100))), line(L2, metrics(demand(200)))], criteria)
    const g = goal(2)
    const first = suggestGoalLevers(ctx, g)
    expect(first.every(l => l.lineId === L1)).toBe(true)

    // the user drops L1: what is left of the goal goes to L2
    const kept = first.filter(l => l.lineId !== L1)
    const next = suggestGoalLevers(ctx, { ...g, lockedLineIds: [L1] }, kept)
    expect(next.length).toBeGreaterThan(0)
    expect(next.every(l => l.lineId === L2)).toBe(true)
    expect(evaluateGoal(ctx, g, next).reached).toBe(true)
  })
  it('FEWEST_LINES concentrates the cuts on fewer lines than LEAST_IMPACT', () => {
    const demand = Object.fromEntries(Array.from({ length: 24 }, (_, h) => [String(h), 150]))
    const ids = [L1, L2, L3, L4]
    const blocks = ids.flatMap(id => shuttle(id, 8))
    const ctx = buildGoalContext(blocks, ids.map(id => line(id, metrics(demand))), criteria)

    const spread = goal(4, { strategy: 'LEAST_IMPACT' })
    const fewest = goal(4, { strategy: 'FEWEST_LINES' })
    const spreadLevers = suggestGoalLevers(ctx, spread)
    const fewestLevers = suggestGoalLevers(ctx, fewest)
    expect(evaluateGoal(ctx, spread, spreadLevers).reached).toBe(true)
    expect(evaluateGoal(ctx, fewest, fewestLevers).reached).toBe(true)

    const lines = (ls: { lineId: string }[]) => new Set(ls.map(l => l.lineId)).size
    expect(lines(fewestLevers)).toBeLessThan(lines(spreadLevers))
  })
  it('KM_REDUCE outside the peaks cuts only off-peak bands and keeps the peak', () => {
    const demand = Object.fromEntries(Array.from({ length: 24 }, (_, h) => [String(h), 100]))
    const ctx0 = buildGoalContext([...shuttle(L1, 8), ...shuttle(L2, 8)], [line(L1, metrics(demand)), line(L2, metrics(demand))], criteria)
    const g = goal(5, { kind: 'KM_REDUCE', kmWindow: { mode: 'OFF_PEAK' } })
    const ctx = buildGoalContext([...shuttle(L1, 8), ...shuttle(L2, 8)], [line(L1, metrics(demand)), line(L2, metrics(demand))], criteria, goalBandSplits(g))
    expect(ctx.lines[0].bands.length).toBeGreaterThan(ctx0.lines[0].bands.length)

    const levers = suggestGoalLevers(ctx, g)
    const ev = evaluateGoal(ctx, g, levers)
    expect(ev.reached).toBe(true)
    expect(ev.kmAfter).toBeLessThanOrEqual(ev.kmTarget! + 0.5)
    expect(ev.maxAfter).toBeLessThanOrEqual(ev.reference)
    for (const l of levers) expect(bandInKmWindow(ctx.lines.find(x => x.lineId === l.lineId)!.bands[l.bandIndex], g.kmWindow)).toBe(true)
  })

  it('KM_REDUCE spreads the cut over the bands with slack instead of deepening the longest one', () => {
    // the 08:00–15:30 band runs 7.5 h: a car there gives far more km than one in a 1–2 h band,
    // which must not make it cheaper to push its occupancy past the ideal
    const demand = Object.fromEntries(Array.from({ length: 24 }, (_, h) => [String(h), 250]))
    const g   = goal(10, { kind: 'KM_REDUCE', kmWindow: { mode: 'OFF_PEAK' } })
    const ctx = buildGoalContext(shuttle(L1, 8), [line(L1, metrics(demand))], criteria, goalBandSplits(g))
    const ev  = evaluateGoal(ctx, g, suggestGoalLevers(ctx, g))
    expect(ev.reached).toBe(true)
    expect(ev.levers.length).toBeGreaterThan(1)
    for (const l of ev.levers) expect(l.after.occupancy!).toBeLessThanOrEqual(criteria.demandMatch.idealMax)
  })

  it('flags a line that runs one way for hours (outbound mornings, inbound afternoons) and leaves it out', () => {
    // L2: outbound only 06–09, inbound only 15–18 — the car goes back empty, no round trips
    const oneWay: GoalBlockInput[] = Array.from({ length: 3 }, (_, i) => ({
      id: `ow-${i}`, branchId: A,
      trips: [
        ...[360, 420, 480].map(d => ({ lineId: L2, direction: 'OUTBOUND' as const, departureMinutes: d + i * 20, arrivalMinutes: d + i * 20 + 30 })),
        ...[900, 960, 1020].map(d => ({ lineId: L2, direction: 'INBOUND'  as const, departureMinutes: d + i * 20, arrivalMinutes: d + i * 20 + 30 })),
      ],
    }))
    const demand = Object.fromEntries(Array.from({ length: 24 }, (_, h) => [String(h), 100]))
    const g   = goal(5, { kind: 'KM_REDUCE' })
    const ctx = buildGoalContext([...shuttle(L1, 6), ...oneWay], [line(L1, metrics(demand)), line(L2, metrics(demand))], criteria, goalBandSplits(g))
    expect(ctx.lines[0].alerts).not.toContain('ONE_WAY')
    expect(ctx.lines[1].alerts).toContain('ONE_WAY')
    expect(suggestGoalLevers(ctx, g).every(l => l.lineId === L1)).toBe(true)
  })

  it('weighs a trunk: a cut the partner covers costs less, cutting both lines costs more', () => {
    // L1 and L2 share 90% of the trip both ways; L3 runs alone — the same fleet and demand everywhere
    const demand = Object.fromEntries(Array.from({ length: 24 }, (_, h) => [String(h), 200]))
    const stretch = (direction: Direction) => ({ direction, partnerDirection: direction, stops: ['A', 'B'], fraction: 0, partnerFraction: 0, fractionEnd: 0.9, partnerFractionEnd: 0.9 })
    const trunk: GoalTrunk = { lineId: L1, code: 'L1', partnerLineId: L2, partnerCode: 'L2', stretches: [stretch('OUTBOUND'), stretch('INBOUND')] }
    // L3 first: on a tie the suggestion takes the first line, so without the trunk it would be L3
    const ctx = buildGoalContext([...shuttle(L3, 6), ...shuttle(L1, 6), ...shuttle(L2, 6)],
      [line(L3, metrics(demand)), line(L1, metrics(demand)), line(L2, metrics(demand))], criteria)
    ctx.trunks = [trunk]
    const [l3, l1] = ctx.lines
    const i = l1.bands.findIndex(b => b.fleet === 6)
    const cost = (l: typeof l1, cuts = new Map<string, number>()) =>
      cutCost(l, l.bands[i], 5, criteria, 999, trunkPartners(ctx, l, l.bands[i], cuts)).cost
    expect(cost(l1)).toBeLessThan(cost(l3))
    // with L2 already cut in that band, cutting L1 there costs more
    expect(cost(l1, new Map([[`${L2}#${i}`, 3]]))).toBeGreaterThan(cost(l1))

    expect(suggestGoalLevers({ ...ctx, trunks: [] }, goal(2)).every(l => l.lineId === L3)).toBe(true)
    expect(suggestGoalLevers(ctx, goal(2)).every(l => l.lineId !== L3)).toBe(true)
  })

  it('measures a fleet goal on the fractional peak, not on the rounded one', () => {
    // 44.58 → 41.43 rounds to 45 → 41, but takes only 3.15 cars off: not a goal of 4
    expect(goalPeakReached('FLEET_REDUCE', 41.43, 44.58 - 4)).toBe(false)
    expect(goalPeakReached('FLEET_REDUCE', 40.65, 44.58 - 4)).toBe(true)
    // an increase never past its ceiling, and within half a car of it
    expect(goalPeakReached('FLEET_INCREASE', 47.7, 44.58 + 3)).toBe(false)
    expect(goalPeakReached('FLEET_INCREASE', 47.2, 44.58 + 3)).toBe(true)
    expect(goalPeakReached('FLEET_INCREASE', 47.0, 44.58 + 3)).toBe(false)

    const ctx = buildGoalContext([...shuttle(L1, 6), ...shuttle(L2, 5)], [line(L1, metrics()), line(L2, metrics())], criteria)
    const g = goal(2)
    const ev = evaluateGoal(ctx, g, suggestGoalLevers(ctx, g))
    expect(ev.reached).toBe(true)
    expect(ev.reference - ev.maxAfter).toBeGreaterThanOrEqual(2 - FLEET_TOLERANCE)
  })

  it('takes a whole car of the line over a cycle, never cutting a band below a quieter neighbor', () => {
    // half-hour bands on a 60-min cycle, demand rising to 8h: a cut band alone would take only part
    // of a car off the road, and the cheapest band (the quietest) would be cut deeper
    const demand = Object.fromEntries(Array.from({ length: 24 }, (_, h) => [String(h), [5, 6, 7, 8].includes(h) ? 100 + h * 40 : 60]))
    const splits = Array.from({ length: 36 }, (_, k) => 4.5 + k / 2)
    const ctx = buildGoalContext(shuttle(L1, 6), [line(L1, metrics(demand))], criteria, splits)
    const g = goal(1, { splits })
    const levers = suggestGoalLevers(ctx, g)
    const ev = evaluateGoal(ctx, g, levers)
    expect(ev.reached).toBe(true)
    expect(ev.reference - ev.maxAfter).toBeGreaterThanOrEqual(1 - FLEET_TOLERANCE)

    const bands = ctx.lines[0].bands
    const cut = (i: number) => levers.find(l => l.bandIndex === i)?.cut ?? 0
    // one car, never two in a band
    expect(levers.every(l => l.cut === 1)).toBe(true)
    // the cut bands run without a gap and cover at least a cycle
    const cutIdx = levers.map(l => l.bandIndex).sort((a, b) => a - b)
    expect(cutIdx.every((i, k) => k === 0 || i === cutIdx[k - 1] + 1)).toBe(true)
    expect(cutIdx.reduce((m, i) => m + (bands[i].to - bands[i].from) * 60, 0)).toBeGreaterThanOrEqual(60)
    // profile: a band with more demand is never cut more than its quieter neighbor
    for (let i = 1; i < bands.length; i++) {
      const [a, b] = [bands[i - 1], bands[i]]
      if (a.peakDemand == null || b.peakDemand == null || a.peakDemand === b.peakDemand) continue
      const [quiet, busy] = a.peakDemand < b.peakDemand ? [i - 1, i] : [i, i - 1]
      expect(cut(busy)).toBeLessThanOrEqual(cut(quiet))
    }
  })

  it('FLEET_INCREASE adds cars only where the supply is short, up to the ceiling', () => {
    const crowded = Object.fromEntries(Array.from({ length: 24 }, (_, h) => [String(h), 600]))
    const light   = Object.fromEntries(Array.from({ length: 24 }, (_, h) => [String(h), 50]))
    const ctx = buildGoalContext([...shuttle(L1, 6), ...shuttle(L2, 6)], [line(L1, metrics(crowded)), line(L2, metrics(light))], criteria)
    const g = goal(3, { kind: 'FLEET_INCREASE' })
    const levers = suggestGoalLevers(ctx, g)
    expect(levers.length).toBeGreaterThan(0)
    expect(levers.every(l => l.lineId === L1 && l.cut < 0)).toBe(true)
    const ev = evaluateGoal(ctx, g, levers)
    expect(ev.maxAfter).toBeLessThanOrEqual(ev.ceiling)
  })

  it('KM_INCREASE adds trips without raising the peak', () => {
    const demand = Object.fromEntries(Array.from({ length: 24 }, (_, h) => [String(h), 300]))
    const g = goal(5, { kind: 'KM_INCREASE', kmWindow: { mode: 'RANGE', from: 10, to: 14 } })
    // L3 runs only the morning peak, so midday has room below the plan's peak
    const blocks = [...shuttle(L1, 4), ...shuttle(L2, 8), ...shuttle(L3, 6, () => A, 360, 480)]
    const ctx = buildGoalContext(blocks, [line(L1, metrics(demand)), line(L2, metrics(demand)), line(L3, metrics(demand))], criteria, goalBandSplits(g))
    const levers = suggestGoalLevers(ctx, g)
    const ev = evaluateGoal(ctx, g, levers)
    expect(levers.every(l => l.cut < 0)).toBe(true)
    expect(ev.kmAfter).toBeGreaterThan(ev.kmBefore)
    expect(ev.maxAfter).toBeLessThanOrEqual(ev.reference)
  })
})
