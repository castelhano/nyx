import { describe, expect, it } from 'vitest'
import { rosterSettingsSchema } from '@nyx/schemas'
import { compDays, compWorth, pairRule, reservedFor, RosterModel, walkComps, type RgDuty, type RgInput, type RgMember } from './roster-generator.calc'
import { reserveComps } from '../../hour-bank/hour-bank.calc'

const settings = rosterSettingsSchema.parse({})
const duty = (id: string, day: number, signature: string): RgDuty => ({
  id, day, start: 360, end: 780, paid: 420, kind: 'NORMAL', signature, shift: null,
  lineMinutes: [], vehicleTypes: [], standby: false, preferred: [],
})
const member = (over: Partial<RgMember> = {}): RgMember => ({
  id: 'm', code: '1', name: 'M', lineAccess: {}, prefGrade: {}, priorityGrade: {}, blockedVehicleTypes: [], overtimePreference: 'NEUTRAL',
  status: ['free', 'free'], windows: [null, null], fixed: [null, null], licenseExpired: [false, false], courseExpired: [false, false],
  targetMinutes: 0, dayLoad: 420, workedBefore: 0, changesBefore: 0, lastSignatures: { P: 'P#A' }, prevEnd: null, nextStart: null,
  published: [-2, -2], current: [-1, -1], ...over,
})
const input = (m: RgMember): RgInput => ({
  days: ['2026-10-01', '2026-10-02'], duties: [duty('a', 0, 'P#A'), duty('b', 1, 'P#B')], members: [m],
  loadDaysBefore: 0, ensureMonthlyLoad: false, lineAccessMode: 'BLACKLIST', ruleModes: settings.ruleModes, range: settings.range,
  rest: { active: false, modifier: 1, floor: 600, idealMin: 660, idealMax: 960, ceiling: 960 },
  compensate: false, noComp: [false, false],
})

describe('ferista last duties (lastSwaps)', () => {
  it('a table change counts, without blocking the allocation', () => {
    const e = new RosterModel(input(member())).evaluate(0, Int32Array.from([0, 1]))
    expect(e.changes).toBe(1)
    expect(e.hard).toBe(false)
  })
  it("taking the titular's last duties on the swap day doesn't count as a change", () => {
    const e = new RosterModel(input(member({ lastSwaps: { 1: { P: 'P#B' } } }))).evaluate(0, Int32Array.from([0, 1]))
    expect(e.changes).toBe(0)
  })
})

describe('compensate — the hour bank decides who is left free', () => {
  const bank = (expiring: number, lot = 0) => ({ expiring, lot, negative: 0, journey: 420 })
  const one = (preferred: number[], a = member({ id: 'a', bank: bank(600) }), b = member({ id: 'b', bank: bank(0) })): RgInput => ({
    ...input(a), members: [a, b], days: ['2026-10-01'], duties: [{ ...duty('d', 0, 'P#A'), preferred }],
    compensate: true, noComp: [false],
  })
  // the objective of a whole allocation (row per member)
  const value = (inp: RgInput, rows: number[][]) => {
    const model = new RosterModel(inp)
    const e = rows.map((r, mi) => model.evaluate(mi, Int32Array.from(r)))
    return model.objective(e.reduce((n, x) => n + x.score, 0), e.reduce((n, x) => n + x.warns, 0), 0, e.reduce((n, x) => n + x.pin, 0), e.reduce((n, x) => n + x.bank, 0))
  }
  const withStatus = (m: RgMember) => ({ ...m, status: ['free'] as RgMember['status'], windows: [null], fixed: [null], licenseExpired: [false], courseExpired: [false], published: [-2], current: [-1] })

  it('leaves the one with the most hours free', () => {
    const inp = one([])
    inp.members = inp.members.map(withStatus)
    expect(value(inp, [[-1], [0]])).toBeGreaterThan(value(inp, [[0], [-1]]))
  })
  it('keeps a lone preferred crew member, even with more hours', () => {
    const inp = one([0])
    inp.members = inp.members.map(withStatus)
    expect(value(inp, [[0], [-1]])).toBeGreaterThan(value(inp, [[-1], [0]]))
  })
  it('keeps the first fixed crew member even with the next one listed free', () => {
    const inp = one([0, 1])
    inp.members = inp.members.map(withStatus)
    expect(value(inp, [[0], [-1]])).toBeGreaterThan(value(inp, [[-1], [0]]))
  })
})

