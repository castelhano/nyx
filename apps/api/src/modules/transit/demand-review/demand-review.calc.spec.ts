import { describe, expect, it } from 'vitest'
import { applyDecisions, hourOf, reconcile, windowOf, type CalcTrip, type CalcValidation } from './demand-review.calc'

const trip = (p: Partial<CalcTrip> & { id: string }): CalcTrip => ({
  dayOffset: 0, line: '308', direction: 'OUTBOUND', vehicle: '1121', slot: '01', route: 'Centro', endPoint: 'T. CPA',
  plannedStart: null, plannedEnd: null, start: null, end: null, done: true, extra: false, reason: null, ...p,
})
const val = (id: string, t: number, p: Partial<CalcValidation> = {}): CalcValidation =>
  ({ id, t, vehicle: '1121', line: '308', direction: 'OUTBOUND', ...p })

describe('windowOf', () => {
  it('uses the GPS times, a partial side + the planned duration, or the planned window', () => {
    expect(windowOf(trip({ id: 'a', start: 360, end: 420, plannedStart: 350, plannedEnd: 410 }))).toEqual({ from: 360, to: 420 })
    expect(windowOf(trip({ id: 'b', start: 365, plannedStart: 350, plannedEnd: 410 }))).toEqual({ from: 365, to: 425 })
    expect(windowOf(trip({ id: 'c', end: 430, plannedStart: 350, plannedEnd: 410 }))).toEqual({ from: 370, to: 430 })
    expect(windowOf(trip({ id: 'd', plannedStart: 350, plannedEnd: 410 }))).toEqual({ from: 350, to: 410 })
    expect(windowOf(trip({ id: 'e' }))).toBeNull()
  })
})

describe('hourOf', () => {
  it('puts after-midnight boardings in 0, 1…', () => {
    expect(hourOf(7 * 60 + 5)).toBe(7)
    expect(hourOf(1440 + 30)).toBe(0)
    expect(hourOf(-30)).toBe(23)
  })
})

describe('reconcile', () => {
  const trips = [
    trip({ id: 'out', start: 360, end: 420, line: '308B' }),
    trip({ id: 'in',  start: 430, end: 490, direction: 'INBOUND', line: '308B' }),
  ]

  it('stage A: the trip gives line and direction, even when Prodata says otherwise (GPS wins)', () => {
    const r = reconcile('2026-12-17', [val('1', 380, { line: '308', direction: 'INBOUND' })], trips)
    expect(r.summary).toMatchObject({ total: 1, stageA: 1, divergentLine: 1 })
    expect(r.counts).toEqual([{ line: '308B', direction: 'OUTBOUND', hour: 6, n: 1, noGps: false }])
    expect(r.trips.find(t => t.id === 'out')?.boardings).toBe(1)
  })

  it('kept to some lines: matched against every trip, then only theirs stay', () => {
    const all = [
      trip({ id: 'ours',  line: '409', start: 360, end: 420 }),
      trip({ id: 'other', line: '500', start: 430, end: 490 }),
    ]
    const vals = [
      val('1', 380, { line: '500' }),                     // on the 409's trip, whatever Prodata says
      val('2', 460, { line: '409' }),                     // on the other line's trip: not ours
      val('3', 700, { line: '409', vehicle: '9' }),       // left over, registered as 409
      val('4', 700, { line: '500', vehicle: '8' }),       // left over of another line
    ]
    const r = reconcile('2026-12-17', vals, all, ['409'])
    expect(r.counts).toEqual([{ line: '409', direction: 'OUTBOUND', hour: 6, n: 1, noGps: false }])
    expect(r.summary).toMatchObject({ total: 2, stageA: 1, pending: 1 })
    expect(r.blocks.map(b => b.id)).toEqual(['3'])
    expect(r.trips.map(t => t.id)).toEqual(['ours'])
    expect(r.lines.map(l => l.line)).toEqual(['409'])
  })

  it('stage B: a boarding at the terminal goes to the trip leaving, not to the one that arrived', () => {
    const r = reconcile('2026-12-17', [val('1', 425), val('2', 340)], trips)
    expect(r.summary).toMatchObject({ stageA: 0, stageB: 2 })
    expect(r.counts.find(c => c.direction === 'INBOUND')?.n).toBe(1)
    expect(r.counts.find(c => c.direction === 'OUTBOUND')?.n).toBe(1)
  })

  it('a boarding after midnight on a trip of D counts in D, hour 0; one on a trip of D-1 belongs to D-1', () => {
    const r = reconcile('2026-12-17', [val('1', 1450), val('2', 30)], [
      trip({ id: 'late', start: 1420, end: 1480 }),
      trip({ id: 'prev', dayOffset: -1, start: 0, end: 60 }),
    ])
    expect(r.summary).toMatchObject({ total: 1, otherDay: 1 })
    expect(r.counts).toEqual([{ line: '308', direction: 'OUTBOUND', hour: 0, n: 1, noGps: false }])
  })

  it('a line Cittati does not track counts with the Prodata line and the validator direction', () => {
    const r = reconcile('2026-12-17', [val('1', 600, { vehicle: '2001', line: 'F01', direction: 'INBOUND' })], trips)
    expect(r.summary).toMatchObject({ noGps: 1, total: 1 })
    expect(r.counts).toEqual([{ line: 'F01', direction: 'INBOUND', hour: 10, n: 1, noGps: true }])
  })

  it('leftovers on a missed trip become one pre-marked block when the operator says it ran', () => {
    const missed = trip({ id: 'miss', done: false, plannedStart: 600, plannedEnd: 660, reason: '#01 - GPS INOPERANTE' })
    const r = reconcile('2026-12-17', [val('1', 605), val('2', 610), val('3', 618)], [...trips, missed])
    expect(r.summary).toMatchObject({ suggested: 3, pending: 0 })
    expect(r.blocks).toHaveLength(1)
    expect(r.blocks[0]).toMatchObject({ vehicle: '1121', from: 605, to: 618, suggestion: { tripId: 'miss', premarked: true } })
    expect(r.counts).toHaveLength(0)
  })

  it('splits a vehicle\'s leftovers in blocks at gaps over 10 minutes', () => {
    const r = reconcile('2026-12-17', [val('1', 800, { line: '308B' }), val('2', 805, { line: '308B' }), val('3', 830, { line: '308B' })], trips)
    expect(r.summary.pending).toBe(3)
    expect(r.blocks.map(b => b.validations.length)).toEqual([2, 1])
  })

  it('marks a trip ending at a minority end point as cut', () => {
    const many = [1, 2, 3, 4].map(i => trip({ id: `t${i}`, start: 100 * i, end: 100 * i + 50, endPoint: 'T. CPA' }))
    const r = reconcile('2026-12-17', [], [...many, trip({ id: 'short', start: 600, end: 620, endPoint: 'Trevo' })])
    expect(r.trips.find(t => t.id === 'short')?.cut).toBe(true)
    expect(r.lines).toEqual([{ line: '308', trips: 5, omitted: 0, cut: 1 }])
  })
})

