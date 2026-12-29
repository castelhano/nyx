import { describe, expect, it } from 'vitest'
import type { DayOffData } from '../../../integrations/globus/globus-day-off.source'
import { attendanceUntil, buildPlan, daysOf, pendingOf } from './day-off-plan.calc'

const person = { code: '1', branchName: 'RC', fullName: 'A', shiftCode: '1P', sequence: 55, hireDate: '2020-01-01' }
const att = (day: string, x: object) => ({ code: '1', day, plannedWork: false, recorded: true, worked: false, givenOff: false, ...x })
const plan = (data: Partial<DayOffData>, holidays: string[] = []) =>
  buildPlan({ people: [person], daysOff: [], absences: [], attendance: [], ...data }, daysOf('2027-01-01', '2027-01-10'),
    { from: '2027-01-01', to: '2027-01-10' }, new Map([['RC', new Set(holidays)]]))[0]

describe('buildPlan', () => {
  it('gives each kind of day off its letter', () => {
    expect(plan({ daysOff: [
      { code: '1', day: '2027-01-01', kind: 'HOLIDAY' }, { code: '1', day: '2027-01-03', kind: 'BASE' }, { code: '1', day: '2027-01-05', kind: 'ENTERED' },
    ] }).codes).toEqual({ '2027-01-01': 'H', '2027-01-03': 'E', '2027-01-05': 'F' })
  })

  it('puts absences over the days off, both ends included', () => {
    const p = plan({
      daysOff:  [{ code: '1', day: '2027-01-03', kind: 'BASE' }],
      absences: [{ code: '1', kind: 'VACATION', start: '2026-12-20', end: '2027-01-03', expectedReturn: null }],
    })
    expect(p.codes).toEqual({ '2027-01-01': 'V', '2027-01-02': 'V', '2027-01-03': 'V' })
    expect(p.note).toBe('Férias 20/12 a 03/01')
  })

  it('tells a worked day off from one given in the attendance', () => {
    expect(plan({
      daysOff:    [{ code: '1', day: '2027-01-03', kind: 'BASE' }],
      attendance: [att('2027-01-03', { worked: true }), att('2027-01-06', { givenOff: true }), att('2027-01-07', { worked: true })],
    }).codes).toEqual({ '2027-01-03': 'T', '2027-01-06': 'D' })
  })

  it('leaves out of the scenarios a day a holiday already keeps from counting, but not a base one', () => {
    const worked = (kind: 'BASE' | 'ENTERED') => plan({ daysOff: [{ code: '1', day: '2027-01-02', kind }], attendance: [att('2027-01-02', { worked: true })] }, ['2027-01-02']).codes
    expect(worked('ENTERED')).toEqual({ '2027-01-02': 'F' })
    expect(worked('BASE')).toEqual({ '2027-01-02': 'T' })
  })
})

describe('attendanceUntil', () => {
  const days = daysOf('2027-01-01', '2027-01-03')
  it('stops at the first day with planned work missing', () => {
    const rows = [att(days[0], { plannedWork: true }), att(days[1], { plannedWork: true, recorded: false }), att(days[2], { plannedWork: true })]
    expect(attendanceUntil(rows, [], days)).toBe(days[0])
    expect(attendanceUntil([], [], days)).toBeNull()
  })
  it('does not count as missing a day off given after the plan', () => {
    const rows = [att(days[0], { plannedWork: true }), att(days[0], { code: '2', plannedWork: true, recorded: false })]
    expect(attendanceUntil(rows, [{ code: '2', day: days[0], kind: 'ENTERED' }], days)).toBe(days[0])
  })
})

describe('pendingOf', () => {
  const days = daysOf('2027-01-01', '2027-01-10')
  it('counts the roster, not the extra day off nor one entered on a holiday', () => {
    const p = plan({ daysOff: [
      { code: '1', day: '2027-01-01', kind: 'HOLIDAY' }, { code: '1', day: '2027-01-03', kind: 'BASE' }, { code: '1', day: '2027-01-05', kind: 'ENTERED' },
    ] })
    expect(pendingOf(p, days, () => false)).toBe(1)
    expect(pendingOf(p, days, d => d === '2027-01-05')).toBe(2)
  })

  it('owes nothing to who is away the whole period', () => {
    expect(pendingOf(plan({ absences: [{ code: '1', kind: 'LEAVE', start: '2026-12-01', end: null, expectedReturn: null }] }), days, () => false)).toBe(0)
  })
})