describe('priority lines — the empresa\'s, before the crew member\'s preferences', () => {
  const onLine = (id: string, lineId: string): RgDuty => ({ ...duty(id, 0, `P#${id}`), lineMinutes: [{ lineId, minutes: 300 }] })
  const one = (m: RgMember): RgInput => ({
    ...input(m), days: ['2026-10-01'], duties: [onLine('x', 'L1'), onLine('y', 'L2')], noComp: [false],
    members: [{ ...m, status: ['free'], windows: [null], fixed: [null], licenseExpired: [false], courseExpired: [false], published: [-2], current: [-1], lastSignatures: {} }],
  })
  it('scores the duty on his priority line above the one on his preferred line', () => {
    const model = new RosterModel(one(member({ priorityGrade: { L1: 1 }, prefGrade: { L2: 1 } })))
    expect(model.evaluate(0, Int32Array.from([0])).score).toBeGreaterThan(model.evaluate(0, Int32Array.from([1])).score)
  })
  it('without priority lines, his preference decides', () => {
    const model = new RosterModel(one(member({ prefGrade: { L2: 1 } })))
    expect(model.evaluate(0, Int32Array.from([1])).score).toBeGreaterThan(model.evaluate(0, Int32Array.from([0])).score)
  })
})

describe('fixed crew members', () => {
  const window = { startFloor: 600, startCeiling: 700, endFloor: 900, endCeiling: 1000, startIdealMin: 600, startIdealMax: 700, endIdealMin: 900, endIdealMax: 1000, allowSplit: false } as RgMember['windows'][number]
  const outside = (preferred: number[], ruleModes = settings.ruleModes): RgInput => ({
    ...input(member({ windows: [window, window], lineAccess: { L: 'BLOCKED' } })),
    duties: [{ ...duty('a', 0, 'P#A'), lineMinutes: [{ lineId: 'L', minutes: 60 }], preferred }],
    ruleModes,
  })
  it('skips the shift window and the line access', () => {
    expect(pairRule(outside([]), 0, outside([]).duties[0])).toBe(-1)
    expect(pairRule(outside([0]), 0, outside([0]).duties[0])).toBe(0)
  })
  it('still follows the license rule mode', () => {
    const inp = outside([0])
    inp.members[0].licenseExpired = [true, true]
    expect(pairRule(inp, 0, inp.duties[0])).toBe(-1)
    inp.ruleModes = { ...settings.ruleModes, license: 'WARN' }
    expect(pairRule(inp, 0, inp.duties[0])).toBe(1)
  })
})

describe('shift window × crew member bounds', () => {
  // the duty (06:00–13:00) is out of his shift (from 10:00) and past his "não depois de" 12:00
  const shift = { startFloor: 600, startCeiling: 900, endFloor: 900, endCeiling: 1440, startIdealMin: 600, startIdealMax: 900, endIdealMin: 900, endIdealMax: 1440, allowSplit: false } as RgMember['windows'][number]
  const case_ = (limits: RgMember['limits'], ruleModes: Partial<RgInput['ruleModes']>): RgInput => ({
    ...input(member({ windows: [shift, shift], limits })),
    ruleModes: { ...settings.ruleModes, ...ruleModes },
  })
  it('shiftWindow WARN lets him take another shift\'s duty, with a warning', () => {
    const inp = case_(undefined, { shiftWindow: 'WARN' })
    expect(pairRule(inp, 0, inp.duties[0])).toBe(1)
  })
  it('his own bounds still block it', () => {
    const limit = { notBefore: null, notAfter: 720 }
    const inp = case_([limit, limit], { shiftWindow: 'WARN' })
    expect(pairRule(inp, 0, inp.duties[0])).toBe(-1)
  })
  it('his own bounds hold even on a duty he is fixed to', () => {
    const limit = { notBefore: null, notAfter: 720 }
    const inp = case_([limit, limit], {})
    inp.duties = [{ ...inp.duties[0], preferred: [0] }, inp.duties[1]]
    expect(pairRule(inp, 0, inp.duties[0])).toBe(-1)
    inp.ruleModes = { ...inp.ruleModes, crewWindow: 'WARN' }
    expect(pairRule(inp, 0, inp.duties[0])).toBe(1)
  })
})

