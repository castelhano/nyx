'use client'

import { useEffect, useMemo, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Icons }            from '@/lib/icons'
import { AutoBreadcrumb }   from '@/core/AutoBreadcrumb'
import { usePageGuard }     from '@/core/usePageGuard'
import { Button }           from '@/components/ui/button'
import { Select }           from '@/components/ui/select'
import { MonthCalendar, spanOf, useMonthCalendar, type DaySpan } from '@/components/ui/month-calendar'
import { useTopbarActions } from '@/components/layout/topbar-actions-context'
import { useShortcut }      from '@/lib/keywatch'
import { apiFetch }         from '@/lib/auth'
import { useToast }         from '@/lib/toast-context'
import { useConfirm }       from '@/lib/confirm-context'
import { cn, extractError } from '@/lib/utils'

const ORIGIN  = 'apps/web/src/app/transit/line-calendar-exception/page'
const FORM_ID = 'line-calendar-exception-form'
const API     = '/transit/line-calendar-exception'

// "Troca tipos dia" (LineCalendarException) on a month calendar of a scope: each day with its
// DayType once the exceptions apply, the exceptions over the days they cover, the holidays
// (global and of the scope's empresas) with a warning where one has no exception. Drag over the
// days or press Enter for a new one; click one to edit it — the form slides over the calendar.

interface DayType  { id: string; code: string; name: string; color: string | null }
interface LineRef  { id: string; code: string; name?: string }
interface Exception {
  id: string; scopeId: string | null; notes: string | null
  validFrom: string; validTo: string | null
  sourceDayTypeId: string | null; overrideDayTypeId: string
  lines: LineRef[]
}
interface Calendar {
  days:       { date: string; dayTypeId: string; patternDayTypeId: string }[]
  dayTypes:   DayType[]
  exceptions: Exception[]
  holidays:   { id: string; date: string; name: string; branchName: string | null }[]
  lines:      (LineRef & { name: string })[]
}
interface Form {
  id: string | null; validFrom: string; validTo: string
  target: 'scope' | 'lines'; lineIds: string[]
  sourceDayTypeId: string; overrideDayTypeId: string; notes: string
}

