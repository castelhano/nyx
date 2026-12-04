'use client'

import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import { Icons } from '@/lib/icons'
import { cn } from '@/lib/utils'
import { localToday } from '@/lib/plan-vigence'
import { WEEK, MONTHS, addDays, monthGrid } from '@/lib/calendar'

// One month of days (Monday-first) with a cursor and a day range selection: drag over the days,
// or the arrows (shift extends), Enter commits, Esc clears; PageUp / PageDown change the month.
// The screen decides what a day shows.

export interface DaySpan { from: string; to: string }

// the selection's days in order
export const spanOf = (r: DaySpan): [string, string] => (r.from < r.to ? [r.from, r.to] : [r.to, r.from])

export function useMonthCalendar(initial = localToday()) {
  const [month, setMonth]   = useState(initial.slice(0, 7))
  const [sel, setSel]       = useState<DaySpan | null>(null)
  const [cursor, setCursor] = useState(initial)
  const grid = useMemo(() => monthGrid(month), [month])
  // the cursor comes along, on the same day (or the month's last)
  const shiftMonth = (n: number) => {
    const d = new Date(`${month}-01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + n)
    const next = d.toISOString().slice(0, 7)
    d.setUTCMonth(d.getUTCMonth() + 1, 0)
    setMonth(next)
    setCursor(`${next}-${String(Math.min(Number(cursor.slice(8)), d.getUTCDate())).padStart(2, '0')}`)
  }
  const inSel = (d: string) => !!sel && d >= spanOf(sel)[0] && d <= spanOf(sel)[1]
  return { month, setMonth, shiftMonth, grid, sel, setSel, cursor, setCursor, inSel }
}

export type MonthCalendarState = ReturnType<typeof useMonthCalendar>

export function MonthCalendar({
  cal, selectable, onSelect, onCommit, onEscape, legend, hint, dayClassName, dayStyle, renderTag, renderDay,
}: {
  cal:           MonthCalendarState
  // dragging over the days selects them — the cursor moves with the arrows either way
  selectable:    boolean
  onSelect?:     (r: DaySpan) => void
  // the drag ended, or Enter — over the selection, or the cursor's day
  onCommit?:     (r: DaySpan) => void
  onEscape?:     () => void
  legend?:       ReactNode
  hint?:         ReactNode
  dayClassName?: (d: string) => string | false | undefined
  dayStyle?:     (d: string) => CSSProperties | undefined
  // beside the day's number
  renderTag?:    (d: string) => ReactNode
  renderDay?:    (d: string) => ReactNode
}) {
  const { month, setMonth, shiftMonth, grid, sel, setSel, cursor, setCursor, inSel } = cal
  const [dragging, setDragging] = useState(false)
  const today = localToday()

  const select = (r: DaySpan) => { setSel(r); onSelect?.(r) }

  // a drag ends wherever the mouse is let go
  useEffect(() => {
    if (!dragging) return
    const up = () => { setDragging(false); if (sel) onCommit?.(sel) }
    document.addEventListener('mouseup', up)
    return () => document.removeEventListener('mouseup', up)
  })

  // arrows move the cursor (shift extends the selection), Enter commits, Esc clears, PageUp /
  // PageDown change the month — not while a control has the focus
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const t = e.target as HTMLElement
      if (e.altKey || e.ctrlKey || e.metaKey || t.closest('input, select, textarea, [contenteditable="true"]')) return
      const delta = ({ ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 } as Record<string, number>)[e.key]
      if (e.key === 'PageUp' || e.key === 'PageDown') {
        e.preventDefault()
        shiftMonth(e.key === 'PageUp' ? -1 : 1)
      } else if (delta) {
        e.preventDefault()
        const next = addDays(cursor, delta)
        setCursor(next)
        if (!next.startsWith(month)) setMonth(next.slice(0, 7))
        select(e.shiftKey ? { from: sel?.from ?? cursor, to: next } : { from: next, to: next })
      } else if (e.key === 'Enter' && !t.closest('button, a')) {
        e.preventDefault()
        onCommit?.(sel ?? { from: cursor, to: cursor })
      } else if (e.key === 'Escape') {
        onEscape?.()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  })

  const [y, m] = month.split('-').map(Number)
  return (
    <div className="space-y-2 select-none">
      <div className="flex items-center gap-2">
        <button type="button" onClick={() => shiftMonth(-1)} title="Mês anterior (PageUp)" className="p-1 rounded hover:bg-muted"><Icons.ChevronLeft className="w-4 h-4" /></button>
        <span className="text-sm font-medium w-36 text-center">{MONTHS[m - 1]} {y}</span>
        <button type="button" onClick={() => shiftMonth(1)} title="Próximo mês (PageDown)" className="p-1 rounded hover:bg-muted"><Icons.ChevronRight className="w-4 h-4" /></button>
        <button type="button" onClick={() => setMonth(today.slice(0, 7))} className="text-xs text-muted-foreground hover:text-foreground ml-1">hoje</button>
        {legend && <div className="ml-auto flex flex-wrap gap-3 text-xs text-muted-foreground">{legend}</div>}
      </div>

      <div className="grid grid-cols-7 gap-1">
        {WEEK.map(w => <span key={w} className="text-xs text-muted-foreground text-center">{w}</span>)}
        {grid.map(d => (
          <div
            key={d}
            onMouseDown={() => { if (!selectable) return; setDragging(true); setCursor(d); select({ from: d, to: d }) }}
            onMouseEnter={() => { if (dragging && sel) { setCursor(d); select({ from: sel.from, to: d }) } }}
            style={dayStyle?.(d)}
            className={cn(
              'min-h-20 rounded-sm border p-1 space-y-0.5 text-xs cursor-pointer',
              d.startsWith(month) ? 'border-border' : 'border-transparent opacity-40',
              dayClassName?.(d),
              inSel(d) && 'ring-2 ring-ring bg-accent/30',
              d === today && 'border-primary',
              d === cursor && !inSel(d) && 'ring-1 ring-ring/60',
            )}
          >
            <div className="flex items-center justify-between gap-1">
              <span className={cn('tabular-nums', d === today && 'font-semibold text-primary')}>{Number(d.slice(8))}</span>
              {renderTag?.(d)}
            </div>
            {renderDay?.(d)}
          </div>
        ))}
      </div>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  )
}
