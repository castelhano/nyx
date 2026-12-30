import { describe, expect, it } from 'vitest'
import { serviceHours, toSupplyFigures, type HourlySeries } from './line-report.supply'

const hours = (...on: number[]) => Array.from({ length: 24 }, (_, h) => on.includes(h))

describe('serviceHours', () => {
  it('cuts the hours before and after the service', () => {
    expect(serviceHours(hours(5, 6, 9, 10), 300)).toEqual([5, 6, 7, 8, 9, 10])
  })

  it('keeps trips past midnight at the end of the day', () => {
    expect(serviceHours(hours(5, 12, 18, 23, 0), 300)).toEqual([...Array.from({ length: 19 }, (_, i) => i + 5), 0])
  })

  it('starts at the first trip, whatever the quiet stretch at midday', () => {
    expect(serviceHours(hours(5, 6, 16, 23), 330)[0]).toBe(5)
    expect(serviceHours(hours(0, 2, 12), 30)[0]).toBe(0)
  })

  it('handles a line without service and one running a single hour', () => {
    expect(serviceHours(hours(), 300)).toEqual([])
    expect(serviceHours(hours(7), 420)).toEqual([7])
  })
})

describe('toSupplyFigures', () => {
  const day = (figures: Record<number, [demand: number, supply: number]>) =>
    Array.from({ length: 24 }, (_, hour) => ({ hour, demand: figures[hour]?.[0] ?? 0, supply: figures[hour]?.[1] ?? 0 }))

  it('tells a full hour from one without trips, by direction', () => {
    const outbound = day({ 5: [100, 80], 6: [40, 80], 7: [10, 0] })
    const inbound  = day({ 6: [0, 80], 7: [20, 80] })
    const figures = toSupplyFigures({
      hours:       outbound.map((h, i) => ({ ...h, demand: h.demand + inbound[i].demand, supply: h.supply + inbound[i].supply })),
      byDirection: [{ direction: 'OUTBOUND', hours: outbound }, { direction: 'INBOUND', hours: inbound }],
      demandFrom:  null,
      kpis:        { totalDailyDemand: 170, totalDailySupply: 320, avgCapacity: 80, renewalIndex: 0 },
    } as unknown as HourlySeries, 300)
    expect(figures).toMatchObject({ fullHours: 1, uncoveredHours: 1, occupancy: 170 / 320 })
    expect(figures.directions.map(d => d.hours.map(h => h.hour))).toEqual([[5, 6, 7], [5, 6, 7]])
  })
})
