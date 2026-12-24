import { describe, expect, it } from 'vitest'
import {
  analyzeAdherence, buildGoalContext, adherenceCuts, adherenceSplits, mapAdherenceCuts, goalBandSplits, GOAL_PEAK_HOURS,
  ADHERENCE_CONFIDENCE_ALERTS, ADHERENCE_PEAK_HOURS, adherenceQuerySchema,
  type AdherenceOptions, type GoalBlockInput, type GoalLineInput, type GoalCriteria, type LineGenMetrics, type Direction,
} from '@nyx/schemas'

const L1 = '00000000-0000-4000-8000-000000000001'
const L2 = '00000000-0000-4000-8000-000000000002'
const L3 = '00000000-0000-4000-8000-000000000003'
const A  = '00000000-0000-4000-8000-00000000000a'
const B  = '00000000-0000-4000-8000-00000000000b'

const criteria = (maxGapIdeal = 60): GoalCriteria => ({
  demandMatch: { active: true, modifier: 25, floor: 0, idealMin: 50, idealMax: 90, ceiling: 130 },
  maxGap:      { active: true, modifier: 15, floor: 0, idealMin: 0,  idealMax: maxGapIdeal, ceiling: 180 },
})

const flat = (perHour: number) => Object.fromEntries(Array.from({ length: 24 }, (_, h) => [String(h), perHour]))

// one cycle window all day: 25 + 5 each way = 60 min round trip; 80 seats, no renewal — a band with
// `fleet` cars carries 80 × fleet passengers per hour at 100%
const metrics = (demand?: Partial<Record<Direction, Record<string, number>>>, dayType = 'U'): LineGenMetrics => ({
  windows: { [dayType]: {
    OUTBOUND: [{ from: 4, to: 23.5, minutes: 25, intervalMinutes: 5 }],
    INBOUND:  [{ from: 4, to: 23.5, minutes: 25, intervalMinutes: 5 }],
  } },
  ...(demand ? { demand: { [dayType]: demand } } : {}),
})
const both = (perHour: number) => ({ OUTBOUND: flat(perHour), INBOUND: flat(perHour) })

const line = (lineId: string, code: string, m: LineGenMetrics, extra: Partial<GoalLineInput> = {}): GoalLineInput => ({
  lineId, code, metrics: m, dayTypeCode: 'U', capacity: 80,
  requirements: [], lockedTrips: 0, bundledTrips: 0, isDrifted: false, kmByDirection: { OUTBOUND: 10, INBOUND: 10 }, ...extra,
})

/** `fleet` vehicles shuttling the line from 04:00 to 24:00 every 60 minutes, evenly staggered. */
function shuttle(lineId: string, fleet: number, branchId: string = A): GoalBlockInput[] {
  return Array.from({ length: fleet }, (_, i) => {
    const trips = []
    for (let start = 240 + i * 60 / fleet; start + 60 <= 1440; start += 60) {
      trips.push({ lineId, direction: 'OUTBOUND' as Direction, departureMinutes: Math.round(start),      arrivalMinutes: Math.round(start + 25) })
      trips.push({ lineId, direction: 'INBOUND'  as Direction, departureMinutes: Math.round(start + 30), arrivalMinutes: Math.round(start + 55) })
    }
    return { id: `${lineId}-${i}`, branchId, trips }
  })
}

const options = (extra: Partial<AdherenceOptions> = {}): AdherenceOptions => ({
  // INTENSE: 90% in the peaks, 80% outside them — the references these cases are written for
  planDayTypeCode: 'U', baseDayTypeCode: null, parentOf: {}, families: true, branchIds: [], intensity: 'INTENSE', ...extra,
})

function analyze(blocks: GoalBlockInput[], inputs: GoalLineInput[], opts: Partial<AdherenceOptions> = {}, maxGapIdeal?: number) {
  return analyzeAdherence(buildGoalContext(blocks, inputs, criteria(maxGapIdeal)), inputs, options(opts))
}