describe('folga compensada next to a day off, requests', () => {
  const bank = (expiring: number, lot = 0, negative = 0) => ({ expiring, lot, negative, journey: 420 })
  const days = ['2026-12-14', '2026-12-15', '2026-12-16']
  const free3 = { status: ['free', 'free', 'free'] as RgMember['status'], windows: [null, null, null], fixed: [null, null, null], licenseExpired: [false, false, false], courseExpired: [false, false, false], published: [-2, -2, -2], current: [-1, -1, -1] }
  const inp = (m: RgMember, mode: RgInput['compAdjacency']): RgInput => ({ ...input(m), days, duties: [duty('a', 0, 'P#A')], compensate: true, noComp: [false, false, false], compAdjacency: mode })
  const idle = Int32Array.from([-1, -1, -1])

  it('a run of idle days counts as next to a day off when it touches one — before the horizon too', () => {
    const m = member({ ...free3, bank: bank(900), restBefore: true })
    expect(compDays(inp(m, 'REQUIRE'), m, idle).map(c => c.adjacent)).toEqual([true, true, true])
    const loose = member({ ...free3, bank: bank(900) })
    expect(compDays(inp(loose, 'PREFER'), loose, idle).map(c => c.adjacent)).toEqual([false, false, false])
  })
  it('REQUIRE: a loose one is no folga compensada; a request still is, and anchors the run', () => {
    const loose = member({ ...free3, bank: bank(900) })
    expect(compDays(inp(loose, 'REQUIRE'), loose, idle)).toEqual([])
    const asked = member({ ...free3, bank: bank(900), requests: [{ t: 1, id: 'r' }] })
    expect(compDays(inp(asked, 'REQUIRE'), asked, idle)).toEqual([
      { t: 0, adjacent: true, request: null }, { t: 1, adjacent: true, request: 'r' }, { t: 2, adjacent: true, request: null },
    ])
  })
  it('PREFER: next to the day off weighs over a little more balance, not over the expiring balance', () => {
    const at = (b: ReturnType<typeof bank>, adjacent: boolean) => compWorth('PREFER', days[0], b, { adjacent, request: false }, undefined).worth
    expect(at(bank(0, 1200), true)).toBeGreaterThan(at(bank(0, 1500), false))
    expect(at(bank(1500), false)).toBeGreaterThan(at(bank(0, 1200), true))
  })
  it('the request of the day weighs above the rest, with balance', () => {
    const asked = compWorth('PREFER', days[0], bank(0, 600), { adjacent: false, request: true }, undefined).worth
    expect(asked).toBeGreaterThan(compWorth('PREFER', days[0], bank(0, 3000), { adjacent: true, request: false }, undefined).worth)
    expect(asked).toBeGreaterThan(compWorth('PREFER', days[0], bank(600), { adjacent: false, request: false }, undefined).worth)
    // a large balance about to expire, next to a day off, still goes first — it would be lost
    expect(compWorth('PREFER', days[0], bank(1500), { adjacent: true, request: false }, undefined).worth).toBeGreaterThan(asked)
    expect(compWorth('PREFER', days[0], bank(0), { adjacent: false, request: true }, undefined).worth).toBe(0)
  })
  it('held back for a later request only when the balance does not cover both', () => {
    expect(compWorth('OFF', '2026-12-14', bank(0, 600), { adjacent: false, request: false }, ['2026-12-18']).reserved).toBe('2026-12-18')
    expect(compWorth('OFF', '2026-12-14', bank(0, 900), { adjacent: false, request: false }, ['2026-12-18']).reserved).toBeNull()
    // past the lookahead
    expect(compWorth('OFF', '2026-12-10', bank(0, 600), { adjacent: false, request: false }, ['2026-12-18']).reserved).toBeNull()
  })
  it('never held back across the month turn with the previous month\'s balance about to expire', () => {
    const before = bank(500, 0), after = bank(80, 0)
    expect(reservedFor('2026-12-29', '2027-01-03', before, after)).toBe(false)
    // nothing expiring: the month's credit is all he has for it
    expect(reservedFor('2026-12-29', '2027-01-03', bank(0, 600), bank(0, 180))).toBe(true)
  })
  it('walkComps tells the request met', () => {
    const m = member({ ...free3, bank: bank(900), requests: [{ t: 2, id: 'r' }] })
    const met: (string | null)[] = []
    walkComps(inp(m, 'OFF'), m, idle, (_t, _b, _a, r) => met.push(r))
    expect(met).toEqual([null, null, 'r'])
  })
})

describe('reserveComps — the folgas already launched come off the position', () => {
  const p = { expiring: 300, lot: 600, negative: 0, journey: 420 }
  it("in the month: the previous month's first, then the month's", () => {
    expect(reserveComps(p, '2026-12-14', ['2026-12-20'])).toMatchObject({ expiring: 0, lot: 480, negative: 0 })
  })
  it("past the month's turn: the month's (the previous one has expired), then negative", () => {
    expect(reserveComps(p, '2026-12-14', ['2027-01-04', '2027-01-05'])).toMatchObject({ expiring: 300, lot: 0, negative: -240 })
  })
})
