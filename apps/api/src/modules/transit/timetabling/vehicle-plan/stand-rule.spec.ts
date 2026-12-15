import { describe, expect, it } from 'vitest'
import { standDecision, validateBlock, type StandRule } from '@nyx/schemas'

// DET: waits with the crew; MAT: turns right around; CPA: the vehicle may be left
const rule: StandRule = {
  maxMinutes: 10, longMinutes: 60,
  allowed:      (_r, l) => l === 'DET' || l === 'CPA',
  leaveAllowed: (_r, l) => l === 'CPA' || l === 'G',
}
const at = (localityId: string) => ({ routeId: 'r', localityId })
const decide = (wait: number, from: string, to = from) => standDecision(rule, wait, at(from), at(to))

describe('standDecision', () => {
  it('a stand point waits with the crew below the interval min, then returns', () => {
    expect(decide(30, 'DET')).toBe('WAIT')
    expect(decide(59, 'DET')).toBe('WAIT')
    expect(decide(60, 'DET')).toBe('RETURN')
  })
  it('elsewhere only up to the longest wait', () => {
    expect(decide(10, 'MAT')).toBe('WAIT')
    expect(decide(11, 'MAT')).toBe('RETURN')
  })
  it('an interval goes where either end lets the vehicle be left, depots included', () => {
    expect(decide(90, 'CPA')).toBe('INTERVAL')
    expect(decide(90, 'DET', 'CPA')).toBe('INTERVAL')
    expect(decide(90, 'G')).toBe('INTERVAL')
  })
  it('without an interval min there is no long limit', () => {
    expect(standDecision({ ...rule, longMinutes: null }, 90, at('DET'), at('DET'))).toBe('INTERVAL')
  })
})

describe('validateBlock — STAND_UNATTENDED', () => {
  const codes = (wait: number, travel: number, place = 'DET', bundleId: string | null = null) => validateBlock({
    depotId: 'G', branchId: 'b', maxStandMinutes: 600, stand: rule, travelMinutes: () => travel,
    trips: [
      { departureMinutes: 300, arrivalMinutes: 340, originLocalityId: 'G', destinationLocalityId: place, routeId: 'r', bundleId },
      { departureMinutes: 340 + wait, arrivalMinutes: 380 + wait, originLocalityId: place, destinationLocalityId: 'G', routeId: 'r', bundleId },
    ],
    deadruns: [], intervals: [{ departureMinutes: 340, arrivalMinutes: 340 + wait }],
  }).map(i => i.code)

  it('flags a long stop the vehicle had time to take to the depot, interval or not', () => {
    expect(codes(90, 20)).toEqual(['STAND_UNATTENDED'])
  })
  it('says nothing when the round trip does not fit, the stop is short, may be left, or is inside a group', () => {
    expect(codes(90, 45)).toEqual([])
    expect(codes(30, 5)).toEqual([])
    expect(codes(90, 20, 'CPA')).toEqual([])
    expect(codes(90, 20, 'DET', 'g')).toEqual([])
  })
})