// hours the line runs: the service ends half a headway after the last departure, not at the window's end
const serviceHours = (blocks: GoalBlockInput[], input: GoalLineInput) => {
  const bands = buildGoalContext(blocks, [input], criteria()).lines[0].bands
  return bands.reduce((s, band) => s + (band.fleet > 0 ? band.serviceTo - band.serviceFrom : 0), 0) / 60
}

const bandAt = (unit: { bands: { from: number; to: number }[] }, hour: number) => {
  const band = unit.bands.find(b => b.from <= hour && b.to > hour)
  if (!band) throw new Error(`no band at ${hour}`)
  return band as ReturnType<typeof analyzeAdherence>[number]['bands'][number]
}

describe('adherence — measurement', () => {
  it('cuts the bands at its peak limits and the goal\'s, each with its reference', () => {
    const [u] = analyze(shuttle(L1, 6), [line(L1, '101', metrics(both(100)))])
    expect(u.bands.map(b => [b.from, b.to])).toEqual([[4, 5], [5, 5.5], [5.5, 8], [8, 15], [15, 15.5], [15.5, 18], [18, 19], [19, 24]])
    expect(u.bands.map(b => b.reference)).toEqual([80, 90, 90, 80, 90, 90, 90, 80])
  })

  it('gives the occupancy with the proposed cuts', () => {
    // 6 → 2 cars: 100/h over 160 seats
    const [u] = analyze(shuttle(L1, 6), [line(L1, '101', metrics(both(100)))])
    expect(bandAt(u, 6).occupancyAfter).toBeCloseTo(100 / 160 * 100)
  })

  it('measures the slack against the continuous need, and cuts whole cars down to it', () => {
    // 6 cars carry 480/h: 100/h is 20.8% — 2 cars (62.5%) stay within both references, 1 (125%) not
    const input = line(L1, '101', metrics(both(100)))
    const [u] = analyze(shuttle(L1, 6), [input])
    const peak = bandAt(u, 6)
    expect(peak.occupancy).toBeCloseTo(100 / 480 * 100)
    expect(peak.neededFleet).toBeCloseTo(6 * (100 / 480 * 100) / 90)
    expect(peak.slackVehHours).toBeCloseTo((6 - peak.neededFleet!) * (peak.to - peak.from))
    expect(peak.cutFleet).toBe(2)
    expect(u.bands.every(b => b.cutFleet === 2)).toBe(true)
    expect(u.peakFleet).toBe(6)
    expect(u.vehiclesChanged).toBe(4)
    expect(u.gainVehHours).toBeCloseTo(4 * serviceHours(shuttle(L1, 6), input))
    expect(u.usage).toBeCloseTo(u.gainVehHours / u.slackVehHours)
    expect(u.confidence).toBe('HIGH')
  })

  it('sizes the need at 90% in the peaks and 80% outside them', () => {
    // 204/h: 3 cars run at 85% — within the peak's reference, past the off-peak's
    const [u] = analyze(shuttle(L1, 4), [line(L1, '101', metrics(both(204)))])
    expect(bandAt(u, 6).cutFleet).toBe(3)
    expect(bandAt(u, 16).cutFleet).toBe(3)
    expect(bandAt(u, 10).cutFleet).toBe(4)
    expect(bandAt(u, 10).slackVehHours).toBeGreaterThan(0)
  })

  it('has no slack in a band at or above its reference', () => {
    // 4 cars carry 320/h: 300/h is 93.75%
    const [u] = analyze(shuttle(L1, 4), [line(L1, '101', metrics(both(300)))])
    expect(u.bands.every(b => b.slackVehHours === 0 && b.cutFleet === 4)).toBe(true)
    expect(u.slackVehHours).toBe(0)
    expect(u.confidence).toBeNull()
  })

  it('keeps the headway within the maxGap ideal, not its ceiling', () => {
    // a 20-min ideal on a 60-min cycle: at least 3 cars (the 180-min ceiling would allow 1)
    const [u] = analyze(shuttle(L1, 6), [line(L1, '101', metrics(both(100)))], {}, 20)
    expect(u.bands.every(b => b.cutFleet === 3)).toBe(true)
    expect(bandAt(u, 6).lines[0].headwayAfter).toBe(20)
  })

  it('frees the km of the round trips no longer run', () => {
    // 6 → 2 cars: 4 round trips an hour less, 20 km each, over the hours the line runs
    const input = line(L1, '101', metrics(both(100)))
    const [u] = analyze(shuttle(L1, 6), [input])
    expect(u.kmChanged).toBeCloseTo(4 * 20 * serviceHours(shuttle(L1, 6), input))
  })
})

