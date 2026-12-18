import { describe, expect, it } from 'vitest'
import { planningSettingsSchema } from '@nyx/schemas'
import { buildLineAggregates, computeLineSummary } from './plan-scoring.calc'

const cfg = planningSettingsSchema.parse({}).line
const summary = (demand: unknown, dayTypes: string | string[] = 'F') => {
  const trip = (id: string, dep: number) => ({
    trip: {
      id, departureMinutes: dep, arrivalMinutes: dep + 40,
      route: { lineId: 'l', direction: 'OUTBOUND', originLocalityId: 'A', destinationLocalityId: 'B', line: { metrics: { extensionKm: { OUTBOUND: 10 }, demand } } },
    },
  })
  const block = { id: 'b', vehicleType: 'STANDARD', blockTrips: [trip('1', 360), trip('2', 540), trip('3', 960)], blockDeadruns: [], blockIntervals: [] }
  return computeLineSummary(buildLineAggregates([block] as never, {}, dayTypes, { STANDARD: 80 }).get('l'), cfg)
}

describe('line summary — demand not recorded for the day type', () => {
  it('has no occupancy instead of zero', () => {
    for (const demand of [undefined, { U: { OUTBOUND: { 6: 40 } } }, { F: {} }]) {
      expect(summary(demand)).toMatchObject({ occupancyIndex: null, occupancyMorning: null, occupancyOffPeak: null, occupancyAfternoon: null, peakPassengersPerHour: null })
    }
  })
  it('leaves the demand out of the score', () => {
    expect(summary(undefined).score).toBeGreaterThan(summary({ F: { OUTBOUND: { 6: 0, 9: 0, 16: 0 } } }).score)
  })
  it('recorded demand, zero included, still counts', () => {
    expect(summary({ F: { OUTBOUND: { 6: 40, 9: 0 } } })).toMatchObject({ occupancyMorning: 0.5, occupancyOffPeak: 0, peakPassengersPerHour: 40 })
    expect(summary({ F: { OUTBOUND: { 6: 0 } } }).occupancyIndex).toBe(0)
  })
})

describe('line summary — special plan (Férias based on dia útil)', () => {
  it("takes the base day type's demand when the line has none of its own", () => {
    expect(summary({ U: { OUTBOUND: { 6: 40 } } }, ['F', 'U'])).toMatchObject({ occupancyMorning: 0.5, peakPassengersPerHour: 40 })
  })
  it('keeps its own demand when recorded', () => {
    expect(summary({ F: { OUTBOUND: { 6: 20 } }, U: { OUTBOUND: { 6: 40 } } }, ['F', 'U'])).toMatchObject({ peakPassengersPerHour: 20 })
  })
})
