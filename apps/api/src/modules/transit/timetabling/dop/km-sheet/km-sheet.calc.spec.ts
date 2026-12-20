import { describe, expect, it } from 'vitest'
import { kmSheetCells, lineWorkMinutes, mostCommonDay, type KmSheetLineDay } from './km-sheet.calc'

const line = (lineId: string, o: Partial<KmSheetLineDay> = {}): KmSheetLineDay =>
  ({ lineId, code: lineId, isSpecial: false, trips: 81, kmProdutiva: 1000, kmOciosa: 90, fleet: 4, minutes: 600, ...o })

describe('kmSheetCells', () => {
  it('the product of the cells is the km of the plan, whatever the lines', () => {
    const lines = [
      line('a'), line('b', { trips: 7, kmProdutiva: 133.37, kmOciosa: 11.1, fleet: 1 }),
      line('night', { fleet: 0, kmOciosa: 9.5 }), line('charter', { fleet: 0, isSpecial: true, kmOciosa: 411 }),
    ]
    const cells = [...kmSheetCells(lines).values()]
    const prod  = cells.reduce((s, c) => s + (c.direct?.kmProdutiva ?? c.trips * (c.extProdutiva ?? 0)), 0)
    const idle  = cells.reduce((s, c) => s + (c.direct?.kmOciosa ?? c.fleet * (c.extOciosa ?? 0)), 0)
    expect(prod).toBeCloseTo(lines.reduce((s, l) => s + l.kmProdutiva, 0), 8)
    expect(idle).toBeCloseTo(lines.reduce((s, l) => s + l.kmOciosa, 0), 8)
  })
  it('counts round trips, and types in only the special line without a vehicle', () => {
    const cells = kmSheetCells([line('a'), line('night', { fleet: 0 }), line('x', { fleet: 0, isSpecial: true }), line('y', { isSpecial: true })])
    expect(cells.get('a')!.trips).toBe(40.5)
    expect([...cells].filter(([, c]) => c.direct).map(([id]) => id)).toEqual(['x'])
    expect(cells.get('night')!.extOciosa).toBeNull()
  })
  it('with no vehicle to spread over, the idle km is typed in', () => {
    expect(kmSheetCells([line('night', { fleet: 0 })]).get('night')!.direct).toEqual({ kmProdutiva: 1000, kmOciosa: 90 })
  })
})

describe('lineWorkMinutes', () => {
  const t = (lineId: string, departureMinutes: number, arrivalMinutes: number) => ({ lineId, departureMinutes, arrivalMinutes })
  it('counts the layover on the same line, not across lines', () => {
    const m = lineWorkMinutes([{ trips: [t('a', 0, 50), t('a', 60, 100), t('b', 110, 150)], deadruns: [], intervals: [] }])
    expect([m.get('a'), m.get('b')]).toEqual([100, 40])
  })
  it('a pause or a return to the depot takes the whole gap out; a displacement does not', () => {
    const trips = [t('a', 0, 50), t('a', 100, 150)]
    const gap   = { departureMinutes: 55, arrivalMinutes: 80 }
    expect(lineWorkMinutes([{ trips, deadruns: [], intervals: [gap] }]).get('a')).toBe(100)
    expect(lineWorkMinutes([{ trips, deadruns: [{ type: 'RETURN', ...gap }], intervals: [] }]).get('a')).toBe(100)
    expect(lineWorkMinutes([{ trips, deadruns: [{ type: 'DISPLACEMENT', ...gap }], intervals: [] }]).get('a')).toBe(150)
  })
})

it('mostCommonDay: the plans most days share, ties to the latest', () => {
  const d = (n: number, signature: string) => ({ n, signature })
  expect(mostCommonDay([d(1, 'x'), d(2, 'x'), d(3, 'y')])!.signature).toBe('x')
  expect(mostCommonDay([d(1, 'x'), d(2, 'y')])!.signature).toBe('y')
  expect(mostCommonDay([])).toBeNull()
})
