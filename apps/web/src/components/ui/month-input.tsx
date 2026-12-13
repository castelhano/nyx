'use client'

import { useEffect, useRef, useState } from 'react'
import { Icons } from '@/lib/icons'
import { cn } from '@/lib/utils'
import { MONTHS } from '@/lib/calendar'
import { localToday } from '@/lib/plan-vigence'

// 'YYYY-MM' in, 'YYYY-MM' out — stands in for <input type="month">, which Firefox doesn't render.
// Like the date fields: + / - step a month, T goes to the current month. Enter / Space / ↓ open
// the month grid (arrows move, Enter picks, Esc closes); Delete clears when `clearable`.

const SHORT = MONTHS.map(m => m.slice(0, 3))

function addMonths(ym: string, n: number): string {
  const [y, m] = ym.split('-').map(Number)
  const t = y * 12 + (m - 1) + n
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`
}

const valid = (v: string | null | undefined): v is string => !!v && /^\d{4}-\d{2}$/.test(v)

export function MonthInput({ value, onChange, clearable, disabled, className, title, placeholder = 'mês/ano' }: {
  value:        string | null | undefined
  onChange:     (month: string) => void   // '' only when cleared (clearable)
  clearable?:   boolean
  disabled?:    boolean
  className?:   string
  title?:       string
  placeholder?: string
}) {
  const current = localToday().slice(0, 7)
  const [open, setOpen]     = useState(false)
  const [cursor, setCursor] = useState(current)   // highlighted month in the grid
  const [pos, setPos]       = useState({ top: 0, left: 0 })
  const btnRef = useRef<HTMLButtonElement>(null)
  const popRef = useRef<HTMLDivElement>(null)

  const set = (v: string) => { if (v !== value) onChange(v) }

  function openGrid() {
    const r = btnRef.current!.getBoundingClientRect()
    setPos({ top: r.bottom + 4, left: Math.min(r.left, window.innerWidth - 232) })
    setCursor(valid(value) ? value : current)
    setOpen(true)
  }

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (!popRef.current?.contains(e.target as Node) && !btnRef.current?.contains(e.target as Node)) setOpen(false)
    }
    const close = () => setOpen(false)
    document.addEventListener('mousedown', onDown)
    window.addEventListener('scroll', close, true)
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('mousedown', onDown)
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('resize', close)
    }
  }, [open])

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.ctrlKey || e.metaKey || e.altKey) return
    const key = e.key.toLowerCase()
    const base = valid(value) ? value : current

    if (key === '+' || key === '-' || key === 't') {
      e.preventDefault()
      const next = key === 't' ? current : addMonths(base, key === '+' ? 1 : -1)
      set(next)
      setCursor(next)
      return
    }
    if (open) {
      const step = { arrowleft: -1, arrowright: 1, arrowup: -3, arrowdown: 3, pageup: -12, pagedown: 12 }[key]
      if (step) { e.preventDefault(); setCursor(c => addMonths(c, step)); return }
      if (key === 'enter' || key === ' ') { e.preventDefault(); set(cursor); setOpen(false); return }
      if (key === 'escape') { e.preventDefault(); e.stopPropagation(); setOpen(false); return }
      if (key === 'tab') setOpen(false)
      return
    }
    if (key === 'enter' || key === ' ' || key === 'arrowdown') { e.preventDefault(); openGrid(); return }
    if (clearable && (key === 'delete' || key === 'backspace')) { e.preventDefault(); set('') }
  }

  const year = Number(cursor.slice(0, 4))

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        disabled={disabled}
        title={title}
        onClick={() => (open ? setOpen(false) : openGrid())}
        onKeyDown={onKeyDown}
        className={cn(
          'h-8 inline-flex items-center justify-between gap-2 rounded-sm border border-input bg-input-bg px-2 text-sm tabular-nums text-left',
          'focus:outline-none focus:ring-1 focus:ring-ring',
          'disabled:cursor-not-allowed disabled:opacity-60',
          className,
        )}
      >
        {valid(value)
          ? <span>{SHORT[Number(value.slice(5)) - 1]}/{value.slice(0, 4)}</span>
          : <span className="text-muted-foreground">{placeholder}</span>}
        <Icons.CalendarDays className="w-3.5 h-3.5 shrink-0 text-muted-foreground" />
      </button>

      {open && (
        <div
          ref={popRef}
          style={{ top: pos.top, left: pos.left }}
          className="fixed z-50 w-56 rounded-md border border-border bg-popover p-2 shadow-lg text-sm"
          onMouseDown={e => e.preventDefault()}   // keep focus on the button, so the keys keep working
        >
          <div className="flex items-center justify-between mb-2">
            <button type="button" tabIndex={-1} onClick={() => setCursor(c => addMonths(c, -12))} className="p-1 rounded hover:bg-muted">
              <Icons.ChevronLeft className="w-4 h-4" />
            </button>
            <span className="font-medium tabular-nums">{year}</span>
            <button type="button" tabIndex={-1} onClick={() => setCursor(c => addMonths(c, 12))} className="p-1 rounded hover:bg-muted">
              <Icons.ChevronRight className="w-4 h-4" />
            </button>
          </div>
          <div className="grid grid-cols-3 gap-1">
            {SHORT.map((label, i) => {
              const ym = `${year}-${String(i + 1).padStart(2, '0')}`
              return (
                <button
                  key={ym}
                  type="button"
                  tabIndex={-1}
                  onClick={() => { set(ym); setOpen(false) }}
                  className={cn(
                    'h-8 rounded-sm hover:bg-muted',
                    ym === cursor && 'ring-1 ring-ring',
                    ym === value && 'bg-primary text-primary-foreground hover:bg-primary/90',
                    ym === current && ym !== value && 'font-semibold text-primary',
                  )}
                >
                  {label}
                </button>
              )
            })}
          </div>
          {clearable && (
            <button type="button" tabIndex={-1} onClick={() => { set(''); setOpen(false) }}
              className="mt-2 w-full h-7 rounded-sm text-xs text-muted-foreground hover:bg-muted">
              Limpar
            </button>
          )}
        </div>
      )}
    </>
  )
}
