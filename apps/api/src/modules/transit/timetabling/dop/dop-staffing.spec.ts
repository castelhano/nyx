import { describe, expect, it } from 'vitest'
import { regimeOn, requiredCrew } from './dop-staffing'

const week = (u: number, s: number, d: number) => [u, u, u, u, u, s, d]

describe('requiredCrew', () => {
  it('6x1: the larger of the weekday and the weekend', () => {
    expect(requiredCrew(week(186, 103, 79), 6)).toBe(186)
    expect(requiredCrew(week(171, 103, 79), 6)).toBe(182)
  })
  it('5x2: the week spread over five days each', () => {
    expect(requiredCrew(week(186, 103, 79), 5)).toBe(223)
    expect(requiredCrew(week(171, 103, 79), 5)).toBe(208)
  })
  it('no duties, no crew', () => expect(requiredCrew(week(0, 0, 0), 6)).toBe(0))
})

describe('regimeOn', () => {
  const regimes = [{ from: '2026-12', workDays: 5, absencePct: 6 }, { from: '2026-10', workDays: 6, absencePct: 4 }]
  it('takes the latest one already started', () => {
    expect(regimeOn(regimes, '2026-11')).toMatchObject({ workDays: 6, absencePct: 4 })
    expect(regimeOn(regimes, '2027-01')).toMatchObject({ workDays: 5, absencePct: 6 })
  })
  it('before the first, or with none: 6x1 without absences', () => {
    expect(regimeOn(regimes, '2026-09')).toEqual({ workDays: 6, absencePct: 0 })
    expect(regimeOn([], '2026-12')).toEqual({ workDays: 6, absencePct: 0 })
  })
})
