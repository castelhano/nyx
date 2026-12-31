import { describe, expect, it } from 'vitest'
import { buildTimetableSheet, dayTypeTitle, type SheetTrip } from './timetable-sheet'

const trip = (departureMinutes: number, over: Partial<SheetTrip> = {}): SheetTrip => ({
  lineId: 'base', direction: 'OUTBOUND', departureMinutes, originId: 'T', origin: 'Terminal', destinationId: 'C',
  routeId: 'r1', routeName: 'IDA', stopPattern: 'LOCAL', markings: null, ...over,
})
const family = [{ id: 'base', code: '308', name: 'Centro' }, { id: 'child', code: '308B', name: 'Alencastro' }]
const origin = { OUTBOUND: 'T', INBOUND: 'C' }
const sheet  = (...days: SheetTrip[][]) => buildTimetableSheet(family, origin, days.map((trips, i) => ({ title: `D${i}`, note: null, trips })))

describe('buildTimetableSheet', () => {
  it('lists the departures in order, past midnight at the end and buses leaving together once', () => {
    const { days, legend } = sheet([trip(1450), trip(300), trip(300)])
    expect(days[0].directions).toEqual([{ direction: 'OUTBOUND', origin: 'Terminal', departures: [{ minutes: 300, notes: [] }, { minutes: 1450, notes: [] }] }])
    expect(legend).toEqual([])
  })

  it('keeps one letter per note across the day types', () => {
    const markings = [{ legendText: 'Atende o bairro' }]
    const { days, legend } = sheet([trip(300, { lineId: 'child', routeId: 'c1' }), trip(310, { markings })], [trip(400, { markings })])
    expect(legend).toEqual([{ key: 'A', text: '308B – Alencastro' }, { key: 'B', text: 'Atende o bairro' }])
    expect(days[1].directions[0].departures[0].notes).toEqual(['B'])
  })

  it('prints a variant on the side its bus is caught', () => {
    const variant = { lineId: 'child', routeId: 'c1' }
    const { days } = sheet([
      trip(300, { ...variant, direction: 'INBOUND', originId: 'T', destinationId: 'X' }),
      trip(310, { ...variant, originId: 'X', destinationId: 'T' }),
    ])
    expect(days[0].directions.map(d => [d.direction, d.departures[0].minutes])).toEqual([['OUTBOUND', 300], ['INBOUND', 310]])
  })

  it('tells several routes apart on every day type, and has no directions when the line does not run', () => {
    const { days, legend } = sheet([trip(300), trip(310, { routeId: 'r2', routeName: 'BAIRRO' })], [trip(300)], [])
    expect(legend.map(n => n.text)).toEqual(['IDA', 'BAIRRO'])
    expect(days[1].directions[0].departures[0].notes).toEqual(['A'])
    expect(days[2].directions).toEqual([])
  })
})

describe('dayTypeTitle', () => {
  const util = { name: 'UTIL', pattern: { type: 'weekdays' as const, days: [1, 2, 3, 4, 5] } }

  it('names the day the way the passenger does', () => {
    expect(dayTypeTitle(util)).toBe('Dias úteis')
    expect(dayTypeTitle({ name: 'SABADO', pattern: { type: 'weekdays', days: [6] } })).toBe('Sábado')
    expect(dayTypeTitle({ name: 'FERIAS', pattern: null }, util)).toBe('Dias úteis (férias)')
    expect(dayTypeTitle({ name: 'ESPECIAL', pattern: null })).toBe('Especial')
  })
})
