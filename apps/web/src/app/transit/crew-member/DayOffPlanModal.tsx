'use client'

import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useQuery } from '@tanstack/react-query'
import { dayOffPlanSchema, type CrewSyncSourceInfo } from '@nyx/schemas'
import { Button } from '@/components/ui/button'
import { apiFetch } from '@/lib/auth'
import { Icons } from '@/lib/icons'
import { useShortcut, useShortcutContext } from '@/lib/keywatch'
import { localToday } from '@/lib/plan-vigence'
import { httpError, httpRetry } from '@/lib/query'
import { extractError } from '@/lib/utils'

const CONTEXT = 'day_off_plan_md'
const ORIGIN  = 'apps/web/src/app/transit/crew-member/DayOffPlanModal.tsx'

function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}
const mondayOf = (day: string) => addDays(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7))
const monthOf  = (day: string) => {
  const [y, m] = day.split('-').map(Number)
  return { from: `${day.slice(0, 7)}-01`, to: new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10) }
}
const ddmm = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`

// "Planejar folgas": downloads the week's day-off workbook, built from Globus
// (docs/architecture/transit/day-off-plan.md)
export function DayOffPlanModal({ onClose }: { onClose: () => void }) {
  useShortcutContext(CONTEXT, 'Atalhos — Planejar folgas')
  const nextWeek = addDays(mondayOf(localToday()), 7)
  const [weekStart, setWeekStart] = useState(nextWeek)
  // null: the whole month of the week's Monday
  const [typed, setTyped] = useState<{ from: string; to: string } | null>(null)
  // null: every branch
  const [branchPick, setBranchPick] = useState<string[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const { data: branches, error: branchesError } = useQuery({
    queryKey: ['transit', 'crew-member', 'sync', 'sources'],
    queryFn: async (): Promise<CrewSyncSourceInfo[]> => {
      const res = await apiFetch('/transit/crew-member/sync/sources')
      if (!res.ok) throw httpError(res.status)
      return res.json()
    },
    retry:  httpRetry,
    select: sources => sources.find(s => s.key === 'GLOBUS')?.branches ?? [],
  })
  const branchIds = branchPick ?? branches?.map(b => b.id) ?? []
  const period = typed ?? (weekStart ? monthOf(weekStart) : { from: '', to: '' })
  const check = dayOffPlanSchema.safeParse({ branchIds, ...period, weekStart })
  const problem = check.success || !branches ? null : check.error.issues[0].message

  async function download() {
    if (!check.success || busy) return
    setBusy(true)
    setError(null)
    try {
      const res = await apiFetch('/transit/crew-member/day-off-plan', { method: 'POST', body: JSON.stringify(check.data) })
      if (!res.ok) throw new Error(extractError(await res.json().catch(() => ({}))))
      const url = URL.createObjectURL(await res.blob())
      Object.assign(document.createElement('a'), { href: url, download: `folgas-semana-${weekStart}.ods` }).click()
      URL.revokeObjectURL(url)
      onClose()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  function reset() {
    setWeekStart(nextWeek)
    setTyped(null)
    setBranchPick(null)
    setError(null)
  }

  useShortcut('alt+g', () => void download(), { desc: 'Gerar planilha', icon: Icons.Download, context: CONTEXT, origin: ORIGIN })
  useShortcut('alt+v', () => { if (!busy) onClose() }, { desc: 'Fechar', icon: Icons.ArrowLeft, context: CONTEXT, origin: ORIGIN })
  useShortcut('alt+l', reset, { desc: 'Restaurar', icon: Icons.RotateCcw, context: CONTEXT, origin: ORIGIN, display: false })

  useEffect(() => {
    function onKey(e: KeyboardEvent) { if (e.key === 'Escape' && !busy) onClose() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose, busy])

  const field = 'h-9 w-full border border-input rounded-sm bg-input-bg px-2 text-sm'
  const shown = error ?? (branchesError ? 'Não foi possível consultar as filiais' : problem)

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div className="absolute inset-0 bg-black/40" onClick={() => !busy && onClose()} />
      <div className="relative z-10 bg-card border border-border rounded-lg shadow-xl w-full max-w-lg mx-4 max-h-[90vh] flex flex-col">
        <header className="px-6 pt-5 pb-3 border-b border-border flex items-center gap-2">
          <Icons.CalendarDays className="w-4 h-4 text-muted-foreground" />
          <h2 className="text-base font-semibold">Planejar folgas</h2>
        </header>

        <div className="overflow-auto px-6 py-4 space-y-4 min-h-0">
          <label className="block space-y-1">
            <span className="text-sm">Semana a planejar</span>
            <input type="date" autoFocus value={weekStart} className={field}
              onChange={e => setWeekStart(e.target.value && mondayOf(e.target.value))} />
            {weekStart && <span className="block text-xs text-muted-foreground">Segunda {ddmm(weekStart)} a domingo {ddmm(addDays(weekStart, 6))}</span>}
          </label>
          <fieldset>
            <legend className="text-sm mb-1">Período da cota</legend>
            <div className="flex items-center gap-2">
              <input type="date" aria-label="Início do período" value={period.from} onChange={e => setTyped({ ...period, from: e.target.value })} className={field} />
              <span className="text-sm text-muted-foreground">a</span>
              <input type="date" aria-label="Fim do período" value={period.to} onChange={e => setTyped({ ...period, to: e.target.value })} className={field} />
            </div>
          </fieldset>
          <fieldset className="space-y-1">
            <legend className="text-sm mb-1">Empresas</legend>
            {branches?.length === 0 && <p className="text-xs text-muted-foreground">Nenhuma filial do Globus no seu acesso.</p>}
            {branches?.map(b => (
              <label key={b.id} className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={branchIds.includes(b.id)} onChange={e => setBranchPick(e.target.checked ? [...branchIds, b.id] : branchIds.filter(x => x !== b.id))} />
                {b.name}
              </label>
            ))}
          </fieldset>
          {shown && <p className="flex gap-2 text-sm text-destructive"><Icons.AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />{shown}</p>}
          <p className="text-xs text-muted-foreground">Lê a escala e as folgas no Globus e gera um ODS novo, com folgas sugeridas pela sobra de cada dia. Antes de gerar, feche no Globus a escala da semana e lance as folgas da anterior.</p>
        </div>

        <footer className="flex items-center justify-end gap-3 px-6 py-3 border-t border-border">
          <Button type="button" variant="outline" size="sm" onClick={onClose} disabled={busy}>Cancelar</Button>
          <Button type="button" size="sm" onClick={() => void download()} disabled={busy || !check.success}>
            {busy ? <Icons.Loader2 className="w-4 h-4 animate-spin" /> : <Icons.Download className="w-4 h-4" />}
            Gerar planilha
          </Button>
        </footer>
      </div>
    </div>,
    document.body,
  )
}
