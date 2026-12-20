import type { DayType } from '@nyx/schemas'
import type { DayTypeService } from '../day-type/day-type.service'
import { findActivePlan, periodDates } from './dop-resolution'

// The days of a month with the plans in force, for the managing body's workbooks (DOP AMTU, FU)

export type BaseGroup = 'DU' | 'SAB' | 'DOM'

// The consortium's companies, by ScopeOperator.abbr; null: not one of them
export type ConsortiumCompany = 'RC' | 'CB' | 'IT' | 'VPAR'
const COMPANY_BY_ABBR: Record<string, ConsortiumCompany> = {
  RC: 'RC', RAPIDO: 'RC', CB: 'CB', CARIBUS: 'CB', IT: 'IT', INTEGRACAO: 'IT', VP: 'VPAR', VPAR: 'VPAR',
}
export const consortiumCompany = (abbr: string): ConsortiumCompany | null =>
  COMPANY_BY_ABBR[abbr.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toUpperCase()] ?? null

interface PlanWindow { id: string; dayTypeId: string; validFrom: Date | null; validTo: Date | null; lines: { lineId: string }[] }

export interface MonthDay<P> {
  key:       string           // DU, SAB or DOM; the DayType's id on a special one (Férias)
  base:      BaseGroup        // the one a special day type stands for that day
  dayType:   DayType
  planOf:    Map<string, P>   // lineId → its plan
  signature: string           // the same on the days with the same plans
}

// `month`: YYYY-MM. Which plan each line runs, day by day — as DOP resolves it
export async function monthDays<P extends PlanWindow>(
  dayTypes: DayTypeService, scopeId: string, month: string, lineIds: string[], plans: P[],
): Promise<MonthDay<P>[]> {
  const { from, to } = monthRange(month)
  const [scopeDays, resolveDayType] = await Promise.all([
    dayTypes.resolveScopeDays(from, to, scopeId),
    dayTypes.buildDayTypeResolver(from, to, lineIds),
  ])
  return periodDates(from, to).map((date, i) => {
    const planOf = new Map<string, P>()
    for (const lineId of lineIds) {
      const plan = findActivePlan(plans, resolveDayType(date, lineId).id, lineId, date)
      if (plan) planOf.set(lineId, plan)
    }
    const { dayType, pattern } = scopeDays[i]
    return {
      key: baseGroup(dayType) ?? dayType.id, base: baseGroup(dayType) ?? baseGroup(pattern) ?? 'DU', dayType, planOf,
      signature: [...planOf].map(([lineId, p]) => `${lineId}:${p.id}`).join(),
    }
  })
}

export function monthRange(month: string): { from: Date; to: Date } {
  const [year, m] = month.split('-').map(Number)
  return { from: new Date(year, m - 1, 1), to: new Date(year, m, 0) }
}

// the group of a day type, by the weekdays it covers; null: none of the three
function baseGroup(dayType: DayType): BaseGroup | null {
  const pattern = dayType.pattern
  if (pattern?.type !== 'weekdays') return null
  if (pattern.days.some(d => d <= 5)) return 'DU'
  return pattern.days.includes(6) ? 'SAB' : 'DOM'
}
