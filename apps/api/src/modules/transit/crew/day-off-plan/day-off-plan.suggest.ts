import type { ServiceRow } from '../../../integrations/globus/globus-day-off.source'
import { addDays, type Day } from '../../timetabling/plan-validity'
import { daysOf, pendingOf, type PlanPerson } from './day-off-plan.calc'

// Suggests the week's days off out of who is left over on each day (no service, day off nor absence).
// Rules: docs/architecture/transit/day-off-plan.md, "Suggestions".

export interface Adjustment {
  branchName: string; day: Day
  person: PlanPerson
  services: ServiceRow[]
  // null: the person was left over, nobody has to cover
  cover: PlanPerson | null
  note: string
}
export interface Leftover { branchName: string; day: Day; person: PlanPerson; use: 'OFF' | 'COVER' | 'FREE'; covers: PlanPerson | null }
export interface Suggestions {
  adjustments: Adjustment[]
  leftovers: Leftover[]
  // days of the week inside the period with no roster in Globus yet
  missing: { branchName: string; days: Day[] }[]
}
export interface SuggestInput {
  people: PlanPerson[]
  services: ServiceRow[]
  weekStart: Day
  period: { from: Day; to: Day }
  // by branch name
  holidays: Map<string, Set<Day>>
}

interface Offer { person: PlanPerson; days: Map<Day, PlanPerson | null>; direct: boolean; note: string }

const isOff = (p: PlanPerson, d: Day) => 'EFTD'.includes(p.codes[d] ?? '-')
// same shift, or a 3P on a 1P's work
const canCover = (cover: PlanPerson, person: PlanPerson) =>
  !!cover.shiftCode && (cover.shiftCode === person.shiftCode || (cover.shiftCode === '3P' && person.shiftCode === '1P'))

export function suggestDaysOff(input: SuggestInput): Suggestions {
  const out: Suggestions = { adjustments: [], leftovers: [], missing: [] }
  for (const branchName of new Set(input.people.map(p => p.branchName))) suggestBranch(branchName, input, out)
  return out
}

