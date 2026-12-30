import type { VehiclePlanService } from '../vehicle-plan.service'
import type { BandDirection } from './line-bands'

// Supply x demand of a line, hour by hour — the figures of the modal's "Oferta · Demanda" tab
// (VehiclePlanService.getLineHourlySeries), cut to the hours the line runs or has demand in.

export type HourlySeries = Awaited<ReturnType<VehiclePlanService['getLineHourlySeries']>>

export interface HourFigures {
  hour:   number
  demand: number
  supply: number
}

export interface SupplyFigures {
  // null: the line has no demand recorded for the day type
  kpis:          HourlySeries['kpis'] | null
  // demand over supply; null without either
  occupancy:     number | null
  // hours, in some direction, with more demand than places, and with demand but no trip
  fullHours:     number
  uncoveredHours: number
  avgCapacity:   number
  renewalIndex:  number
  demandFrom:    string | null
  directions:    { direction: BandDirection; hours: HourFigures[] }[]
}

// from 3h on, trips past midnight closing the day — unless the line itself starts before that
export function serviceHours(active: boolean[], firstDeparture: number): number[] {
  const start = Math.min(3, Math.floor(firstDeparture / 60))
  const day   = Array.from({ length: 24 }, (_, i) => (start + i) % 24)
  const runs  = day.flatMap((hour, i) => (active[hour] ? [i] : []))
  return runs.length ? day.slice(runs[0], runs.at(-1)! + 1) : []
}

export function toSupplyFigures(series: HourlySeries, firstDeparture: number): SupplyFigures {
  // every direction on the same hours, so the charts line up
  const hours = serviceHours(series.hours.map(h => h.demand > 0 || h.supply > 0), firstDeparture)
  const { totalDailyDemand: demand, totalDailySupply: supply } = series.kpis
  const hoursWhere = (test: (h: HourFigures) => boolean) => hours.filter(hour => series.byDirection.some(d => test(d.hours[hour]))).length
  return {
    occupancy:      demand > 0 && supply > 0 ? demand / supply : null,
    fullHours:      hoursWhere(h => h.supply > 0 && h.demand > h.supply),
    uncoveredHours: hoursWhere(h => h.supply === 0 && h.demand > 0),
    kpis:         series.kpis.totalDailyDemand > 0 ? series.kpis : null,
    avgCapacity:  series.kpis.avgCapacity,
    renewalIndex: series.kpis.renewalIndex,
    demandFrom:   series.demandFrom,
    directions:   series.byDirection
      .map(d => ({ direction: d.direction as BandDirection, hours: hours.map(h => d.hours[h]) }))
      .filter(d => d.hours.some(h => h.demand > 0 || h.supply > 0)),
  }
}
