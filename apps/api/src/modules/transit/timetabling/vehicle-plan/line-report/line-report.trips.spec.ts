import { describe, expect, it } from 'vitest'
import { buildDepartureTables, splitColumns, type ScheduledTrip } from './line-report.trips'

const trip = (departureMinutes: number, over: Partial<ScheduledTrip> = {}): ScheduledTrip => ({
  direction: 'OUTBOUND', departureMinutes, arrivalMinutes: departureMinutes + 50, origin: 'Terminal', routeId: 'r1', routeName: 'IDA',
  stopPattern: 'LOCAL', markings: null, ...over,
})

describe('buildDepartureTables', () => {
  it('sorts each direction and keeps trips past midnight at the end', () => {
    const { directions, notes } = buildDepartureTables([trip(1450), trip(300), trip(331), trip(360, { direction: 'INBOUND' })])
    expect(directions.map(d => d.direction)).toEqual(['OUTBOUND', 'INBOUND'])
    expect(directions[0].departures.map(d => [d.departure, d.interval])).toEqual([[300, null], [331, 31], [1450, 1119]])
    expect(directions[0]).toMatchObject({ origin: 'Terminal', minInterval: 31, maxInterval: 1119 })
    expect(directions[1]).toMatchObject({ minInterval: null, maxInterval: null })
    expect(notes).toEqual([])
  })

  it('gives the same letter to the same note in both directions', () => {
    const markings = [{ legendText: 'Atende ao Tropical Ville' }]
    const { directions, notes } = buildDepartureTables([trip(300, { markings }), trip(330, { stopPattern: 'EXPRESS' }), trip(400, { direction: 'INBOUND', markings })])
    expect(notes).toEqual([{ key: 'A', text: 'Atende ao Tropical Ville' }, { key: 'B', text: 'Expressa' }])
    expect(directions.map(d => d.departures.map(x => x.notes))).toEqual([[['A'], ['B']], [['A']]])
  })

  it('tells the routes apart and counts the interval per terminal', () => {
    const { directions, notes } = buildDepartureTables([
      trip(300), trip(310, { routeId: 'r2', routeName: 'BARREIRO', origin: 'Barreiro' }), trip(340),
    ])
    expect(notes.map(n => n.text)).toEqual(['IDA', 'BARREIRO'])
    expect(directions[0].origin).toBeNull()
    expect(directions[0].departures.map(d => d.interval)).toEqual([null, null, 40])
  })

  it('goes on after Z', () => {
    const { notes } = buildDepartureTables(Array.from({ length: 28 }, (_, i) => trip(300 + i, { routeId: `r${i}`, routeName: `R${i}` })))
    expect(notes.slice(25).map(n => n.key)).toEqual(['Z', 'AA', 'AB'])
  })
})

describe('splitColumns', () => {
  it('fills down before going across', () => {
    expect(splitColumns([1, 2, 3, 4, 5], 2)).toEqual([[1, 2, 3], [4, 5]])
    expect(splitColumns([1], 2)).toEqual([[1], []])
  })
})