describe('adherence — confidence and order', () => {
  it('a one-car line has no slack: its car is the service floor', () => {
    const [u] = analyze(shuttle(L1, 1), [line(L1, '101', metrics(both(10)))])
    expect(u.slackVehHours).toBe(0)
    expect(u.gainVehHours).toBe(0)
    expect(u.confidence).toBeNull()
  })

  it('slack that no cut takes is low confidence', () => {
    // 2 cars, little demand: slack above the one-car floor, but LIGHT lets a band lose a third at most
    const [u] = analyze(shuttle(L1, 2), [line(L1, '101', metrics(both(10)))], { intensity: 'LIGHT' })
    expect(u.slackVehHours).toBeGreaterThan(0)
    expect(u.gainVehHours).toBe(0)
    expect(u.confidence).toBe('LOW')
  })

  it('an IRREGULAR line (the blocks\' fleet off the frequency\'s) shows it, its confidence untouched', () => {
    const inputs = [line(L1, '101', metrics(both(100)))]
    const ctx = buildGoalContext(shuttle(L1, 6), inputs, criteria())
    ctx.lines[0].alerts.push('IRREGULAR')
    const [u] = analyzeAdherence(ctx, inputs, options())
    expect(u.alerts).toContain('IRREGULAR')
    expect(ADHERENCE_CONFIDENCE_ALERTS).not.toContain('IRREGULAR')
    expect(u.confidence).toBe('HIGH')
  })

  it('a light intensity takes a third of a band\'s frequency at most', () => {
    // 6 cars, quiet bands: the headway would allow 1, LIGHT keeps 4, MODERATE 3
    const inputs = [line(L1, '101', metrics(both(20)))]
    expect(bandAt(analyze(shuttle(L1, 6), inputs, { intensity: 'LIGHT' })[0], 10).cutFleet).toBe(4)
    expect(bandAt(analyze(shuttle(L1, 6), inputs, { intensity: 'MODERATE' })[0], 10).cutFleet).toBe(3)
    expect(bandAt(analyze(shuttle(L1, 6), inputs, { intensity: 'INTENSE' })[0], 10).cutFleet).toBe(1)
  })

  it('a two-car line is at most medium', () => {
    // 60/h: 1 car (75%) fits both references, so nearly all the slack is cut
    const [u] = analyze(shuttle(L1, 2), [line(L1, '101', metrics(both(60)))])
    expect(u.usage).toBeGreaterThan(0.7)
    expect(u.confidence).toBe('MEDIUM')
  })

  it('flags a demand borrowed from the base day type and lowers the confidence a step', () => {
    // a vacation plan (F) without demand of its own reads the weekday's (U)
    const [u] = analyze(shuttle(L1, 6), [line(L1, '101', metrics(both(100)))], { planDayTypeCode: 'F' })
    expect(u.demandFrom).toBe('U')
    expect(u.confidence).toBe('MEDIUM')
  })

  it('reads the base day type when the line has windows of its own but no demand on the plan\'s', () => {
    // a vacation plan (F) with its own windows and only the weekday's (U) demand
    const m = { ...metrics(undefined, 'F'), demand: { U: both(100) } }
    const [u] = analyze(shuttle(L1, 6), [line(L1, '101', m, { dayTypeCode: 'F' })], { planDayTypeCode: 'F', baseDayTypeCode: 'U' })
    expect(u.hasDemand).toBe(true)
    expect(u.demandFrom).toBe('U')
    expect(u.alerts).not.toContain('NO_DEMAND')
    expect(u.confidence).toBe('MEDIUM')
  })

  it('a line with locked trips is low whatever else', () => {
    const [u] = analyze(shuttle(L1, 6), [line(L1, '101', metrics(both(100)), { lockedTrips: 3 })])
    expect(u.alerts).toContain('LOCKED')
    expect(u.confidence).toBe('LOW')
  })

  it('orders by slack weighted by confidence, lines without demand last', () => {
    const blocks = [...shuttle(L1, 6), ...shuttle(L2, 4), ...shuttle(L3, 6)]
    const units = analyze(blocks, [
      // more slack, but locked: × 0.4
      line(L1, '101', metrics(both(100)), { lockedTrips: 3 }),
      line(L2, '102', metrics(both(100))),
      line(L3, '103', metrics()),
    ])
    expect(units.map(u => u.codes[0])).toEqual(['102', '101', '103'])
    expect(units[1].slackVehHours).toBeGreaterThan(units[0].slackVehHours)
    expect(units[2].hasDemand).toBe(false)
    expect(units[2].confidence).toBeNull()
    expect(units[2].slackVehHours).toBe(0)
  })
})

