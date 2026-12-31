'use client'

import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { isFleetGoal, isReduceGoal, type GoalKind, type GoalWindowChange } from '@nyx/schemas'
import { apiFetch } from '@/lib/auth'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Icons } from '@/lib/icons'

interface ChangeSide { trips: number; fleet: number | null; km: number | null; approvalRef: string | null }

interface Generation {
  createdAt: string
  userName:  string
  trips:     number | null
  goal:      { kind: GoalKind; amount: number } | null
  fromAdherence: boolean
  changes:   GoalWindowChange[]
}

interface LineChange {
  lineId:     string
  code:       string
  name:       string
  before:     ChangeSide | null
  after:      ChangeSide | null
  osoPending: boolean
  notes:      string | null
  generation: Generation | null
}

// VehiclePlanService.getPlanChanges
interface PlanChangesResponse {
  previous: { id: string; description: string | null; validFrom: string | null; validTo: string | null } | null
  lines:    LineChange[]
}

const fmtDay  = (iso: string) => iso.slice(0, 10).split('-').reverse().join('/')
const fmtInt  = (v: number) => Math.round(v).toLocaleString('pt-BR')
const fmtHour = (h: number) => `${String(Math.floor(h)).padStart(2, '0')}:${String(Math.round((h % 1) * 60)).padStart(2, '0')}`
const fmtGoal = ({ kind, amount }: { kind: GoalKind; amount: number }) => {
  const verb = isReduceGoal(kind) ? 'Reduzir' : 'Aumentar'
  return isFleetGoal(kind)
    ? `${verb} ${amount} ${amount === 1 ? 'carro' : 'carros'} no pico`
    : `${verb} ${amount.toLocaleString('pt-BR')}% da km produtiva`
}

// The plan summary's "Detalhes" tab: the lines this plan changed against the one it replaces
export function PlanChangesView({ planId, hasPendingChanges }: { planId: string; hasPendingChanges?: boolean }) {
  const { data, isLoading, error } = useQuery<PlanChangesResponse>({
    // refetches when a save/discard clears the pending edits while the view is open
    queryKey: ['transit', 'vehicle-plan', planId, 'changes', !!hasPendingChanges],
    queryFn:  async () => {
      const res = await apiFetch(`/transit/vehicle-plan/${planId}/changes`)
      if (!res.ok) throw new Error('Erro ao carregar as alterações do plano')
      return res.json()
    },
  })

  if (error)              return <Message className="text-destructive">Erro ao carregar as alterações do plano</Message>
  if (isLoading || !data) return <Message>Carregando…</Message>
  if (!data.previous)     return <Message>Não há um plano anterior deste escopo e tipo de dia para comparar.</Message>

  const { previous, lines } = data
  return (
    <div className="flex-1 overflow-y-auto p-6">
      <div className="max-w-[1400px] mx-auto space-y-5">
        {hasPendingChanges && (
          <div className="flex items-center gap-2 px-4 py-2.5 rounded-lg border text-sm bg-amber-500/10 text-amber-700 dark:text-amber-400 border-amber-500/25">
            <Icons.AlertTriangle className="w-4 h-4 shrink-0" />
            Alterações pendentes não refletidas — os detalhes mostram o plano salvo.
          </div>
        )}

        <p className="text-sm text-muted-foreground">
          <span className="font-medium text-foreground">
            {lines.length === 0 ? 'Nenhuma linha alterada' : `${lines.length} ${lines.length === 1 ? 'linha alterada' : 'linhas alteradas'}`}
          </span>
          {' '}em relação ao plano {previous.description || 'sem descrição'}
          {previous.validFrom && ` (vigente desde ${fmtDay(previous.validFrom)}${previous.validTo ? ` até ${fmtDay(previous.validTo)}` : ''})`}
        </p>

        {lines.length > 0 && (
          <div className="grid gap-3 grid-cols-1 lg:grid-cols-2 items-start">
            {lines.map(l => <LineCard key={l.lineId} l={l} />)}
          </div>
        )}
      </div>
    </div>
  )
}

function Message({ children, className }: { children: string; className?: string }) {
  return <div className={cn('flex-1 flex items-center justify-center p-10 text-sm text-muted-foreground', className)}>{children}</div>
}

