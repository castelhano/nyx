import { describe, expect, it } from 'vitest'
import { companyFleet, extendCar, fuGeipot, hourlyFleet, sumFleets, type Span } from './fu-geipot.calc'

const at = (hhmm: string) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m }
const span = (from: string, to: string): Span => [at(from), at(to)]

describe('hourlyFleet', () => {
  const hoursOf = (spans: Span[]) => hourlyFleet([spans]).flatMap((n, h) => n ? [h] : [])

  it('counts any part of the hour, not the one it only touches', () => {
    expect(hoursOf([span('05:59', '08:00')])).toEqual([5, 6, 7])
  })
  it('a vehicle out twice in the same hour counts once, and not in the hours between', () => {
    const fleet = hourlyFleet([[span('05:00', '06:10'), span('06:40', '07:00'), span('09:00', '10:00')]])
    expect(fleet.slice(5, 10)).toEqual([1, 1, 0, 0, 1])
  })
  it('what passes midnight falls on the first hours', () => {
    expect(hoursOf([span('22:30', '25:10')])).toEqual([0, 1, 22, 23])
  })
})

describe('extendCar', () => {
  const opts = { maxGapMinutes: 120, overtimeMinutes: 120 }

  it('each piece grows to a shift, the first one only up to the second', () => {
    expect(extendCar([span('05:22', '08:11'), span('13:09', '19:20')], 504, opts))
      .toEqual([span('05:22', '13:09'), span('13:09', '21:33')])
  })
  it('14h36 without a break takes two drivers: 16h48', () => {
    expect(extendCar([span('05:20', '19:56')], 504, opts)).toEqual([span('05:20', '22:08')])
  })
  it('overtime within the limit stays as it is; a minute past it calls a second driver', () => {
    expect(extendCar([span('05:00', '15:24')], 504, opts)).toEqual([span('05:00', '15:24')])
    expect(extendCar([span('05:00', '15:25')], 504, opts)).toEqual([span('05:00', '21:48')])
    expect(extendCar([span('05:00', '13:30')], 504, { ...opts, overtimeMinutes: 0 })).toEqual([span('05:00', '21:48')])
  })
  it('a gap up to the limit is the same driver, and is not work', () => {
    expect(extendCar([span('05:00', '08:00'), span('10:00', '12:00')], 504, opts))
      .toEqual([span('05:00', '08:00'), span('10:00', '15:24')])
    expect(extendCar([span('05:00', '08:00'), span('10:01', '12:00')], 504, opts))
      .toEqual([span('05:00', '10:01'), span('10:01', '18:25')])
  })
  it('runs past midnight, but not into the vehicle\'s next day', () => {
    expect(extendCar([span('17:00', '20:00')], 504, opts)).toEqual([span('17:00', '25:24')])
    expect(extendCar([span('04:00', '10:00'), span('22:00', '25:00')], 504, opts)[1]).toEqual(span('22:00', '28:00'))
  })
  it('leaves the input alone', () => {
    const spans = [span('05:00', '08:00')]
    extendCar(spans, 504, opts)
    expect(spans).toEqual([span('05:00', '08:00')])
  })
})

describe('fuGeipot', () => {
  // Rápido, the workbook of September 2026
  const fleet = {
    DU:  [14, 10, 14, 16, 36, 70, 83, 83, 79, 71, 65, 66, 71, 75, 75, 80, 80, 81, 79, 66, 53, 42, 36, 25],
    SAB: [8, 8, 13, 15, 23, 37, 44, 44, 44, 42, 41, 42, 48, 46, 44, 43, 33, 29, 26, 23, 21, 20, 19, 16],
    DOM: [5, 4, 1, 4, 11, 19, 25, 25, 25, 25, 24, 24, 25, 25, 24, 24, 24, 24, 23, 22, 22, 22, 21, 18],
  }

  it('6x1 gives the workbook\'s own figures', () => {
    const r = fuGeipot(fleet, '6x1')!
    expect(r.peak).toBe(83)
    expect(r.usage).toBeCloseTo(2.35800344234079, 10)
    expect(r.drivers).toBeCloseTo(2.53700516351118, 10)
    expect(r.coverShare).toBeCloseTo(0.119441852090804, 10)
    expect(r.fu).toBeCloseTo(2.84002975900489, 10)
  })
  it('5x2: longer shift, and the days off the weekend does not give are covered at 5 days a week', () => {
    const r = fuGeipot(fleet, '5x2')!
    expect(r.overtime).toBe(0)
    expect(r.restCover).toBeCloseTo((48 / 83 + 25 / 83) / 5, 10)
    expect(r.fu).toBeCloseTo(2.5454, 3)
  })
  it('the same fleet every day needs 7/5 of the drivers for the days off', () => {
    const flat = Array(24).fill(10)
    expect(fuGeipot({ DU: flat, SAB: flat, DOM: flat }, '5x2')!.restCover).toBeCloseTo(7 / 5 - 1, 10)
  })
  it('no weekday vehicle, no FU', () => {
    const none = Array(24).fill(0)
    expect(fuGeipot({ ...fleet, DU: none }, '5x2')).toBeNull()
  })
})

describe('companyFleet', () => {
  const car  = { label: '11', spans: [{ span: span('05:22', '08:11'), lines: ['301'] }, { span: span('08:31', '09:00'), lines: ['301'] }, { span: span('13:09', '19:20'), lines: ['301', '302'] }] }
  const cars = { DU: [car], SAB: [], DOM: [] }

  it('letters the pieces of work, a short pause staying in the same one', () => {
    const { rows } = companyFleet(cars, null, 120)
    expect(rows.map(r => [r.table, r.extendedEnd])).toEqual([['11A', null], ['11A', null], ['11B', null]])
  })
  it('extended, each regime has its own end and its own fleet; not extended, the same one', () => {
    const real = companyFleet(cars, null, 120)
    expect(real.fleet['5x2']).toEqual(real.fleet['6x1'])
    const { rows, fleet } = companyFleet(cars, { maxGapMinutes: 120, overtimeMinutes: 120 }, 120)
    expect(rows.map(r => r.extendedEnd!['5x2'])).toEqual([at('08:11'), at('13:09'), at('21:33')])
    expect(rows[2].extendedEnd!['6x1']).toBe(at('20:09'))
    expect([fleet['5x2'].DU[21], fleet['6x1'].DU[21]]).toEqual([1, 0])
  })
  it('the system adds the companies up hour by hour', () => {
    const { fleet } = companyFleet(cars, null, 120)
    expect(sumFleets([fleet, fleet])['5x2'].DU[5]).toBe(2)
  })
})
