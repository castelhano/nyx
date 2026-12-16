import { describe, expect, it } from 'vitest'
import { findPlanGaps, periodDates } from './dop-resolution'

const U = { id: 'U', name: 'UTIL' }, F = { id: 'F', name: 'FERIAS' }
const lines = [{ id: 'l1', code: '101' }, { id: 'l2', code: '102' }]
const dates = periodDates(new Date(2026, 11, 10), new Date(2026, 11, 16))
// Férias from the 14th on
const resolve = (d: Date) => (d.getDate() >= 14 ? F : U)
const line = (lineId: string, branch = 'b1') => ({ lineId, summary: { byBranch: [{ branchId: branch }] } })
const plan = (dayTypeId: string, baseDayTypeId: string | null, from: string, planLines: ReturnType<typeof line>[]) =>
  ({ dayTypeId, baseDayTypeId, validFrom: new Date(`${from}T00:00:00Z`), validTo: null, lines: planLines })
const util = plan('U', null, '2026-10-01', [line('l1'), line('l2', 'b2')])

describe('findPlanGaps', () => {
  it('reports the days of a day type with no plan in force, once per day', () => {
    expect(findPlanGaps([util], lines, dates, resolve)).toEqual({
      noPlan: [{ dayTypeId: 'F', dayTypeName: 'FERIAS', days: 3, from: '2026-12-14', to: '2026-12-16' }], leftOut: [],
    })
  })
  it('only the days before the plan starts', () => {
    const gaps = findPlanGaps([util, plan('F', 'U', '2026-12-16', [line('l1'), line('l2')])], lines, dates, resolve)
    expect(gaps.noPlan.map(g => [g.days, g.from, g.to])).toEqual([[2, '2026-12-14', '2026-12-15']])
  })
  it('a special plan without a line the base one runs — of the operator asked for', () => {
    const plans = [util, plan('F', 'U', '2026-12-14', [line('l1')])]
    expect(findPlanGaps(plans, lines, dates, resolve)).toEqual({ noPlan: [], leftOut: [{ dayTypeId: 'F', dayTypeName: 'FERIAS', lineCodes: ['102'] }] })
    expect(findPlanGaps(plans, lines, dates, resolve, 'b1').leftOut).toEqual([])
  })
  it('a conventional plan that just has fewer lines is not a gap', () => {
    expect(findPlanGaps([plan('U', null, '2026-10-01', [line('l1')])], lines, dates.slice(0, 3), resolve)).toEqual({ noPlan: [], leftOut: [] })
  })
})
