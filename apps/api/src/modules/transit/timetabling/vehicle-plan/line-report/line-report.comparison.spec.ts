import { describe, expect, it } from 'vitest'
import { compareLines } from './line-report.comparison'
import { buildDepartureTables } from './line-report.trips'
import type { LineFigures, LineReportData } from './line-report.data'

function line(code: string, departures: number[], hours: number[], over: Partial<LineFigures> = {}): LineFigures {
  return {
    code, name: code, approvalRef: null, osoPending: false, fleet: 2, vehicles: [{ type: 'Convencional', fleet: 2 }], km: departures.length * 10, oneWay: false, occupancy: 0.5, avgSpeed: null,
    directions: [{ direction: 'OUTBOUND', origin: 'A', destination: 'B', extensionKm: 10, trips: departures.length, first: departures[0], last: departures.at(-1)!, minMinutes: 50, maxMinutes: 50, km: 0 }],
    bands: [],
    supply: {
      kpis: null, occupancy: null, fullHours: 0, uncoveredHours: 0, avgCapacity: 80, renewalIndex: 0, demandFrom: null,
      directions: [{ direction: 'OUTBOUND', hours: hours.map(hour => ({ hour, demand: 30, supply: 80 })) }],
    },
    departures: buildDepartureTables(departures.map(d => ({
      direction: 'OUTBOUND', departureMinutes: d, arrivalMinutes: d + 50, origin: 'A', routeId: 'r', routeName: 'IDA', stopPattern: 'LOCAL', markings: null,
    }))),
    ...over,
  }
}
const plan = (...lines: LineFigures[]) => ({ lines }) as LineReportData

describe('compareLines', () => {
  it('puts both sides of each indicator together', () => {
    const [c] = compareLines(plan(line('309', [300, 330, 360], [5, 6])), plan(line('309', [315, 375], [5, 6], { fleet: 1 })))
    const by = Object.fromEntries(c.indicators.map(i => [i.label, [i.current, i.proposed]]))
    expect(c.unchanged).toBe(false)
    expect(by).toMatchObject({ Frota: [2, 1], 'Viagens/dia': [3, 2], 'Maior intervalo (min)': [30, 60], 'Primeira partida': [300, 315], 'Última partida': [360, 375] })
  })

  it('tells the lines that stay the same, are new or stop running', () => {
    const same = () => line('308', [300], [5])
    const all  = compareLines(plan(same(), line('308A', [300], [5])), plan(same(), line('308B', [300], [5])))
    expect(all.map(c => [c.code, c.unchanged, c.current !== null, c.proposed !== null])).toEqual([
      ['308', true, true, true], ['308B', false, false, true], ['308A', false, true, false],
    ])
    expect(all[1].indicators[0]).toMatchObject({ current: null, proposed: 2 })
  })

  it('is not fooled by the decimals of the km, and tells when only the cars changed', () => {
    const [noise] = compareLines(plan(line('1', [300], [5], { km: 303.22 })), plan(line('1', [300], [5], { km: 303.2200000000001 })))
    expect(noise.unchanged).toBe(true)
    const [cars] = compareLines(plan(line('1', [300], [5])), plan(line('1', [300], [5], { fleet: 3, vehicles: [{ type: 'Convencional', fleet: 3 }] })))
    expect(cars).toMatchObject({ unchanged: false, sameSupply: true })
  })

  it('lines the hours of both sides up, midnight at the end', () => {
    const [c] = compareLines(plan(line('1', [300], [5, 6])), plan(line('1', [420], [7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 0])))
    const { hours } = c.supply[0]
    expect(hours.map(h => h.hour)).toEqual([...Array.from({ length: 19 }, (_, i) => i + 5), 0])
    expect(hours[0]).toMatchObject({ current: 80, proposed: 0, demand: 30 })
    expect(hours.at(-1)).toMatchObject({ current: 0, proposed: 80 })
  })
})