describe('adherence — base line and variants', () => {
  // the base runs outbound-heavy, the variant inbound-heavy: added per direction, the busiest hour
  // carries 200, not 400
  const blocks = [...shuttle(L1, 4), ...shuttle(L2, 2)]
  const inputs = [
    line(L1, '308',  metrics({ OUTBOUND: flat(200), INBOUND: flat(0) })),
    line(L2, '308B', metrics({ OUTBOUND: flat(0),   INBOUND: flat(200) })),
  ]
  const parentOf = { [L2]: L1 }

  it('measures the family as one unit, demand added per hour and direction', () => {
    const units = analyze(blocks, inputs, { parentOf })
    expect(units).toHaveLength(1)
    const [u] = units
    expect(u.codes).toEqual(['308', '308B'])
    expect(u.lineIds).toEqual([L1, L2])
    expect(u.peakFleet).toBe(6)
    expect(bandAt(u, 6).occupancy).toBeCloseTo(200 / 480 * 100)
  })

  it('cuts from the line with the most cars, the base on a tie, each keeping one', () => {
    const [u] = analyze(blocks, inputs, { parentOf })
    // peak (90%): 4+2 → 3+2 → 2+2 → 1+2 (83%); 1+1 would be 125%
    expect(bandAt(u, 6).lines.map(l => l.cut)).toEqual([3, 0])
    // off-peak (80%): 2+2 (62.5%); 1+2 and 2+1 are both 83%
    expect(bandAt(u, 10).lines.map(l => l.cut)).toEqual([2, 0])
  })

  it('measures each line alone with the option off', () => {
    const units = analyze(blocks, inputs, { parentOf, families: false })
    expect(units.map(u => u.codes)).toEqual(expect.arrayContaining([['308'], ['308B']]))
    expect(units).toHaveLength(2)
  })

  it('a variant without demand data stands alone', () => {
    const units = analyze(blocks, [inputs[0], line(L2, '308B', metrics())], { parentOf })
    expect(units.map(u => u.codes)).toEqual([['308'], ['308B']])
    expect(units[1].hasDemand).toBe(false)
  })

  it('a variant its cycle can\'t measure stands alone', () => {
    // no cycle window: its passengers would weigh on the base without its buses
    const noCycle: LineGenMetrics = { demand: { U: { OUTBOUND: flat(0), INBOUND: flat(200) } } }
    const units = analyze(blocks, [inputs[0], line(L2, '308B', noCycle)], { parentOf })
    expect(units.map(u => u.codes)).toEqual(expect.arrayContaining([['308'], ['308B']]))
    expect(units.find(u => u.codes[0] === '308')!.bands.every(b => b.lines.length === 1)).toBe(true)
  })

  it('measures only the lines of the filtered empresas', () => {
    const units = analyze([...shuttle(L1, 4, A), ...shuttle(L2, 2, B)], inputs, { parentOf, branchIds: [B] })
    expect(units.map(u => u.codes)).toEqual([['308B']])
  })
})