function suggestBranch(branchName: string, { people: all, services, weekStart, period, holidays }: SuggestInput, out: Suggestions) {
  const people = all.filter(p => p.branchName === branchName)
  const week = daysOf(weekStart, addDays(weekStart, 6))
  const [mon, tue, wed, thu, fri, sat, sun] = week
  const inPeriod = (d: Day) => d >= period.from && d <= period.to
  const holiday  = (d: Day) => !!holidays.get(branchName)?.has(d)

  const key = (code: string, d: Day) => `${code} ${d}`
  const work = new Map<string, ServiceRow[]>()
  const generated = new Set<Day>()
  for (const s of services) {
    if (s.branchName === branchName) generated.add(s.day)
    const list = work.get(key(s.code, s.day))
    if (list) list.push(s)
    else work.set(key(s.code, s.day), [s])
  }
  const missing = week.filter(d => inPeriod(d) && !generated.has(d))
  if (missing.length) out.missing.push({ branchName, days: missing })

  const pool = new Map(week.filter(d => generated.has(d)).map(d =>
    [d, new Set(people.filter(p => !p.codes[d] && !work.has(key(p.code, d))))]))
  const initial = new Map([...pool].map(([d, set]) => [d, [...set]]))
  const pending = new Map(people.map(p => [p, pendingOf(p, daysOf(period.from, period.to), holiday)]))
  const owed = (p: PlanPerson) => pending.get(p)!
  const done = new Set<PlanPerson>()
  const adjustments: Adjustment[] = []

  // SEG+TER+QUA follows a Sunday off, QUI+SEX comes before a Saturday off. A block given in part
  // starts from the day next to the weekend.
  const blocks = [
    { name: 'SEG+TER+QUA', days: [mon, tue, wed], fits: (p: PlanPerson) => isOff(p, addDays(mon, -1)) },
    { name: 'QUI+SEX', days: [fri, thu], fits: (p: PlanPerson) => isOff(p, sat) },
  ]
    .map(b => ({ ...b, days: b.days.filter(d => inPeriod(d) && !holiday(d)) }))
    .filter(b => b.days.length && b.days.every(d => generated.has(d)))

  for (const b of blocks) {
    // who already has a day off in the week waits for the second turn
    const idle = (p: PlanPerson) => ![mon, tue, wed, thu, fri].some(d => isOff(p, d))
    give(p => {
      if (!b.fits(p) || !idle(p) || owed(p) < b.days.length) return null
      const offer = offerOf(p, b.days, b.days.length, '')
      return offer?.days.size === b.days.length ? offer : null
    })
    give(p => b.fits(p) ? offerOf(p, b.days, Math.min(owed(p), b.days.length),
      owed(p) < b.days.length ? `Só ${owed(p)} pendente(s), não completa ${b.name}` : `Sem sobra para ${b.name} inteiro`) : null)
  }
  for (const d of [sat, sun]) {
    if (inPeriod(d) && !holiday(d) && generated.has(d)) give(p => offerOf(p, [d], 1, 'Folga avulsa no fim de semana'))
  }

  out.adjustments.push(...adjustments.sort((a, b) => a.day.localeCompare(b.day) || a.person.fullName.localeCompare(b.person.fullName)))
  for (const [day, left] of initial) {
    for (const person of left) {
      const cover = adjustments.find(a => a.day === day && a.cover === person)
      const off   = adjustments.some(a => a.day === day && a.person === person)
      out.leftovers.push({ branchName, day, person, use: off ? 'OFF' : cover ? 'COVER' : 'FREE', covers: cover?.person ?? null })
    }
  }

  // Gives offers one at a time while there are any: the most owed first, but who is left over goes
  // ahead of someone owed just one more, as it takes no swap.
  function give(offer: (p: PlanPerson) => Offer | null) {
    for (;;) {
      const offers = people.filter(p => !done.has(p) && owed(p) > 0).map(offer).filter(o => o !== null)
      if (!offers.length) return
      const top = Math.max(...offers.map(o => owed(o.person)))
      const [best] = offers.filter(o => owed(o.person) >= top - 1)
        .sort((x, y) => Number(y.direct) - Number(x.direct) || owed(y.person) - owed(x.person))
      done.add(best.person)
      pending.set(best.person, owed(best.person) - best.days.size)
      for (const [day, cover] of best.days) {
        pool.get(day)!.delete(cover ?? best.person)
        const extra = cover && cover.shiftCode !== best.person.shiftCode ? `${cover.shiftCode} cobrindo ${best.person.shiftCode}` : ''
        adjustments.push({
          branchName, day, person: best.person, cover, services: work.get(key(best.person.code, day)) ?? [],
          note: [best.note, extra].filter(Boolean).join('. '),
        })
      }
    }
  }

  // Up to `max` of the days, in order, each with who covers it
  function offerOf(person: PlanPerson, days: Day[], max: number, note: string): Offer | null {
    // a day with no service and out of the pool: the person is already covering someone
    const open   = days.filter(d => !person.codes[d] && (pool.get(d)!.has(person) || work.has(key(person.code, d))))
    const direct = open.filter(d => pool.get(d)!.has(person))
    const swaps  = open.filter(d => !direct.includes(d))
    // the least owed covers: who is owed more is better kept for a day off
    const covers = (d: Day) => [...pool.get(d)!].filter(c => canCover(c, person))
      .sort((x, y) => Number(y.shiftCode === person.shiftCode) - Number(x.shiftCode === person.shiftCode) || owed(x) - owed(y))
    // one person for every day when there is one
    const same = swaps.length ? covers(swaps[0]).find(c => swaps.every(d => pool.get(d)!.has(c))) : undefined
    const given = new Map<Day, PlanPerson | null>()
    for (const d of open) {
      if (given.size === max) break
      if (direct.includes(d)) given.set(d, null)
      else {
        const cover = same ?? covers(d)[0]
        if (cover) given.set(d, cover)
      }
    }
    return given.size ? { person, days: given, direct: [...given.values()].every(c => c === null), note } : null
  }
}
