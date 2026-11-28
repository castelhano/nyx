import { describe, expect, it } from 'vitest'
import {
  detectGoalTrunks, trunkRoles, alignerStretch, interleaveRounds, legHeldBy, fillOtherEnds, goalLineEnds, assignRoundsToBlocks,
  type TrunkRouteInput, type GeneratedRound, type GenWindow,
} from '@nyx/schemas'

const route = (lineId: string, direction: 'OUTBOUND' | 'INBOUND', stops: string[]): TrunkRouteInput => ({
  lineId, code: lineId, direction,
  stops: stops.map((s, i) => ({ localityId: s, name: s, fraction: i / (stops.length - 1) })),
})
const round = (dep: number, dirs: ('OUTBOUND' | 'INBOUND')[] = ['OUTBOUND', 'INBOUND']): GeneratedRound => ({
  id: `r${dep}`,
  legs: dirs.map((direction, i) => ({ direction, departureMinutes: dep + i * 30, arrivalMinutes: dep + i * 30 + 25, isDeadrun: false })),
  readyAgainMinutes: dep + dirs.length * 30,
})
const outDeps = (rounds: GeneratedRound[]) => rounds.flatMap(r => r.legs).filter(l => l.direction === 'OUTBOUND').map(l => Math.round(l.departureMinutes))

describe('goal trunks — detection', () => {
  it('pairs lines passing two registered stops in the same order, whatever the direction label', () => {
    const trunks = detectGoalTrunks([
      route('a', 'OUTBOUND', ['T3', 'T1', 'AL']),
      route('b', 'OUTBOUND', ['T3', 'AL', 'AN']),
      // same stops, opposite order: the other way round, no trunk
      route('c', 'INBOUND',  ['AL', 'T1', 'T3']),
      // only origin and destination registered: left out
      route('d', 'OUTBOUND', ['T3', 'AL']),
    ])
    expect(trunks.map(t => `${t.lineId}×${t.partnerLineId}`)).toEqual(['a×b'])
    expect(trunks[0].stretches[0].stops).toEqual(['T3', 'AL'])
  })

  it('lets the line regenerated fit into the other, or the one with fewer departures', () => {
    const t = { lineId: 'a', partnerLineId: 'b' }
    expect(trunkRoles(t, new Set(['b']), () => 0)).toEqual({ aligner: 'b', base: 'a' })
    expect(trunkRoles(t, new Set(['a', 'b']), id => (id === 'a' ? 30 : 10))).toEqual({ aligner: 'b', base: 'a' })
    expect(trunkRoles(t, new Set(), () => 0)).toBeNull()
    const [trunk] = detectGoalTrunks([route('a', 'OUTBOUND', ['X', 'Y', 'Z']), route('b', 'INBOUND', ['W', 'Y', 'Z'])])
    expect(alignerStretch(trunk, 'b')).toMatchObject({ direction: 'INBOUND', partnerDirection: 'OUTBOUND', fraction: 0.5, partnerFraction: 0.5 })
  })
})

describe('goal trunks — interleaving', () => {
  it('moves the passages to the middle of the base gaps when the frequencies match', () => {
    const base   = [300, 320, 340, 360]
    const rounds = [303, 322, 342].map(d => round(d))
    const { rounds: out, moved } = interleaveRounds(rounds, 'OUTBOUND', 0, base)
    expect(outDeps(out)).toEqual([310, 330, 350])
    expect(moved).toBe(3)
  })

  it('never moves a held leg, and only delays the free leg after one', () => {
    // r300's outbound is the day's first trip; r330 is inbound-first with the held inbound leg
    const rounds = [round(300), round(330, ['INBOUND', 'OUTBOUND'])]
    const held   = legHeldBy([
      { id: 'f', label: 'first', direction: 'OUTBOUND', fraction: 0, from: 299.6, to: 300.4 },
      { id: 'o', label: 'other', direction: 'INBOUND',  fraction: 0, from: 329.6, to: 330.4 },
    ])
    // base 350 / 370: the 360 outbound (after the held 330 inbound) can go to 360 — already there;
    // base 345 / 375: it goes to 360 as well; base 352 / 380: delayed to 366
    const { rounds: out } = interleaveRounds(rounds, 'OUTBOUND', 0, [280, 300, 352, 380], held)
    expect(outDeps(out)).toEqual([300, 366])
    expect(out.find(r => r.id === 'r330')!.legs[0].departureMinutes).toBe(330)
  })
})

describe('goal generation — cars at the other end', () => {
  const win: GenWindow = {
    id: 'w', from: 4, to: 10, outboundMinutes: 25, outboundKnown: true, outboundInterval: 5,
    inboundMinutes: 25, inboundKnown: true, inboundInterval: 5, fleetCount: 3, reservedFlow: null, reservedOverrideMinutes: null,
  }

  it('fills the other direction at the headway until the cycle brings the cars round', () => {
    // inbound-first line: the first inbound at 04:40 brings an outbound at 05:10; the plan opens the
    // outbound end at 05:00 — the cycle's next outbound only at 06:10
    const ends = goalLineEnds([
      { direction: 'INBOUND', departureMinutes: 280, blockId: 'b1' },
      { direction: 'OUTBOUND', departureMinutes: 300, blockId: 'b2' },
      { direction: 'INBOUND', departureMinutes: 600, blockId: 'b1' },
    ])!
    const rounds = [round(300, ['OUTBOUND']), round(280, ['INBOUND', 'OUTBOUND']), round(340, ['INBOUND', 'OUTBOUND'])]
      .map(r => (r.id === 'r280' ? { ...r, legs: [r.legs[0], { ...r.legs[1], departureMinutes: 370, arrivalMinutes: 395 }] } : r))
    const filled = fillOtherEnds(rounds, [win], ends)
    // headway 60 ÷ 3 = 20: 05:20 and 05:40 open at the outbound end before 06:10
    expect(outDeps(filled).sort((a, b) => a - b)).toEqual([300, 320, 340, 370, 370])
  })

  it('puts a lone leg only on a car at its end', () => {
    const blocks = assignRoundsToBlocks([round(300), round(361, ['OUTBOUND'])], 0)
    // the round ends inbound back at the outbound end, so the lone outbound can follow it
    expect(blocks.length).toBe(1)
    const apart = assignRoundsToBlocks([round(300, ['OUTBOUND']), round(340, ['OUTBOUND'])], 0)
    expect(apart.length).toBe(2)
  })
})
