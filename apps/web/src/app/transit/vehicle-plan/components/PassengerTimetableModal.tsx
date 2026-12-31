'use client'

import { useEffect, useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import type { PassengerTimetableOptions, PassengerTimetableRequest } from '@nyx/schemas'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select } from '@/components/ui/select'
import { apiFetch } from '@/lib/auth'
import { Icons } from '@/lib/icons'
import { useShortcutContext } from '@/lib/keywatch'
import { useToast } from '@/lib/toast-context'
import { cn, extractError } from '@/lib/utils'
import { LinePicker } from './LinePicker'

// The passenger's departure sheets, one page per line (docs/architecture/transit/passenger-timetable.md).
// The user picks a day; the plans are the approved ones in force on it.

function today(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

const brDate = (day: string) => day.split('-').reverse().join('/')

export function PassengerTimetableModal({ onClose }: { onClose: () => void }) {
  useShortcutContext('passenger_timetable_md')
  const { toast } = useToast()
  const [date, setDate]           = useState(today)
  const [scopeChoice, setScopeId] = useState('')
  // null = the day's defaults, until the user changes one
  const [dayTypeChoice, setDayTypeIds] = useState<Set<string> | null>(null)
  const [selected, setSelected]        = useState<Set<string>>(new Set())
  const [exporting, setExporting]      = useState(false)

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onClose])

  const { data: options, isLoading, isError, isPlaceholderData } = useQuery<PassengerTimetableOptions>({
    queryKey: ['transit', 'passenger-timetable', 'options', date, scopeChoice],
    enabled:  !!date,
    staleTime: 0,
    placeholderData: keepPreviousData,
    queryFn:  async () => {
      const res = await apiFetch(`/transit/passenger-timetable/options?date=${date}${scopeChoice ? `&scopeId=${scopeChoice}` : ''}`)
      if (!res.ok) throw new Error(extractError(await res.json().catch(() => ({}))))
      return res.json()
    },
  })

  const dayTypes   = options?.dayTypes ?? []
  const dayTypeIds = new Set(dayTypes.filter(d => d.plan && (dayTypeChoice ? dayTypeChoice.has(d.id) : d.isDefault)).map(d => d.id))
  // Férias prints in the place of Útil
  const replacedBy = new Map(dayTypes.filter(d => d.replacesId && dayTypeIds.has(d.id)).map(d => [d.replacesId!, d.name]))

  const lines = (options?.lines ?? []).map(l => {
    const runs  = l.dayTypeIds.some(id => dayTypeIds.has(id))
    const names = [l, ...l.variants].map(v => `${v.code} ${v.name}`).join(' + ')
    return { id: l.id, code: l.code, name: l.name, variants: l.variants, disabled: !runs, title: runs ? names : `${names} — sem viagens nos tipos de dia marcados` }
  })
  const lineIds = lines.filter(l => !l.disabled && selected.has(l.id)).map(l => l.id)

  function toggleDayType(id: string) {
    const next = new Set(dayTypeIds)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setDayTypeIds(next)
  }

  const ready = !!date && !!options?.scopeId && !isPlaceholderData && !isError && dayTypeIds.size > 0 && lineIds.length > 0

  async function handleExport() {
    if (!ready || !options?.scopeId) return
    setExporting(true)
    try {
      const body: PassengerTimetableRequest = { scopeId: options.scopeId, date, dayTypeIds: [...dayTypeIds], lineIds }
      const res = await apiFetch('/transit/passenger-timetable/export', { method: 'POST', body: JSON.stringify(body) })
      if (!res.ok) throw new Error(extractError(await res.json().catch(() => ({}))))
      const name = /filename="(.+?)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? 'horarios.pdf'
      const url  = URL.createObjectURL(await res.blob())
      Object.assign(document.createElement('a'), { href: url, download: name }).click()
      URL.revokeObjectURL(url)
      onClose()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Falha ao gerar o PDF')
    } finally {
      setExporting(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div className="absolute inset-0 bg-black/40" onClick={onClose} />
      <div className="relative z-10 bg-card border border-border rounded-lg shadow-xl w-full max-w-2xl mx-4 max-h-[85vh] flex flex-col">
        <div className="flex items-center justify-between px-6 py-4 border-b border-border">
          <h2 className="text-base font-semibold">Horários Corridos</h2>
          <button onClick={onClose} className="p-1 rounded hover:bg-accent text-muted-foreground hover:text-accent-foreground">
            <Icons.X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-4 space-y-3">
          <div className="flex items-center gap-3 text-sm">
            <label htmlFor="timetable-date" className="font-medium">Planos em vigor em</label>
            <Input
              id="timetable-date"
              size="sm"
              type="date"
              value={date}
              // each day has its own default day types
              onChange={e => { setDate(e.target.value); setDayTypeIds(null) }}
              className="max-w-40"
            />
            {(options?.scopes.length ?? 0) > 1 && (
              <Select
                size="sm"
                value={options?.scopeId ?? ''}
                onChange={e => { setScopeId(e.target.value); setDayTypeIds(null); setSelected(new Set()) }}
              >
                {options?.scopes.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
              </Select>
            )}
          </div>

          <div className="rounded-sm border border-border divide-y divide-border text-sm">
            {dayTypes.map(d => (
              <label key={d.id} className={cn('flex items-center gap-3 px-3 py-1.5', d.plan ? 'cursor-pointer' : 'opacity-50')}>
                <input type="checkbox" checked={dayTypeIds.has(d.id)} disabled={!d.plan} onChange={() => toggleDayType(d.id)} />
                <span className="w-24 shrink-0">{d.name}</span>
                <span className="text-xs text-muted-foreground truncate">
                  {!d.plan
                    ? 'Sem plano aprovado nesta data'
                    : [d.plan.description, d.plan.validFrom && `desde ${brDate(d.plan.validFrom)}`].filter(Boolean).join(' · ')}
                </span>
                {dayTypeIds.has(d.id) && replacedBy.has(d.id) && (
                  <span className="ml-auto shrink-0 text-xs text-amber-700 dark:text-amber-400">{replacedBy.get(d.id)} entra no lugar</span>
                )}
              </label>
            ))}
          </div>

          {isError && <p className="text-sm text-destructive">Falha ao carregar os planos desta data</p>}

          <LinePicker lines={lines} isLoading={isLoading} selected={selected} onChange={setSelected} />
        </div>

        <div className="flex items-center justify-end gap-2 px-6 py-4 border-t border-border">
          <Button variant="ghost" onClick={onClose}>Cancelar</Button>
          <Button onClick={() => void handleExport()} disabled={!ready || exporting}>
            {exporting ? 'Gerando…' : 'Gerar PDF'}
          </Button>
        </div>
      </div>
    </div>
  )
}