describe('adherence — to the goal', () => {
  // the goal's bands: the line's windows cut at its peak limits (goalBandSplits)
  const goalContext = (blocks: GoalBlockInput[], inputs: GoalLineInput[]) =>
    buildGoalContext(blocks, inputs, criteria(), GOAL_PEAK_HOURS.flat())

  it('hands every adherence band inside a goal band its cut', () => {
    const inputs = [line(L1, '101', metrics(both(100)))]
    const [u] = analyze(shuttle(L1, 6), inputs)
    const ctx = goalContext(shuttle(L1, 6), inputs)
    const levers = mapAdherenceCuts(ctx, adherenceCuts([u]))
    const measured = ctx.lines[0].bands.filter(b => b.fleet > 0 && b.cycleMinutes > 0).length
    expect(levers).toHaveLength(measured)
    expect(levers.every(l => l.cut === 4)).toBe(true)
  })

  it('takes the smallest cut where a goal band holds several adherence bands', () => {
    // 204/h on 4 cars: a car comes off in the adherence's peaks (90%), none outside (80%)
    const inputs = [line(L1, '101', metrics(both(204)))]
    const [u] = analyze(shuttle(L1, 4), inputs)
    const ctx = goalContext(shuttle(L1, 4), inputs)
    const cutAt = (hour: number) => {
      const i = ctx.lines[0].bands.findIndex(b => b.from <= hour && b.to > hour)
      return mapAdherenceCuts(ctx, adherenceCuts([u])).find(l => l.bandIndex === i)?.cut ?? 0
    }
    expect(cutAt(6)).toBe(1)   // 05:30–08:00, all peak
    expect(cutAt(16)).toBe(1)  // 15:30–18:00, all peak
    expect(cutAt(5)).toBe(0)   // 04:00–05:30 holds 04:00–05:00 (no cut) and 05:00–05:30 (1)
    expect(cutAt(18.5)).toBe(0) // 18:00–24:00 holds 18:00–19:00 (1) and 19:00–24:00 (none)
  })

  it('lands a goal band on the adherence\'s target fleet, not its count of cars', () => {
    // line 309, Saturday: the adherence's 6 → 3 over a goal band of 5 took it to 2 (72′)
    const ctx = goalContext(shuttle(L1, 6), [line(L1, '101', metrics(both(100)))])
    const i = ctx.lines[0].bands.findIndex(b => b.fleet === 6)
    const smaller = { ...ctx, lines: [{ ...ctx.lines[0], bands: ctx.lines[0].bands.map((b, k) => k === i ? { ...b, fleet: 5 } : b) }] }
    const { from, to } = ctx.lines[0].bands[i]
    const lever = (cut: number, target?: number) =>
      mapAdherenceCuts(smaller, [{ lineId: L1, from, to, cut, target }]).find(l => l.bandIndex === i)?.cut ?? 0
    expect(lever(3, 3)).toBe(2)     // 5 → 3
    expect(lever(-1, 7)).toBe(-2)   // 5 → 7
    expect(lever(3)).toBe(3)        // stored before the target: the count, as it was
  })
})