const fmtDay  = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`
const fmtSpan = (e: { validFrom: string; validTo: string | null }) =>
  e.validTo === e.validFrom ? fmtDay(e.validFrom) : `${fmtDay(e.validFrom)}–${e.validTo ? fmtDay(e.validTo) : 'sem fim'}`
const isSunday = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay() === 0
const isMonday = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay() === 1
// a DayType color at low alpha, for a day's background / an exception's bar
const tint = (color: string | null | undefined, alpha: string) => (color ? `${color}${alpha}` : undefined)

export default function LineCalendarExceptionPage() {
  const router       = useRouter()
  const searchParams = useSearchParams()
  const queryClient  = useQueryClient()
  const { toast }    = useToast()
  const confirm      = useConfirm()
  const { guardNode, canCreate, canUpdate, canDelete } = usePageGuard('transit', 'line-calendar-exception')

  // ── scope ──
  const { data: scopes = [] } = useQuery<{ id: string; name: string }[]>({
    queryKey: ['transit', 'scope', 'calendar-exception-lookup'],
    queryFn:  async () => {
      const res = await apiFetch('/transit/scope?pageSize=200')
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(extractError(json))
      return json.data
    },
  })
  const scopeId = searchParams.get('scopeId') || scopes[0]?.id || ''
  const setScope = (id: string) => router.replace(`/transit/line-calendar-exception?scopeId=${id}`)

  // ── calendar ──
  const calendar = useMonthCalendar()
  const { grid, sel, setSel, cursor } = calendar
  const { data: cal, refetch } = useQuery<Calendar>({
    queryKey: ['transit', 'line-calendar-exception', 'calendar', scopeId, grid[0], grid[grid.length - 1]],
    queryFn:  async () => {
      const res = await apiFetch(`${API}/calendar/${scopeId}?from=${grid[0]}&to=${grid[grid.length - 1]}`)
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(extractError(json))
      return json
    },
    enabled: !!scopeId,
    placeholderData: (prev) => prev,
  })
  const dayOf   = useMemo(() => new Map((cal?.days ?? []).map(d => [d.date, d])), [cal])
  const typeOf  = useMemo(() => new Map((cal?.dayTypes ?? []).map(t => [t.id, t])), [cal])
  const sunday  = cal?.dayTypes.find(t => t.code === 'D') ?? null
  const changed = (d: string) => { const x = dayOf.get(d); return !!x && x.dayTypeId !== x.patternDayTypeId }
  // the exceptions acting on the day — a conditional one only where its source type is the day's
  const onDay = (d: string) => (cal?.exceptions ?? []).filter(e =>
    e.validFrom <= d && (!e.validTo || e.validTo >= d)
    && (!e.sourceDayTypeId || e.sourceDayTypeId === dayOf.get(d)?.patternDayTypeId))
  const holidaysOn = (d: string) => (cal?.holidays ?? []).filter(h => h.date === d)
  // a holiday the operation still runs as its weekday (Sunday already is one)
  const unhandled = (d: string) => holidaysOn(d).length > 0 && !changed(d) && !isSunday(d)

  // ── form ──
  const [form, setForm]     = useState<Form | null>(null)
  const [saving, setSaving] = useState(false)
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm(f => (f ? { ...f, [k]: v } : f))
  const editing  = form?.id ? cal?.exceptions.find(e => e.id === form.id) ?? null : null
  const readonly = form?.id ? !canUpdate : !canCreate

  const open = (e: Exception) => setForm({
    id: e.id, validFrom: e.validFrom, validTo: e.validTo ?? '',
    target: e.scopeId ? 'scope' : 'lines', lineIds: e.lines.map(l => l.id),
    sourceDayTypeId: e.sourceDayTypeId ?? '', overrideDayTypeId: e.overrideDayTypeId, notes: e.notes ?? '',
  })
  // a new one over the days — one holiday day comes filled in as a Sunday
  function create([from, to]: [string, string]) {
    if (!canCreate) return
    const holiday = from === to ? holidaysOn(from)[0] : undefined
    setForm({
      id: null, validFrom: from, validTo: to, target: 'scope', lineIds: [],
      sourceDayTypeId: '', overrideDayTypeId: holiday ? sunday?.id ?? '' : '', notes: holiday?.name ?? '',
    })
  }
  // a single day with one exception opens it; anything else starts a new one
  function commit(r: DaySpan) {
    const [a, b] = spanOf(r)
    const there = a === b ? onDay(a) : []
    if (there.length === 1) open(there[0])
    else create([a, b])
  }
  // a selection change moves a new one along
  function select(r: DaySpan) {
    if (form && !form.id) { const [a, b] = spanOf(r); setForm({ ...form, validFrom: a, validTo: b }) }
  }
  function close() { setForm(null); setSel(null) }
  // back to the saved exception, or drop the new one
  function reset() {
    setSel(null)
    if (editing) open(editing)
    else setForm(null)
  }

  async function send(path: string, method: 'POST' | 'PATCH' | 'DELETE', body: unknown, ok: string) {
    setSaving(true)
    try {
      const res  = await apiFetch(path, { method, ...(body ? { body: JSON.stringify(body) } : {}) })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(extractError(json))
      toast.success(ok)
      await refetch()
      // the DOP reads the day types
      void queryClient.invalidateQueries({ queryKey: ['transit', 'dop'] })
      return true
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Erro ao gravar')
      return false
    } finally {
      setSaving(false)
    }
  }

  async function handleSave(e?: React.FormEvent) {
    e?.preventDefault()
    if (!form || saving || readonly) return
    if (!form.overrideDayTypeId) { toast.error('Escolha o tipo de dia (Para)'); return }
    if (form.target === 'lines' && form.lineIds.length === 0) { toast.error('Escolha ao menos uma linha'); return }
    const body = {
      validFrom:         form.validFrom,
      validTo:           form.validTo || null,
      scopeId:           form.target === 'scope' ? scopeId : null,
      lineIds:           form.target === 'lines' ? form.lineIds : [],
      sourceDayTypeId:   form.sourceDayTypeId || null,
      overrideDayTypeId: form.overrideDayTypeId,
      notes:             form.notes,
    }
    const done = form.id
      ? await send(`${API}/${form.id}`, 'PATCH', body, 'Troca gravada')
      : await send(API, 'POST', body, 'Troca lançada')
    if (done) close()
  }

  async function handleDelete() {
    if (!editing) return
    const ok = await confirm({
      title:        'Excluir troca',
      description:  `${fmtSpan(editing)}${editing.notes ? ` — ${editing.notes}` : ''}`,
      confirmLabel: 'Excluir',
      variant:      'destructive',
    })
    if (ok && await send(`${API}/${editing.id}`, 'DELETE', null, 'Troca excluída')) close()
  }

  useTopbarActions([
    ...(canCreate ? [{ label: 'Nova', icon: Icons.Plus, onClick: () => create(spanOf(sel ?? { from: cursor, to: cursor })), primary: !form, keybind: 'ALT+N' }] : []),
    ...(form && !readonly ? [{ label: saving ? 'Gravar…' : 'Gravar', icon: Icons.Save, type: 'submit' as const, form: FORM_ID, primary: true, disabled: saving, keybind: 'ALT+G' }] : []),
  ], [canCreate, form, readonly, saving, sel, cursor, cal])
  useShortcut('alt+n', () => create(spanOf(sel ?? { from: cursor, to: cursor })), { desc: 'Nova troca', icon: Icons.Plus, origin: ORIGIN, context: 'all' })
  useShortcut('alt+g', () => void handleSave(), { desc: 'Gravar troca', icon: Icons.Save, origin: ORIGIN, context: 'all' })
  useShortcut('alt+v', () => router.push('/transit'), { desc: 'Voltar', icon: Icons.ArrowLeft, origin: ORIGIN, context: 'all' })
  useShortcut('alt+l', reset, { display: false, origin: ORIGIN })

  if (guardNode) return guardNode
  const monthExceptions = cal?.exceptions ?? []
  const monthHolidays   = (cal?.holidays ?? []).filter(h => h.date.startsWith(calendar.month))

  return (
    <div className="p-6 space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <AutoBreadcrumb domain="transit" resource="line-calendar-exception" />
        <label className="space-y-1 w-64">
          <span className="text-xs text-muted-foreground">Escopo</span>
          <Select value={scopeId} onChange={e => setScope(e.target.value)} size="sm">
            {scopes.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
          </Select>
        </label>
      </div>

      {/* the form floats over the page's right side, topbar to bottom, instead of squeezing the calendar */}
      <div className="relative">
        <MonthCalendar
          cal={calendar} selectable={canCreate} onSelect={select} onCommit={commit} onEscape={close}
          legend={<>
            {(cal?.dayTypes ?? []).map(t => (
              <span key={t.id} className="flex items-center gap-1">
                <span className="w-3 h-3 rounded-sm" style={{ backgroundColor: tint(t.color, '66') }} />{t.name}
              </span>
            ))}
            <span className="flex items-center gap-1"><Icons.AlertTriangle className="w-3 h-3 text-amber-500" />feriado sem troca</span>
          </>}
          hint={canCreate && 'Arraste sobre os dias ou use as setas (shift seleciona vários) e Enter para lançar · clique numa troca para editar · PageUp/PageDown troca o mês · Esc fecha.'}
          dayClassName={d => cn('min-h-24', changed(d) && 'border-2')}
          dayStyle={d => {
            if (!changed(d)) return undefined
            const t = typeOf.get(dayOf.get(d)!.dayTypeId)
            return { backgroundColor: tint(t?.color, '1f'), borderColor: tint(t?.color, '99') }
          }}
          renderTag={d => {
            const t = typeOf.get(dayOf.get(d)?.dayTypeId ?? '')
            if (!t) return null
            return <span className={cn('text-[10px] font-medium', changed(d) && 'font-bold')} style={{ color: t.color ?? undefined }} title={t.name}>{t.code}</span>
          }}
          renderDay={d => <>
            {holidaysOn(d).map(h => (
              <p key={h.id} className="flex items-center gap-0.5 truncate text-[10px] text-sky-600 dark:text-sky-400" title={`${h.name}${h.branchName ? ` (${h.branchName})` : ''}`}>
                {unhandled(d) && <Icons.AlertTriangle className="w-3 h-3 shrink-0 text-amber-500" />}
                <span className="truncate">{h.name}</span>
              </p>
            ))}
            {onDay(d).map(e => {
              const t = typeOf.get(e.overrideDayTypeId)
              // agenda style: the text where the exception starts and at each week's start
              const label = d === e.validFrom || isMonday(d) || d === grid[0]
              const text  = `${e.scopeId ? '' : `${e.lines.length} linha${e.lines.length === 1 ? '' : 's'} · `}${e.notes || `→ ${t?.name ?? ''}`}`
              return (
                <button
                  key={e.id} type="button"
                  onMouseDown={ev => ev.stopPropagation()}
                  onClick={() => open(e)}
                  title={`${fmtSpan(e)} · ${t?.name ?? ''}${e.notes ? ` · ${e.notes}` : ''}${e.scopeId ? '' : ` · ${e.lines.map(l => l.code).join(', ')}`}`}
                  className={cn('block h-4 w-full truncate rounded-sm px-1 text-left text-[11px] leading-4', !e.scopeId && 'border border-dashed', form?.id === e.id && 'ring-1 ring-primary')}
                  style={{ backgroundColor: tint(t?.color, '40'), borderColor: tint(t?.color, 'cc') }}
                >
                  {label ? text : ''}
                </button>
              )
            })}
          </>}
        />

        {form && cal && (
          <ExceptionPanel
            key={form.id ?? 'new'} form={form} set={set} cal={cal} readonly={readonly} saving={saving}
            canDelete={!!editing && canDelete} onSubmit={handleSave} onDelete={handleDelete} onClose={close}
          />
        )}
      </div>

      <div className="grid gap-6 lg:grid-cols-2 items-start">
        <section className="space-y-1">
          <h2 className="text-sm font-medium">Trocas no período</h2>
          {monthExceptions.length === 0 && <p className="text-xs text-muted-foreground">Nenhuma troca.</p>}
          {monthExceptions.map(e => {
            const t = typeOf.get(e.overrideDayTypeId)
            return (
              <button key={e.id} type="button" onClick={() => open(e)}
                className={cn('w-full flex items-baseline gap-2 rounded-sm px-2 py-1 text-left text-sm hover:bg-muted', form?.id === e.id && 'bg-muted')}>
                <span className="tabular-nums text-muted-foreground w-28 shrink-0">{fmtSpan(e)}</span>
                <span className="truncate">{e.notes || '—'}</span>
                <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                  {e.sourceDayTypeId ? `${typeOf.get(e.sourceDayTypeId)?.code} → ` : '→ '}
                  <span className="font-medium" style={{ color: t?.color ?? undefined }}>{t?.name}</span>
                  {!e.scopeId && ` · ${e.lines.length} linha${e.lines.length === 1 ? '' : 's'}`}
                </span>
              </button>
            )
          })}
        </section>

        <section className="space-y-1">
          <h2 className="text-sm font-medium">Feriados do mês</h2>
          {monthHolidays.length === 0 && <p className="text-xs text-muted-foreground">Nenhum feriado cadastrado.</p>}
          {monthHolidays.map(h => (
            <div key={h.id} className="flex items-baseline gap-2 rounded-sm px-2 py-1 text-sm">
              <span className="tabular-nums text-muted-foreground w-28 shrink-0">{fmtDay(h.date)}</span>
              <span className="truncate">{h.name}{h.branchName && <span className="text-muted-foreground"> · {h.branchName}</span>}</span>
              <span className="ml-auto shrink-0 text-xs">
                {unhandled(h.date) ? (
                  canCreate
                    ? <button type="button" onClick={() => create([h.date, h.date])} className="text-amber-600 dark:text-amber-400 hover:underline">sem troca — criar</button>
                    : <span className="text-amber-600 dark:text-amber-400">sem troca</span>
                ) : (
                  <span className="text-muted-foreground">{changed(h.date) ? `como ${typeOf.get(dayOf.get(h.date)!.dayTypeId)?.name}` : 'domingo'}</span>
                )}
              </span>
            </div>
          ))}
        </section>
      </div>
    </div>
  )
}

function ExceptionPanel({ form, set, cal, readonly, saving, canDelete, onSubmit, onDelete, onClose }: {
  form: Form; set: <K extends keyof Form>(k: K, v: Form[K]) => void; cal: Calendar
  readonly: boolean; saving: boolean; canDelete: boolean
  onSubmit: (e?: React.FormEvent) => void; onDelete: () => void; onClose: () => void
}) {
  // ';' splits the search into several terms ("203;410") — a line shows when it matches any
  const [search, setSearch] = useState('')
  const terms    = search.toLowerCase().split(';').map(t => t.trim()).filter(Boolean)
  const shown    = cal.lines.filter(l => !terms.length || terms.some(t => l.code.toLowerCase().includes(t) || l.name.toLowerCase().includes(t)))
  const selected = new Set(form.lineIds)
  // lines of the exception outside this scope's list stay selected, shown apart
  const others   = form.lineIds.filter(id => !cal.lines.some(l => l.id === id))
  const toggle   = (id: string) => set('lineIds', selected.has(id) ? form.lineIds.filter(x => x !== id) : [...form.lineIds, id])
  const setShown = (on: boolean) => {
    const ids = new Set(shown.map(l => l.id))
    set('lineIds', on ? [...new Set([...form.lineIds, ...ids])] : form.lineIds.filter(id => !ids.has(id)))
  }

  // Esc inside the panel's fields closes it too
  useEffect(() => {
    function onKey(e: KeyboardEvent) { if (e.key === 'Escape' && (e.target as HTMLElement).closest('[data-exception-panel]')) onClose() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  })

  const field = 'h-8 w-full border border-input rounded-sm text-sm bg-input-bg px-2'
  return (
    <form
      id={FORM_ID} onSubmit={onSubmit} data-exception-panel
      className="fixed top-14 bottom-2 right-2 z-30 flex w-full max-w-md flex-col rounded-lg border border-border bg-card shadow-2xl"
    >
      <div className="flex items-center justify-between border-b border-border px-4 py-3">
        <h2 className="text-sm font-medium">{form.id ? 'Troca de tipo de dia' : 'Nova troca de tipo de dia'}</h2>
        <button type="button" onClick={onClose} className="text-muted-foreground hover:text-foreground"><Icons.X className="w-4 h-4" /></button>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
        <div className="grid grid-cols-2 gap-2">
          <label className="space-y-1">
            <span className="text-xs text-muted-foreground">Início</span>
            <input type="date" value={form.validFrom} disabled={readonly} autoFocus required
              onChange={e => { set('validFrom', e.target.value); if (form.validTo && e.target.value > form.validTo) set('validTo', e.target.value) }}
              className={field} />
          </label>
          <label className="space-y-1">
            <span className="text-xs text-muted-foreground">Fim <span className="text-[10px]">(vazio = sem fim)</span></span>
            <input type="date" value={form.validTo} min={form.validFrom} disabled={readonly} onChange={e => set('validTo', e.target.value)} className={field} />
          </label>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <label className="space-y-1">
            <span className="text-xs text-muted-foreground">De</span>
            <Select value={form.sourceDayTypeId} onChange={e => set('sourceDayTypeId', e.target.value)} size="sm" disabled={readonly}>
              <option value="">Todos os dias</option>
              {cal.dayTypes.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
            </Select>
          </label>
          <label className="space-y-1">
            <span className="text-xs text-muted-foreground">Para</span>
            <Select value={form.overrideDayTypeId} onChange={e => set('overrideDayTypeId', e.target.value)} size="sm" disabled={readonly} required>
              <option value="">Selecione…</option>
              {cal.dayTypes.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
            </Select>
          </label>
        </div>

        <label className="block space-y-1">
          <span className="text-xs text-muted-foreground">Observações</span>
          <textarea value={form.notes} onChange={e => set('notes', e.target.value)} rows={2} readOnly={readonly}
            className="w-full border border-input rounded-sm text-sm bg-input-bg px-2 py-1" />
        </label>

        <div className="space-y-1">
          <span className="text-xs text-muted-foreground">Aplica a</span>
          <div className="flex rounded-sm border border-border overflow-hidden text-sm">
            {(['scope', 'lines'] as const).map(k => (
              <button key={k} type="button" disabled={readonly} onClick={() => set('target', k)}
                className={cn('flex-1 h-8 cursor-pointer', form.target === k ? 'bg-accent text-accent-foreground' : 'hover:bg-muted')}>
                {k === 'scope' ? 'Escopo inteiro' : `Linhas${form.lineIds.length ? ` (${form.lineIds.length})` : ''}`}
              </button>
            ))}
          </div>
          {form.target === 'scope' && <p className="text-[11px] text-muted-foreground">Todas as linhas do escopo, inclusive as criadas depois.</p>}
        </div>

        {form.target === 'lines' && (
          <div className="flex min-h-64 flex-1 flex-col gap-1.5">
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Icons.Search className="absolute left-2 top-2 w-4 h-4 text-muted-foreground" />
                <input
                  value={search} onChange={e => setSearch(e.target.value)} placeholder="Filtrar linhas (203;410) — Enter marca"
                  onKeyDown={e => {
                    // Enter marks every line shown and clears the search for the next ones — not the form's submit
                    if (e.key !== 'Enter') return
                    e.preventDefault()
                    if (readonly || shown.length === 0) return
                    setShown(true)
                    setSearch('')
                  }}
                  className={cn(field, 'pl-7')}
                />
              </div>
              {!readonly && <>
                <button type="button" onClick={() => setShown(true)} className="text-xs text-muted-foreground hover:text-foreground">todas</button>
                <button type="button" onClick={() => setShown(false)} className="text-xs text-muted-foreground hover:text-foreground">nenhuma</button>
              </>}
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto rounded-sm border border-border p-1">
              <div className="grid grid-cols-2 gap-x-2">
                {shown.map(l => (
                  <label key={l.id} className={cn('flex items-baseline gap-1.5 rounded-sm px-1.5 py-1 text-sm cursor-pointer hover:bg-muted', selected.has(l.id) && 'bg-accent/40')}>
                    <input type="checkbox" checked={selected.has(l.id)} disabled={readonly} onChange={() => toggle(l.id)} className="translate-y-0.5" />
                    <span className="font-medium tabular-nums">{l.code}</span>
                    <span className="truncate text-[11px] text-muted-foreground" title={l.name}>{l.name}</span>
                  </label>
                ))}
              </div>
              {shown.length === 0 && <p className="p-2 text-xs text-muted-foreground">Nenhuma linha.</p>}
            </div>
            {others.length > 0 && <p className="text-[11px] text-muted-foreground">+ {others.length} linha(s) de outro escopo.</p>}
          </div>
        )}
      </div>

      <div className="flex items-center gap-2 border-t border-border px-4 py-3">
        {canDelete && !readonly && (
          <Button type="button" size="sm" variant="ghost" onClick={onDelete} className="text-destructive">
            <Icons.Trash2 className="w-4 h-4" /> Excluir
          </Button>
        )}
        <div className="ml-auto flex gap-2">
          <Button type="button" size="sm" variant="outline" onClick={onClose}>Fechar</Button>
          {!readonly && <Button type="submit" size="sm" disabled={saving}>{saving ? 'Gravando…' : 'Gravar'}</Button>}
        </div>
      </div>
    </form>
  )
}
