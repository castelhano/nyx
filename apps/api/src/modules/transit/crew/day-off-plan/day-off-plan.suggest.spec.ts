import { describe, expect, it } from 'vitest'
import type { ServiceRow } from '../../../integrations/globus/globus-day-off.source'
import type { PlanPerson } from './day-off-plan.calc'
import { suggestDaysOff } from './day-off-plan.suggest'

// Week Mon 2027-01-04 to Sun 10, January: nobody is given anything else, so 9 are owed less the codes
const SUN = '2027-01-03', MON = '2027-01-04', TUE = '2027-01-05', WED = '2027-01-06', THU = '2027-01-07', FRI = '2027-01-08', SAT = '2027-01-09', NEXT_SUN = '2027-01-10'
const WEEK = [MON, TUE, WED, THU, FRI, SAT, NEXT_SUN]
const person = (code: string, shiftCode: string, off: string[], extra = 0): PlanPerson => ({
  code, branchName: 'RC', fullName: code, shiftCode, sequence: 55, hireDate: '2020-01-01', note: '', certificates: [],
  codes: Object.fromEntries([...off, ...Array.from({ length: extra }, (_, i) => `2027-01-${20 + i}`)].map(d => [d, 'E'])),
})
// everyone works every day they aren't off, but for the days listed as left over
const run = (people: PlanPerson[], left: Record<string, string[]>, generated = WEEK) => {
  const services: ServiceRow[] = people.flatMap(p => generated.filter(d => !p.codes[d] && !left[p.code]?.includes(d))
    .map(day => ({ code: p.code, branchName: 'RC', day, line: '301', start: '04:55', end: '13:00' })))
  // the day is generated even when nobody of the test works
  services.push(...generated.map(day => ({ code: 'x', branchName: 'RC', day, line: '1', start: '', end: '' })))
  const r = suggestDaysOff({ people, services, weekStart: MON, period: { from: '2027-01-01', to: '2027-01-31' } })
  return { ...r, list: r.adjustments.map(a => `${a.day.slice(8)} ${a.person.code}<${a.cover?.code ?? '-'}`), notes: [...new Set(r.adjustments.map(a => a.note))] }
}

describe('suggestDaysOff', () => {
  it('gives who was off on Sunday Monday to Wednesday, covered by the same person', () => {
    const r = run([person('A', '1P', [SUN]), person('L', '1P', [])], { L: [MON, TUE, WED, THU] })
    expect(r.list).toEqual(['04 A<L', '05 A<L', '06 A<L'])
    expect(r.notes).toEqual([''])
    expect(r.leftovers.map(l => l.use)).toEqual(['COVER', 'COVER', 'COVER', 'FREE'])
  })

  it('gives who is off on Saturday Thursday and Friday', () => {
    expect(run([person('A', '2P', [SAT]), person('L', '2P', [])], { L: [MON, THU, FRI] }).list).toEqual(['07 A<L', '08 A<L'])
  })

  it('gives the day to who is left over when the difference is one, not when it is more', () => {
    const left = { L: [MON, TUE, WED] }
    expect(run([person('A', '1P', [SUN], 4), person('L', '1P', [SUN], 5)], left).list).toEqual(['04 L<-', '05 L<-', '06 L<-'])
    expect(run([person('A', '1P', [SUN], 2), person('L', '1P', [SUN], 5)], left).list).toEqual(['04 A<L', '05 A<L', '06 A<L'])
  })

  it('breaks the block only for what is owed, with a note', () => {
    const r = run([person('A', '1P', [SUN], 7), person('L', '1P', [])], { L: [MON, TUE, WED] })
    expect(r.list).toEqual(['04 A<L'])
    expect(r.notes).toEqual(['Só 1 pendente(s), não completa SEG+TER+QUA'])
  })

  it('matches shifts, with a 3P on a 1P only', () => {
    const left = { L: [MON, TUE, WED] }
    expect(run([person('A', '1P', [SUN]), person('L', '3P', [])], left).notes).toEqual(['3P cobrindo 1P'])
    expect(run([person('A', '3P', [SUN]), person('L', '1P', [])], left).list).toEqual([])
    expect(run([person('A', '2P', [SUN]), person('L', '3P', [])], left).list).toEqual([])
  })

  it('uses the weekend too, and never gives the same person two turns', () => {
    const r = run([person('A', '1P', [SUN]), person('B', '1P', []), person('L', '1P', [], 9)], { L: [MON, TUE, WED, SAT] })
    expect(r.list).toEqual(['04 A<L', '05 A<L', '06 A<L', '09 B<L'])
  })

  it('takes the day off of a holiday as one of the block', () => {
    const a = person('A', '1P', [SUN])
    a.codes[TUE] = 'H'
    const r = run([a, person('L', '1P', [])], { L: [MON, TUE, WED] })
    expect(r.list).toEqual(['04 A<L', '06 A<L'])
    expect(r.notes).toEqual(['Já tem folga em SEG+TER+QUA'])
  })

  it('skips a block with a day not generated', () => {
    const people = [person('A', '1P', [SUN]), person('L', '1P', [])], left = { L: [MON, TUE, WED] }
    const r = run(people, left, [MON, WED])
    expect(r.list).toEqual([])
    expect(r.missing).toEqual([{ branchName: 'RC', days: [TUE, THU, FRI, SAT, NEXT_SUN] }])
  })
})
