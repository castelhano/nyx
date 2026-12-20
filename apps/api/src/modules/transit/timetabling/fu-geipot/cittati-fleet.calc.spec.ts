import { describe, expect, it } from 'vitest'
import { timetableCars, type TimetableTrip } from './cittati-fleet.calc'

const trip = (line: string, slot: string, vehicle: string, start: number, end: number): TimetableTrip => ({ line, slot, vehicle, start, end })
const spans = (trips: TimetableTrip[]) => timetableCars(trips).cars.map(c => c.spans.map(s => s.span))

describe('timetableCars', () => {
  it('the letters of a table are one vehicle, with the depot run at both ends', () => {
    const { cars } = timetableCars([trip('301', '01A', '10', 300, 400), trip('301', '01C', '11', 420, 500)])
    expect(cars).toEqual([{ label: '1', spans: [{ span: [285, 515], lines: ['301'], table: '01A / 01C' }] }])
  })
  it('a gap over two hours is the vehicle at the depot', () => {
    expect(spans([trip('301', '01A', '', 300, 400), trip('301', '01A', '', 520, 600)])).toEqual([[[285, 615]]])
    expect(spans([trip('301', '01A', '', 300, 400), trip('301', '01A', '', 521, 600)])).toEqual([[[285, 415], [506, 615]]])
  })
  it('a vehicle on tables of two lines is one, unless they run at the same time', () => {
    const a = trip('308', '09A', '1130', 444, 769), b = trip('C01', '04A', '1130', 380, 425)
    expect(timetableCars([a, b]).cars.map(c => c.spans.map(s => [s.lines, s.table]))).toEqual([[[['C01', '308'], 'C01-04A / 308-09A']]])
    expect(spans([a, { ...b, end: 450 }])).toHaveLength(2)
  })
  it('tables without a vehicle are not joined', () => {
    expect(spans([trip('301', '1', '', 300, 400), trip('302', '1', '', 420, 500)])).toHaveLength(2)
  })
  it('trips of a table at the same time take another vehicle, and are reported', () => {
    const { cars, overlaps } = timetableCars([
      trip('308', '01A', '7', 633, 718), trip('308', '01C', '8', 680, 765), trip('308', '01A', '7', 718, 788), trip('308', '01C', '8', 765, 855),
    ])
    expect(overlaps).toBe(1)
    expect(cars.map(c => c.spans[0].span)).toEqual([[618, 803], [665, 870]])
  })
  it('the night service has a table of its own', () => {
    expect(timetableCars([trip('031', 'NOT', '', 0, 30), trip('031', '01A', '', 300, 330)]).cars).toHaveLength(2)
  })
})