describe('adherence — real frequency, intensity, the goal\'s bands', () => {
  // departures every 17 min on a 60-min cycle: 3.53 vehicles of frequency, 4 in the goal's count
  const every17: GoalBlockInput[] = [{
    id: 'b', branchId: A,
    trips: Array.from({ length: 67 }, (_, i) => 240 + i * 17).flatMap(d => [
      { lineId: L1, direction: 'OUTBOUND' as Direction, departureMinutes: d,      arrivalMinutes: d + 25 },
      { lineId: L1, direction: 'INBOUND'  as Direction, departureMinutes: d + 30, arrivalMinutes: d + 55 },
    ]),
  }]

  it('measures the plan by its real frequency, proposes whole vehicles', () => {
    const [u] = analyze(every17, [line(L1, '101', metrics(both(100)))])
    const l = bandAt(u, 10).lines[0]
    expect(l.planFleet).toBe(4)
    expect(l.fleet).toBeCloseTo(60 / 17, 1)
    expect(l.headway).toBeCloseTo(17, 0)
    // 100/h fits 2 cars at 80%: two off the goal's 4, 1.53 off the real frequency
    expect(l.proposed).toBe(2)
    expect(l.cut).toBe(2)
    expect(bandAt(u, 10).fleet - bandAt(u, 10).cutFleet).toBeCloseTo(60 / 17 - 2, 1)
  })

  it('drops a proposal that takes less than 0.3 of a car off the real frequency', () => {
    // every 28 min on a 60-min cycle: 2.14 vehicles, 3 in the goal's count; a 40-min ideal headway
    // stops at 2 cars — 0.14 off the real frequency, not worth regenerating the band
    const every28: GoalBlockInput[] = [{
      id: 'b', branchId: A,
      trips: Array.from({ length: 41 }, (_, i) => 240 + i * 28).flatMap(d => [
        { lineId: L1, direction: 'OUTBOUND' as Direction, departureMinutes: d,      arrivalMinutes: d + 25 },
        { lineId: L1, direction: 'INBOUND'  as Direction, departureMinutes: d + 30, arrivalMinutes: d + 55 },
      ]),
    }]
    const [u] = analyze(every28, [line(L1, '101', metrics(both(20)))], {}, 40)
    const l = bandAt(u, 10).lines[0]
    expect(l.planFleet).toBe(3)
    expect(l.proposed).toBeNull()
    expect(l.cut).toBe(0)
    expect(u.gainVehHours).toBe(0)
  })

  it('cuts less at a lighter intensity', () => {
    // 6 cars, 200/h: INTENSE (80% off-peak) keeps 4 cars, LIGHT (60%) keeps 5
    const inputs = [line(L1, '101', metrics(both(200)))]
    const [intense] = analyze(shuttle(L1, 6), inputs, { intensity: 'INTENSE' })
    const [light]   = analyze(shuttle(L1, 6), inputs, { intensity: 'LIGHT' })
    expect(bandAt(intense, 10).cutFleet).toBe(4)
    expect(bandAt(light, 10).cutFleet).toBe(5)
    expect(bandAt(light, 10).reference).toBe(60)
    expect(light.slackVehHours).toBeLessThan(intense.slackVehHours)
  })

  it('with its splits, the goal\'s bands are the adherence\'s and take the same cuts', () => {
    const inputs = [line(L1, '101', metrics(both(204)))]
    const [u] = analyze(shuttle(L1, 4), inputs)
    const splits = goalBandSplits({ kind: 'FLEET_REDUCE', kmWindow: { mode: 'ALL', from: null, to: null }, splits: adherenceSplits([u]) })
    const ctx = buildGoalContext(shuttle(L1, 4), inputs, criteria(), splits)
    const measured = ctx.lines[0].bands.filter(b => b.fleet > 0 && b.cycleMinutes > 0)
    expect(measured.map(b => [b.from, b.to])).toEqual(u.bands.map(b => [b.from, b.to]))
    const levers = mapAdherenceCuts(ctx, adherenceCuts([u]))
    for (const b of u.bands) {
      const i = ctx.lines[0].bands.findIndex(g => g.from === b.from)
      expect(levers.find(l => l.bandIndex === i)?.cut ?? 0).toBe(b.lines[0].cut)
    }
  })
})