describe('swapped vehicle (carro trocado)', () => {
  // slot 03 of the 721, planned for 2087, all missed; 2152 boarded people along it
  const slot = [0, 1, 2, 3].map(i => trip({
    id: `s${i}`, line: '721', slot: '03', vehicle: '2087', done: false,
    direction: i % 2 ? 'INBOUND' : 'OUTBOUND', plannedStart: 300 + i * 70, plannedEnd: 360 + i * 70,
  }))
  const boardings = [305, 320, 340, 380, 400, 450, 470, 530, 540].map((t, i) =>
    val(`b${i}`, t, { vehicle: '2152', line: '721', direction: 'OUTBOUND' }))

  it('points the vehicle\'s boardings at the slot\'s trips, pre-marked, naming the planned vehicle', () => {
    const r = reconcile('2026-12-17', boardings, slot)
    expect(r.summary).toMatchObject({ suggested: 9, pending: 0 })
    expect(r.blocks.every(b => b.suggestion?.premarked && b.suggestion.swapFor === '2087')).toBe(true)
    expect([...new Set(r.blocks.map(b => b.suggestion?.tripId))]).toEqual(['s0', 's1', 's2', 's3'])
  })

  it('leaves a trip alone when its planned vehicle boarded people there', () => {
    const r = reconcile('2026-12-17', [...boardings, val('own', 310, { vehicle: '2087', line: '721' })], slot)
    const swapped = r.blocks.filter(b => b.vehicle === '2152' && b.suggestion?.swapFor !== undefined).map(b => b.suggestion?.tripId)
    expect(swapped).not.toContain('s0')
    expect(new Set(swapped)).toEqual(new Set(['s1', 's2', 's3']))
  })

  it('needs enough boardings to call it a swap', () => {
    const r = reconcile('2026-12-17', boardings.slice(0, 3), slot)
    expect(r.blocks.some(b => b.suggestion?.swapFor !== undefined)).toBe(false)
  })
})

describe('applyDecisions', () => {
  const missed = trip({ id: 'miss', done: false, plannedStart: 600, plannedEnd: 660 })
  const result = reconcile('2026-12-17', [val('1', 605), val('2', 610), val('9', 900, { vehicle: '7' })], [missed])

  it('adds decided boardings, leaves the rest pending', () => {
    const d = applyDecisions(result, [{ validationIds: ['1', '2'], action: 'TRIP', cittatiTripId: 'miss', tripVehicle: '1121', tripPlannedAt: 600, lineCode: '308', direction: 'OUTBOUND' }])
    expect(d).toMatchObject({ decided: 2, pending: 1, stale: [] })
    expect(d.counts).toEqual([{ line: '308', direction: 'OUTBOUND', hour: 10, n: 2, noGps: false }])
  })

  it('finds the trip again by its natural key when the id changed, and flags it when it is gone', () => {
    const byKey = applyDecisions(result, [{ validationIds: ['1'], action: 'TRIP', cittatiTripId: 'old', tripVehicle: '1121', tripPlannedAt: 600, lineCode: '308', direction: 'OUTBOUND' }])
    expect(byKey).toMatchObject({ decided: 1, stale: [] })
    const gone = applyDecisions(result, [{ validationIds: ['1'], action: 'TRIP', cittatiTripId: 'old', tripVehicle: '1121', tripPlannedAt: 700, lineCode: '308', direction: 'OUTBOUND' }])
    expect(gone).toMatchObject({ decided: 0, pending: 3, stale: [0] })
  })

  it('discards and assigns to a line, the later decision winning', () => {
    const d = applyDecisions(result, [
      { validationIds: ['9'], action: 'DISCARD', cittatiTripId: null, tripVehicle: null, tripPlannedAt: null, lineCode: null, direction: null },
      { validationIds: ['1', '2'], action: 'LINE', cittatiTripId: null, tripVehicle: null, tripPlannedAt: null, lineCode: '308B', direction: 'INBOUND' },
    ])
    expect(d).toMatchObject({ decided: 2, discarded: 1, pending: 0 })
  })
})
