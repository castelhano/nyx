import type { DopDayTypeCount, DopPlanGaps } from '@nyx/schemas'
import { Icons } from '@/lib/icons'

const dayMonth = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`
const plural   = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

// The period's days per DayType, each with what its vehicle plans leave out of the report
// (DopPlanGaps) — shared by the Veículos and Escala views
export function PeriodDayTypes({ calendar, gaps }: { calendar: DopDayTypeCount[]; gaps: DopPlanGaps }) {
  const inCalendar = new Set(calendar.map(dt => dt.dayTypeId))
  // day types only some lines switch to aren't in the Scope's calendar, but may still lack a plan
  const others = [...new Map([...gaps.noPlan, ...gaps.leftOut].filter(g => !inCalendar.has(g.dayTypeId)).map(g => [g.dayTypeId, g.dayTypeName]))]

  const notices = (dayTypeId: string) => {
    const noPlan  = gaps.noPlan.find(g => g.dayTypeId === dayTypeId)
    const leftOut = gaps.leftOut.find(g => g.dayTypeId === dayTypeId)
    return (
      <>
        {noPlan && (
          <span
            className="flex items-center gap-1 rounded-sm px-2 py-0.5 font-medium bg-destructive/15 text-destructive"
            title={`${noPlan.from === noPlan.to ? `Dia ${dayMonth(noPlan.from)}` : `${plural(noPlan.days, 'dia', 'dias')} entre ${dayMonth(noPlan.from)} e ${dayMonth(noPlan.to)}`} sem plano de veículos ativo para ${noPlan.dayTypeName} — contam como zero nos totais`}
          >
            <Icons.AlertTriangle className="w-3.5 h-3.5" />
            {plural(noPlan.days, 'dia', 'dias')} sem plano ativo
          </span>
        )}
        {leftOut && (
          <span
            className="flex items-center gap-1 text-muted-foreground"
            title={`Rodam no plano base e não estão no de ${leftOut.dayTypeName}: ${leftOut.lineCodes.join(', ')}`}
          >
            <Icons.Info className="w-3.5 h-3.5" />
            {plural(leftOut.lineCodes.length, 'linha fora', 'linhas fora')}
          </span>
        )}
      </>
    )
  }

  return (
    <>
      {calendar.map(dt => (
        <span key={dt.dayTypeId} className="flex items-center gap-1.5">
          <span><span className="font-medium">{dt.days}</span> <span className="text-muted-foreground">{dt.dayTypeName.toLowerCase()}</span></span>
          {notices(dt.dayTypeId)}
        </span>
      ))}
      {others.map(([id, name]) => (
        <span key={id} className="flex items-center gap-1.5">
          <span className="text-muted-foreground">{name.toLowerCase()}</span>
          {notices(id)}
        </span>
      ))}
    </>
  )
}
