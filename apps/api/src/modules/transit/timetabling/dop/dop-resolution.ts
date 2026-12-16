import type { DopPlanGaps, VehiclePlanLineSummary } from '@nyx/schemas'
import { inForceOn, type Window } from '../plan-validity'

// Shared by both DOP views: the days of the period and "which plan is in force on this day".
// Days are local midnights — DayType resolution reads local date parts, so a 'YYYY-MM-DD'
// parsed as UTC would shift every day back by one west of Greenwich.

export function parseDay(s: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s)
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null
}

export function formatDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function periodDates(from: Date, to: Date): Date[] {
  const dates: Date[] = []
  for (let d = new Date(from); d <= to; d.setDate(d.getDate() + 1)) dates.push(new Date(d))
  return dates
}

// `date` is a local midnight of the period; validity columns are @db.Date
export function inForce(p: Window, date: Date): boolean {
  return inForceOn(p, formatDay(date))
}

// non-DRAFT VehiclePlan for (dayType, line) in force on the date
export function findActivePlan<P extends { dayTypeId: string; validFrom: Date | null; validTo: Date | null; lines: { lineId: string }[] }>(
  plans: P[], dayTypeId: string, lineId: string, date: Date,
): P | null {
  return plans.find(p => p.dayTypeId === dayTypeId && inForce(p, date) && p.lines.some(l => l.lineId === lineId)) ?? null
}

// See DopPlanGaps. branchId: only the lines that operator runs on the base plan are left out.
export function findPlanGaps(
  plans:          { dayTypeId: string; baseDayTypeId: string | null; validFrom: Date | null; validTo: Date | null; lines: { lineId: string; summary: unknown }[] }[],
  lines:          { id: string; code: string }[],
  dates:          Date[],
  resolveDayType: (date: Date, lineId: string) => { id: string; name: string },
  branchId?:      string,
): DopPlanGaps {
  const noPlan  = new Map<string, DopPlanGaps['noPlan'][number]>()
  const leftOut = new Map<string, { dayTypeId: string; dayTypeName: string; codes: Set<string> }>()

  for (const date of dates) {
    const day      = formatDay(date)
    const active   = plans.filter(p => inForce(p, date))
    const reported = new Set<string>()
    for (const line of lines) {
      const dt      = resolveDayType(date, line.id)
      const ofType  = active.filter(p => p.dayTypeId === dt.id)
      if (!ofType.length) {
        if (reported.has(dt.id)) continue
        reported.add(dt.id)
        const cur = noPlan.get(dt.id)
        if (cur) { cur.days++; cur.to = day }
        else noPlan.set(dt.id, { dayTypeId: dt.id, dayTypeName: dt.name, days: 1, from: day, to: day })
        continue
      }
      if (ofType.some(p => p.lines.some(l => l.lineId === line.id))) continue
      const base = active.find(p => ofType.some(s => s.baseDayTypeId === p.dayTypeId) && p.lines.some(l => l.lineId === line.id))
      if (!base) continue
      const summary = base.lines.find(l => l.lineId === line.id)!.summary as VehiclePlanLineSummary | null
      if (branchId && !(summary?.byBranch ?? []).some(b => b.branchId === branchId)) continue
      const cur = leftOut.get(dt.id) ?? { dayTypeId: dt.id, dayTypeName: dt.name, codes: new Set<string>() }
      cur.codes.add(line.code)
      leftOut.set(dt.id, cur)
    }
  }
  return {
    noPlan:  [...noPlan.values()],
    leftOut: [...leftOut.values()].map(({ codes, ...g }) => ({ ...g, lineCodes: [...codes].sort() })),
  }
}