function LineCard({ l }: { l: LineChange }) {
  const { before, after } = l
  const sameOso = before?.approvalRef === after?.approvalRef
  return (
    <div className="bg-card border border-border rounded-xl px-5 py-4 space-y-3">
      <div className="flex items-start gap-3">
        <div className="min-w-0">
          <p className="truncate" title={l.name}>
            <span className="font-semibold">{l.code}</span>
            <span className="ml-2 text-sm text-muted-foreground">{l.name}</span>
          </p>
          <p className="mt-0.5 text-xs text-muted-foreground tabular-nums">
            OSO {before && !(after && sameOso) && <>{before.approvalRef ?? '—'}{after && ' → '}</>}
            {after && <span className="font-medium text-foreground">{after.approvalRef ?? '—'}</span>}
          </p>
        </div>
        <div className="ml-auto flex items-center gap-2 shrink-0">
          {!before && <Badge label="Incluída" color="info" />}
          {!after  && <Badge label="Retirada" />}
          {l.osoPending && <Badge label="Nova OSO pendente" color="warning" />}
          {l.generation && <GenerationInfo g={l.generation} trips={after?.trips ?? null} />}
        </div>
      </div>

      <div className="grid grid-cols-3 gap-4">
        <BeforeAfter label="Viagens" before={before?.trips} after={after?.trips} />
        <BeforeAfter label="Frota"   before={before?.fleet} after={after?.fleet} />
        <BeforeAfter label="Km"      before={before?.km}    after={after?.km} />
      </div>

      {l.notes && <p className="border-t border-border pt-3 text-sm whitespace-pre-line">{l.notes}</p>}
    </div>
  )
}

// How the line was generated (goal, changed bands, who and when), on click
function GenerationInfo({ g, trips }: { g: Generation; trips: number | null }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    function onDown(e: MouseEvent) { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    // captured, so Esc closes only this and not the whole summary
    function onKey(e: KeyboardEvent) {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [open])

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        aria-expanded={open}
        aria-label="Como a linha foi gerada"
        title="Como a linha foi gerada"
        className={cn('block p-1 rounded hover:bg-accent hover:text-accent-foreground', open ? 'bg-accent text-accent-foreground' : 'text-muted-foreground')}
      >
        <Icons.Info className="w-4 h-4" />
      </button>
      {open && (
        <div className="absolute right-0 top-full mt-1.5 z-20 w-72 rounded-lg border border-border bg-popover text-popover-foreground shadow-lg p-4 space-y-3 text-xs">
          <div>
            <p className="text-muted-foreground">{g.fromAdherence ? 'Origem' : 'Meta'}</p>
            <p className="mt-0.5 text-sm font-medium">
              {g.fromAdherence ? 'Sugestão da Aderência' : g.goal ? fmtGoal(g.goal) : 'Gerada sem meta'}
            </p>
            {/* worked out from the suggestion's cuts, over every line adjusted together */}
            {g.fromAdherence && g.goal && <p className="mt-0.5 text-muted-foreground">Meta calculada: {fmtGoal(g.goal)}</p>}
          </div>
          {g.changes.length > 0 && (
            <div>
              <p className="text-muted-foreground">Carros por faixa</p>
              <ul className="mt-1 space-y-1 tabular-nums">
                {g.changes.map(c => (
                  <li key={c.from} className="flex justify-between">
                    <span>{fmtHour(c.from)}–{fmtHour(c.to)}</span>
                    <span>{c.fleetBefore} → <span className="font-medium">{c.fleetAfter}</span></span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="border-t border-border pt-2.5 text-muted-foreground">
            <p>{new Date(g.createdAt).toLocaleDateString('pt-BR')} · {g.userName}</p>
            {g.trips != null && trips != null && g.trips !== trips && <p>Ajustada depois: gerou {g.trips} viagens</p>}
          </div>
        </div>
      )}
    </div>
  )
}

// no good/bad color: a cut may be just what the plan is after
function BeforeAfter({ label, before, after }: { label: string; before?: number | null; after?: number | null }) {
  const [b, a] = [before, after].map(v => v == null ? '—' : fmtInt(v))
  const delta  = before && after != null && b !== a ? Math.round((after / before - 1) * 100) : 0
  return (
    <div>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="mt-0.5 text-sm tabular-nums">
        <span className="text-muted-foreground">{b} → </span>
        <span className="font-semibold">{a}</span>
        {delta !== 0 && <span className="ml-1.5 text-xs text-muted-foreground">{delta > 0 ? '+' : '−'}{Math.abs(delta)}%</span>}
      </p>
    </div>
  )
}
