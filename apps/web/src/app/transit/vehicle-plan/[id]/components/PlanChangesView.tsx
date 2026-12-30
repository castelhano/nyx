'use client'

import { useQuery } from '@tanstack/react-query'
import { isFleetGoal, isReduceGoal, type GoalKind, type GoalWindowChange } from '@nyx/schemas'
import { apiFetch } from '@/lib/auth'
import { cn } from '@/lib/utils'
import { Icons } from '@/lib/icons'

interface ChangeSide { trips: number; fleet: number | null; km: number | null; approvalRef: string | null }

// VehiclePlanService.getPlanChanges
interface PlanChangesResponse {
  previous: { id: string; description: string | null; validFrom: string | null; validTo: string | null } | null
  lines: {
    lineId:     string
    code:       string
    name:       string
    before:     ChangeSide | null
    after:      ChangeSide | null
    osoPending: boolean
    notes:      string | null
    generation: {
      createdAt: string
      userName:  string
      trips:     number | null
      goal:      { kind: GoalKind; amount: number } | null
      changes:   GoalWindowChange[]
    } | null
  }[]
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
          <div className="bg-card border border-border rounded-xl overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border text-xs text-muted-foreground text-left">
                  <th className="px-5 py-2.5 font-medium">Linha</th>
                  <th className="px-3 py-2.5 font-medium">OSO</th>
                  <th className="px-3 py-2.5 font-medium text-right">Viagens</th>
                  <th className="px-3 py-2.5 font-medium text-right">Frota</th>
                  <th className="px-3 py-2.5 font-medium text-right">Km</th>
                  <th className="px-3 py-2.5 font-medium">Meta</th>
                  <th className="px-5 py-2.5 font-medium">Descrição da OSO</th>
                </tr>
              </thead>
              <tbody>
                {lines.map(l => (
                  <tr key={l.lineId} className="border-b border-border/40 last:border-b-0 align-top">
                    <td className="px-5 py-2.5">
                      <span className="font-semibold">{l.code}</span>
                      <span className="block text-xs text-muted-foreground">{l.name}</span>
                      {!l.before && <span className="block text-xs text-muted-foreground">Incluída neste plano</span>}
                      {!l.after  && <span className="block text-xs text-muted-foreground">Retirada neste plano</span>}
                    </td>
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      {l.before?.approvalRef !== l.after?.approvalRef && l.before && (
                        <span className="text-muted-foreground">{l.before.approvalRef ?? '—'}{l.after && ' → '}</span>
                      )}
                      {l.after && (l.after.approvalRef ?? '—')}
                      {l.osoPending && <span className="block text-xs text-amber-700 dark:text-amber-400">Nova OSO pendente</span>}
                    </td>
                    <BeforeAfter before={l.before?.trips} after={l.after?.trips} />
                    <BeforeAfter before={l.before?.fleet} after={l.after?.fleet} />
                    <BeforeAfter before={l.before?.km}    after={l.after?.km} />
                    <td className="px-3 py-2.5 text-xs">
                      {l.generation ? (
                        <>
                          <span className="block text-sm">{l.generation.goal ? fmtGoal(l.generation.goal) : 'Gerada sem meta'}</span>
                          {l.generation.changes.map(c => (
                            <span key={c.from} className="block tabular-nums">
                              {fmtHour(c.from)}–{fmtHour(c.to)}: {c.fleetBefore} → {c.fleetAfter} carros
                            </span>
                          ))}
                          <span className="block text-muted-foreground">
                            {new Date(l.generation.createdAt).toLocaleDateString('pt-BR')} · {l.generation.userName}
                          </span>
                          {l.generation.trips != null && l.after && l.generation.trips !== l.after.trips && (
                            <span className="block text-muted-foreground">Ajustada depois: gerou {l.generation.trips} viagens</span>
                          )}
                        </>
                      ) : <span className="text-muted-foreground">—</span>}
                    </td>
                    <td className="px-5 py-2.5 whitespace-pre-line max-w-sm">{l.notes || <span className="text-muted-foreground">—</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}

function Message({ children, className }: { children: string; className?: string }) {
  return <div className={cn('flex-1 flex items-center justify-center p-10 text-sm text-muted-foreground', className)}>{children}</div>
}

function BeforeAfter({ before, after }: { before?: number | null; after?: number | null }) {
  const [b, a] = [before, after].map(v => v == null ? '—' : fmtInt(v))
  return (
    <td className="px-3 py-2.5 text-right tabular-nums whitespace-nowrap">
      {b !== a && <span className="text-muted-foreground">{b} → </span>}
      <span className="font-medium">{a}</span>
    </td>
  )
}
