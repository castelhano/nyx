import { describe, expect, it } from 'vitest'
import {
  integerHeadwayCycle, goalGenerationWindows, distributeDepots, buildGoalLineAdds, totalCycleMinutes, repairFragment,
  generateRounds, assignRoundsToBlocks, DEFAULT_MANEUVER_MARGIN_MINUTES,
  type GenWindow, type GoalBand,
} from '@nyx/schemas'

const win = (from: number, to: number, fleetCount = 1): GenWindow => ({
  id: `${from}`, from, to,
  outboundMinutes: 30, outboundKnown: true, outboundInterval: 5,
  inboundMinutes:  30, inboundKnown:  true, inboundInterval:  10,
  fleetCount, reservedFlow: null, reservedOverrideMinutes: null,
})
const band = (from: number, to: number, fleet: number, departures: number): GoalBand => ({
  from, to, cycleMinutes: 75, departures, serviceFrom: from * 60, serviceTo: to * 60, fleet, peak: fleet, inService: fleet, peakDemand: null, branchTrips: { A: departures },
})

describe('goal generation — whole headway', () => {
  it('moves the cycle up to the next whole headway when it is up to 5 min', () => {
    expect(integerHeadwayCycle(75, 4)).toBe(76)     // 18.75 → 19
    expect(integerHeadwayCycle(75, 5)).toBe(75)     // already 15
  })

  it('goes down up to 3 min when going up costs more than 5', () => {
    // 100 ÷ 12 = 8.33: up to 9 costs 8 min, down to 8 costs 4 — too much both ways, up anyway
    expect(integerHeadwayCycle(100, 12)).toBe(108)
    // 98 ÷ 12 = 8.17: up costs 10, down to 96 costs 2
    expect(integerHeadwayCycle(98, 12)).toBe(96)
  })

  it('keeps the plan frequency on bands without a cut and the whole fleet on cut ones', () => {
    const seed  = [win(4, 6), win(6, 9), win(9, 24)]
    const bands = [band(4, 6, 3, 5), band(6, 9, 5, 12), band(9, 24, 3, 36)]
    const { windows, changes } = goalGenerationWindows(seed, bands, new Map([[1, 1]]))
    expect(windows[0].fleetCount).toBeCloseTo(75 * 5 / 120)
    expect(windows[1].fleetCount).toBe(4)
    expect(totalCycleMinutes(windows[1])).toBe(76)          // 75 ÷ 4 → 19 min headway
    expect(windows[1].outboundMinutes).toBe(30)              // travel times untouched
    expect(changes).toEqual([{ from: 6, to: 9, fleetBefore: 5, fleetAfter: 4, cycleBefore: 75, cycleAfter: 76 }])
  })
})

describe('goal generation — depots and diff', () => {
  it('spreads the blocks over the depots as the line used them', () => {
    expect(distributeDepots(5, [{ depotId: 'g1', count: 6 }, { depotId: 'g2', count: 2 }])).toEqual(['g1', 'g1', 'g1', 'g1', 'g2'])
    expect(distributeDepots(2, [])).toEqual([null, null])
  })

  it('builds one new block per generated block, with access, return and its depot and empresa', () => {
    const seed = [win(5, 8, 2)]
    const { rounds } = generateRounds(seed, 300, 420, 'OUTBOUND', 'INBOUND')
    const blocks = assignRoundsToBlocks(rounds, DEFAULT_MANEUVER_MARGIN_MINUTES)
    expect(blocks.length).toBeGreaterThan(0)

    const routes = {
      OUTBOUND: { routeId: 'r-out', originLocalityId: 'A', destinationLocalityId: 'B', homeDepotId: null },
      INBOUND:  { routeId: 'r-in',  originLocalityId: 'B', destinationLocalityId: 'A', homeDepotId: null },
    }
    const built = buildGoalLineAdds({
      blocks, routes,
      blockDepots: blocks.map(() => 'G'), blockBranches: blocks.map(() => 'br1'),
      localityName: id => id,
      travel: (from, to) => (from === 'G' || to === 'G' ? 7 : undefined),
      standMinutes: 120, standAllowed: () => false, intervalType: null, depotIds: ['G'],
    })
    const trips = built.adds.filter(a => a._kind === 'trip')
    expect(trips.length).toBe(built.trips)
    // each block opens with a 'new' trip carrying the access; the rest point at it
    const opening = trips.filter(t => t.blockId === 'new')
    expect(opening.length).toBe(blocks.length)
    expect(opening.every(t => t._kind === 'trip' && t.access?.localityId === 'G')).toBe(true)
    expect(built.blockUpdates).toEqual(opening.map(t => ({ id: `pending:${t._tempId}`, depotId: 'G', branchId: 'br1' })))
  })
})

describe('goal generation — blocks of other lines', () => {
  const trip = (id: string, dep: number, arr: number, from: string, to: string, removed = false) =>
    ({ blockTripId: id, departureMinutes: dep, arrivalMinutes: arr, originLocalityId: from, destinationLocalityId: to, removed })
  const base = { blockId: 'b', depotId: 'G', travel: () => 10, localityName: (id: string) => id }
  const kinds = (r: ReturnType<typeof repairFragment>) => r.adds.map(a => (a._kind === 'deadrun' ? `${a.type ?? 'DISPLACEMENT'}:${a.blockTripId ?? ''}` : a._kind))

  it('gives a pull-out its return back when it hung on a removed trip (A22C then 410)', () => {
    const r = repairFragment({
      ...base,
      trips: [trip('a22c', 315, 330, 'S', 'T'), trip('410', 335, 400, 'T', 'U', true), trip('302', 660, 715, 'V', 'W')],
      deadruns: [
        { id: 'acc1', type: 'ACCESS', departureMinutes: 293 },
        { id: 'ret1', type: 'RETURN', departureMinutes: 401 },
        { id: 'acc2', type: 'ACCESS', departureMinutes: 642 },
        { id: 'ret2', type: 'RETURN', departureMinutes: 716 },
      ],
      intervals: [],
    })
    expect(kinds(r)).toEqual(['RETURN:a22c'])
  })

  it('drops a move that led to a removed trip and closes the block on the trip left', () => {
    const r = repairFragment({
      ...base,
      trips: [trip('f01', 840, 880, 'A', 'B'), trip('313', 905, 960, 'C', 'D', true)],
      deadruns: [
        { id: 'acc', type: 'ACCESS', departureMinutes: 808 },
        { id: 'mv',  type: 'DISPLACEMENT', departureMinutes: 881 },
        { id: 'ret', type: 'RETURN', departureMinutes: 961 },
      ],
      intervals: [],
    })
    expect(r.deadrunDeletes).toEqual(['mv'])
    expect(kinds(r)).toEqual(['RETURN:f01'])
  })

  it('keeps an access that still has its trip — no second one', () => {
    const r = repairFragment({
      ...base,
      trips: [trip('313', 400, 460, 'A', 'B', true), trip('206', 978, 1039, 'C', 'D')],
      deadruns: [
        { id: 'acc1', type: 'ACCESS', departureMinutes: 380 },
        { id: 'ret1', type: 'RETURN', departureMinutes: 461 },
        { id: 'acc2', type: 'ACCESS', departureMinutes: 969 },
        { id: 'ret2', type: 'RETURN', departureMinutes: 1040 },
      ],
      intervals: [],
    })
    expect(r.adds).toEqual([])
  })
})
