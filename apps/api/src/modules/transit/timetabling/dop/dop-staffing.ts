import type { RosterSettings } from '@nyx/schemas'

// The crew a plan's duties require (DOP, visão Escala) — from the duties, not from who is employed,
// so past periods can be worked out from the crew plans in force then.

// duties per ISO weekday (index 0 = Monday) of the typical week
export type WeekDuties = number[]

// The fewest crew members that cover the typical week: enough for its busiest day; for the week's
// duties at `workDays` each; and for both weekend days, as everyone has at least one of them off.
// On 6x1 the second never decides (it's the first or the third); on 5x2 it's the one that does.
export function requiredCrew(week: WeekDuties, workDays: number): number {
  const total = week.reduce((a, b) => a + b, 0)
  return Math.max(Math.max(...week), Math.ceil(total / workDays), week[5] + week[6])
}

type Regime = RosterSettings['staffingRegimes'][number]
const DEFAULT_REGIME: Omit<Regime, 'from'> = { workDays: 6, absencePct: 0 }

// the regime in force on the month ('YYYY-MM'): the latest one starting by then
export function regimeOn(regimes: Regime[], month: string): Omit<Regime, 'from'> {
  return regimes.filter(r => r.from <= month).sort((a, b) => b.from.localeCompare(a.from))[0] ?? DEFAULT_REGIME
}