describe('adherence — peaks set by the user', () => {
  it('takes its own peak windows: a Saturday with a single morning peak', () => {
    const [u] = analyze(shuttle(L1, 6), [line(L1, '101', metrics(both(100)))], { peaks: [[5, 12]] })
    expect(bandAt(u, 10).isPeak).toBe(true)
    expect(bandAt(u, 16).isPeak).toBe(false)
    expect(bandAt(u, 16).reference).toBe(80)
    // cut at its limits (and the goal's)
    expect(u.bands.some(b => b.to === 12)).toBe(true)
  })

  it('reads the peaks from the query: missing is the default, empty is none', () => {
    expect(adherenceQuerySchema.parse({}).peaks).toEqual(ADHERENCE_PEAK_HOURS)
    expect(adherenceQuerySchema.parse({ peaks: '' }).peaks).toEqual([])
    expect(adherenceQuerySchema.parse({ peaks: '5-12,16.5-18' }).peaks).toEqual([[5, 12], [16.5, 18]])
    expect(adherenceQuerySchema.safeParse({ peaks: '12-5' }).success).toBe(false)
  })
})

describe('adherence — shortage', () => {
  // 4 cars carry 320/h; 400/h is 125%
  const inputs = [line(L1, '101', metrics(both(400)))]

  it('measures the shortage and reinforces whole cars back to the reference', () => {
    const [u] = analyze(shuttle(L1, 4), inputs, { mode: 'SHORTAGE' })
    // off-peak 80%: 500 seats → 7 cars; peak 90%: 445 → 6
    expect(bandAt(u, 10).lines[0].proposed).toBe(7)
    expect(bandAt(u, 10).lines[0].cut).toBe(-3)
    expect(bandAt(u, 6).lines[0].proposed).toBe(6)
    expect(bandAt(u, 10).occupancyAfter).toBeLessThanOrEqual(80)
    expect(u.shortVehHours).toBeGreaterThan(0)
    expect(u.slackVehHours).toBe(0)
    expect(u.vehiclesChanged).toBeCloseTo(3)
    expect(u.kmChanged).toBeGreaterThan(0)
    expect(u.confidence).toBe('HIGH')
  })

  it('has nothing to suggest in the other mode', () => {
    const [u] = analyze(shuttle(L1, 4), inputs, { mode: 'EXCESS' })
    expect(u.confidence).toBeNull()
    expect(u.bands.every(b => b.lines.every(l => l.proposed == null))).toBe(true)
  })

  it('adds nothing where rounding the goal\'s fleet up already covers it', () => {
    // every 17 min: 3.53 vehicles carry 282/h; 240/h is 85% (past 80%), the goal's 4 make it 75%
    const every17: GoalBlockInput[] = [{
      id: 'b', branchId: A,
      trips: Array.from({ length: 67 }, (_, i) => 240 + i * 17).flatMap(d => [
        { lineId: L1, direction: 'OUTBOUND' as Direction, departureMinutes: d,      arrivalMinutes: d + 25 },
        { lineId: L1, direction: 'INBOUND'  as Direction, departureMinutes: d + 30, arrivalMinutes: d + 55 },
      ]),
    }]
    const [u] = analyze(every17, [line(L1, '101', metrics(both(240)))], { mode: 'SHORTAGE' })
    expect(bandAt(u, 10).shortVehHours).toBeGreaterThan(0)
    expect(bandAt(u, 10).lines[0].proposed).toBeNull()
  })

  it('hands the additions to the goal as negative cuts on its bands', () => {
    const [u] = analyze(shuttle(L1, 4), inputs, { mode: 'SHORTAGE' })
    const splits = goalBandSplits({ kind: 'FLEET_INCREASE', kmWindow: { mode: 'ALL', from: null, to: null }, splits: adherenceSplits([u]) })
    const ctx = buildGoalContext(shuttle(L1, 4), inputs, criteria(), splits)
    const levers = mapAdherenceCuts(ctx, adherenceCuts([u]))
    const i = ctx.lines[0].bands.findIndex(b => b.from <= 10 && b.to > 10)
    expect(levers.find(l => l.bandIndex === i)?.cut).toBe(-3)
  })
})
