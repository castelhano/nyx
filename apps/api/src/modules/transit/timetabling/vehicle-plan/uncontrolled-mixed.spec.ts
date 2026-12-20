import { describe, expect, it } from 'vitest'
import { validateBlock } from '@nyx/schemas'

describe('validateBlock — UNCONTROLLED_MIXED', () => {
  const trip = (at: number, lineId: string) => ({ departureMinutes: at, arrivalMinutes: at + 30, originLocalityId: 'G', destinationLocalityId: 'G', lineId })
  const issues = (branchId: string | null, lines: string[]) => validateBlock({
    depotId: 'G', branchId, maxStandMinutes: null, uncontrolledBranchIds: ['other'],
    trips: lines.map((l, i) => trip(300 + i * 60, l)), deadruns: [], intervals: [],
  }).filter(i => i.code === 'UNCONTROLLED_MIXED')

  it('flags an uncontrolled company vehicle at its first trip of another line', () => {
    expect(issues('other', ['409', '409', '410', '409'])).toEqual([{ code: 'UNCONTROLLED_MIXED', minutes: 420 }])
  })
  it('says nothing for a single line, nor for our own vehicles', () => {
    expect(issues('other', ['409', '409'])).toEqual([])
    expect(issues('ours', ['409', '410'])).toEqual([])
    expect(issues(null, ['409', '410'])).toEqual([])
  })
})
