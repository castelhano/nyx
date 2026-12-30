import type { AbsenceRow, AttendanceRow, DayOffData, DayOffPerson, DayOffRow } from '../../../integrations/globus/globus-day-off.source'
import { addDays, type Day } from '../../timetabling/plan-validity'

// What each driver has on each day, as the letters of the workbook's Mapa. The counting itself is
// done by the workbook's formulas, so it follows what the user types and the parameters.
export const DAY_CODES = {
  E: 'Folga de escala',
  F: 'Folga lançada',
  H: 'Folga de feriado',
  T: 'Folga trabalhada',
  X: 'Folga de feriado trabalhada',
  D: 'Folga dada na frequência',
  V: 'Férias',
  A: 'Afastado',
  N: 'Antes da admissão',
} as const
export type DayCode = keyof typeof DAY_CODES

export interface PlanPerson extends DayOffPerson {
  codes: Record<Day, DayCode>; note: string
  // roster days off with a medical certificate in the attendance: HR's mistake, the day off stands
  certificates: Day[]
}

export const daysOf = (from: Day, to: Day): Day[] => {
  const out: Day[] = []
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d)
  return out
}

function groupBy<T>(rows: T[], key: (r: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>()
  for (const r of rows) {
    const list = out.get(key(r))
    if (list) list.push(r)
    else out.set(key(r), [r])
  }
  return out
}

const ddmm = (d: Day) => `${d.slice(8, 10)}/${d.slice(5, 7)}`
const covers = (a: AbsenceRow, d: Day) => a.start <= d && (!a.end || d <= a.end)

function absenceText(a: AbsenceRow, from: Day): string {
  const what = a.kind === 'VACATION' ? 'Férias' : a.kind === 'LEAVE' ? 'Afastado' : 'Fora de escala'
  if (a.end) return `${what} ${ddmm(a.start)} a ${ddmm(a.end)}`
  // an old forecast says nothing about this period
  const back = a.expectedReturn && a.expectedReturn >= from ? `, retorno previsto ${ddmm(a.expectedReturn)}` : ''
  return `${what} desde ${ddmm(a.start)}/${a.start.slice(0, 4)}${back}`
}

// holidays: by branch name; period: the days the quota is for (the notes only tell what touches it)
export function buildPlan(data: DayOffData, days: Day[], period: { from: Day; to: Day }, holidays: Map<string, Set<Day>>): PlanPerson[] {
  const offs = groupBy(data.daysOff, r => r.code), absences = groupBy(data.absences, r => r.code), attendance = groupBy(data.attendance, r => r.code)

  return data.people.map(p => {
    const off = new Map(offs.get(p.code)?.map(o => [o.day, o.kind]))
    const abs = absences.get(p.code) ?? []
    const att = new Map(attendance.get(p.code)?.map(a => [a.day, a]))
    const codes: Record<Day, DayCode> = {}
    for (const d of days) {
      const code = codeOn(d)
      if (code) codes[d] = code
    }
    const touching = abs.filter(a => a.start <= period.to && (!a.end || a.end >= period.from))
    const note = [
      ...touching.map(a => absenceText(a, period.from)),
      ...(p.hireDate > period.from ? [`Admitido em ${ddmm(p.hireDate)}`] : []),
    ].join('; ')
    const certificates = days.filter(d => att.get(d)?.certificate && 'EFH'.includes(codes[d] ?? '-'))
    return { ...p, codes, note, certificates }

    function codeOn(d: Day): DayCode | null {
      if (d < p.hireDate) return 'N'
      const away = abs.filter(a => covers(a, d))
      if (away.length) return away.some(a => a.kind === 'VACATION') ? 'V' : 'A'
      const kind = off.get(d), a = att.get(d)
      // the workbook's switch may leave these out of the count, worked or not: they need their own letter
      const holiday = kind === 'HOLIDAY' || (kind === 'ENTERED' && !!holidays.get(p.branchName)?.has(d))
      if (kind && a?.worked) return holiday ? 'X' : 'T'
      if (kind) return kind === 'BASE' ? 'E' : kind === 'HOLIDAY' ? 'H' : 'F'
      return a?.givenOff && !a.worked ? 'D' : null
    }
  })
}

// Days off still owed in the period as the workbook opens: roster only, 2 a week, holidays counting.
// Sorts Planejamento and drives the suggestions; the figure shown is the workbook's own formula.
export function pendingOf(p: PlanPerson, periodDays: Day[]): number {
  const codes = periodDays.map(d => p.codes[d])
  const available = codes.filter(c => !c || !'VAN'.includes(c)).length
  const given = codes.filter(c => c && 'EFHTX'.includes(c)).length
  return Math.ceil(available * 2 / 7) - given
}

// The last day up to which the attendance is in: every day until then has 90% or more of the
// planned work recorded. null: not even the first one. The plan can lag behind the roster: a day off
// given after it was generated is not missing work.
export function attendanceUntil(rows: AttendanceRow[], daysOff: DayOffRow[], days: Day[]): Day | null {
  const off = new Set(daysOff.map(o => `${o.code} ${o.day}`))
  const byDay = groupBy(rows.filter(r => r.plannedWork && !off.has(`${r.code} ${r.day}`)), r => r.day)
  let last: Day | null = null
  for (const d of days) {
    const planned = byDay.get(d) ?? []
    if (!planned.length || planned.filter(r => r.recorded).length < planned.length * 0.9) break
    last = d
  }
  return last
}
