import { describe, expect, it } from 'vitest'
import { assignRoundsToBlocks, generateRounds, type GenWindow } from '@nyx/schemas'

// generateRounds — the direction of the day's last trip (Fim) and what departs after it
const window: GenWindow = {
  id: 'w', from: 0, to: 24,
  outboundMinutes: 60, outboundKnown: true, outboundInterval: 5,
  inboundMinutes:  60, inboundKnown:  true, inboundInterval:  5,
  fleetCount: 4, reservedFlow: null, reservedOverrideMinutes: null,
}
const h = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3))
const legsOf = (rounds: ReturnType<typeof generateRounds>['rounds']) =>
  rounds.flatMap(r => r.legs).sort((a, b) => a.departureMinutes - b.departureMinutes)

describe('generateRounds — last trip direction', () => {
  const start = h('04:40'), end = h('23:00')

  it('ending in the paired direction keeps full rounds, the last return on the end time', () => {
    const { rounds } = generateRounds([window], start, end, 'INBOUND', 'OUTBOUND')
    expect(rounds.every(r => r.legs.length === 2)).toBe(true)
    const last = legsOf(rounds).at(-1)!
    expect(last.direction).toBe('OUTBOUND')
    expect(Math.round(last.departureMinutes)).toBe(end)
    // pulling that return back to 23:00 never costs a 5th car
    expect(assignRoundsToBlocks(rounds, 3)).toHaveLength(window.fleetCount)
  })

  it('ending in the start direction: the last start-direction trip lands on the end, nothing departs after it', () => {
    const { rounds, warnings } = generateRounds([window], start, end, 'INBOUND', 'INBOUND')
    const legs = legsOf(rounds)
    expect(legs.at(-1)!.direction).toBe('INBOUND')
    expect(Math.round(legs.at(-1)!.departureMinutes)).toBe(end)
    expect(legs.every(l => Math.round(l.departureMinutes) <= end)).toBe(true)
    expect(warnings.some(w => w.includes('A última viagem gerada é de'))).toBe(false)
  })

  it('drops every return past the end — each of those vehicles closes its day at the far terminal', () => {
    const trimmed = generateRounds([window], start, end, 'INBOUND', 'INBOUND').rounds
    const cut = trimmed.filter(r => r.closesBlock)
    // with 4 cars on a 130' cycle, more than one return falls after 23:00
    expect(cut.length).toBeGreaterThan(1)
    expect(cut.every(r => r.legs.length === 1 && r.legs[0].direction === 'INBOUND')).toBe(true)
    // every round keeps its start-direction trip; only the returns after the end are gone
    expect(trimmed.every(r => r.legs[0].direction === 'INBOUND')).toBe(true)
    expect(legsOf(trimmed).length).toBe(legsOf(trimmed).filter(l => l.direction === 'INBOUND').length
      + trimmed.filter(r => !r.closesBlock).length)
  })

  it('a vehicle that closed its day takes no further round', () => {
    const { rounds } = generateRounds([window], start, end, 'INBOUND', 'INBOUND')
    for (const block of assignRoundsToBlocks(rounds, 3)) {
      const closedAt = block.rounds.findIndex(r => r.closesBlock)
      if (closedAt !== -1) expect(closedAt).toBe(block.rounds.length - 1)
    }
  })
})

// a peak-only line: 0-fleet bands between the peaks, cycles registered only for the peaks
describe('generateRounds — peak-only line (0-fleet bands)', () => {
  const band = (from: number, to: number, fleetCount: number, known: boolean): GenWindow => ({
    id: `${from}`, from, to,
    outboundMinutes: known ? 60 : 0, outboundKnown: known, outboundInterval: known ? 5 : 0,
    inboundMinutes:  known ? 60 : 0, inboundKnown:  known, inboundInterval:  known ? 5 : 0,
    fleetCount, reservedFlow: null, reservedOverrideMinutes: null,
  })
  const rows = [band(0, 5, 0, false), band(5, 9, 2, true), band(9, 16, 0, false), band(16, 20, 2, true), band(20, 24, 0, false)]
  const { rounds, warnings } = generateRounds(rows, h('05:00'), h('19:30'), 'OUTBOUND', 'INBOUND')

  it('departs nothing inside a 0-fleet band', () => {
    const anchors = rounds.map(r => r.legs[0].departureMinutes)
    expect(anchors.some(d => d >= h('09:00') && d < h('16:00'))).toBe(false)
    expect(anchors.some(d => d < h('09:00'))).toBe(true)
    expect(anchors.some(d => d >= h('16:00'))).toBe(true)
  })

  it('a return spilling into a 0-fleet band with no cycle keeps its peak band\'s cycle', () => {
    const legs = rounds.flatMap(r => r.legs)
    expect(legs.every(l => l.arrivalMinutes - l.departureMinutes === 60)).toBe(true)
    expect(warnings.some(w => w.includes('Ciclo não confirmado'))).toBe(false)
  })
})

// the 308B of 2026-12-15: 3 cars on a 75' cycle in the afternoon; landing the last return on 19:00
// squeezed the 25' headway to 23.4', which only a 4th car could run
describe('generateRounds — closing pass within the fleet', () => {
  const band = (from: number, to: number, w: Partial<GenWindow>): GenWindow => ({
    id: `${from}`, from, to,
    outboundMinutes: 44, outboundKnown: true, outboundInterval: 1,
    inboundMinutes:  37, inboundKnown:  true, inboundInterval:  10,
    fleetCount: 0, reservedFlow: null, reservedOverrideMinutes: null, ...w,
  })
  const rows = [
    band(0, 8, { fleetCount: 3, inboundMinutes: 17, inboundInterval: 13, reservedFlow: 'OUTBOUND' }),
    band(8, 15.5, {}),
    band(15.5, 24, { fleetCount: 3, outboundMinutes: 16, inboundMinutes: 44, inboundInterval: 14, reservedFlow: 'INBOUND' }),
  ]
  const afternoonReturns = (end: string) => {
    const { rounds, warnings } = generateRounds(rows, h('05:36'), h(end), 'OUTBOUND', 'INBOUND', [], 3)
    return {
      blocks: assignRoundsToBlocks(rounds, 3).length,
      warnings,
      returns: legsOf(rounds).filter(l => l.direction === 'INBOUND' && l.departureMinutes >= h('15:00')).map(l => l.departureMinutes),
    }
  }

  it('drops a round instead of needing another vehicle', () => {
    const { blocks, returns, warnings } = afternoonReturns('19:00')
    expect(blocks).toBe(3)
    expect(returns).toHaveLength(8)
    expect(Math.round(returns.at(-1)!)).toBe(h('19:00'))
    const gaps = returns.slice(1).map((d, i) => d - returns[i])
    expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThan(0.01)
    expect(warnings.some(w => w.startsWith('1 volta retirada'))).toBe(true)
  })

  it('keeps every round when the squeeze fits the fleet', () => {
    const { blocks, returns, warnings } = afternoonReturns('19:12')
    expect(blocks).toBe(3)
    expect(returns).toHaveLength(9)
    expect(warnings.some(w => w.includes('retirada'))).toBe(false)
  })
})
