'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Icons } from '@/lib/icons'
import { apiFetch } from '@/lib/auth'
import { useToast } from '@/lib/toast-context'
import { useShortcut, useShortcutContext } from '@/lib/keywatch'
import type { ShortcutSection } from '@/lib/keywatch'
import type { GanttBlock } from '../views/vehicles.view'
import type { PendingAddEntry } from './AddTripModal'
import { resolveCycleWindow, type DayTypeCodes, type Direction, type LineMetrics } from '@nyx/schemas'
import { arrivalOf, proposeLineBlocks, stageLineBlocks, type LineTripDraft } from '../line-blocks'

const DIR_LABEL: Record<Direction, string> = { OUTBOUND: 'Ida', INBOUND: 'Volta', CIRCULAR: 'Circular' }
const DIR_ORDER: Direction[] = ['OUTBOUND', 'INBOUND', 'CIRCULAR']
const SEC_FORM: ShortcutSection = { label: 'Formulário — Redistribuir' }

interface RouteRecord {
  id:        string
  direction: Direction
  isPrimary: boolean
}

interface Props {
  planId:             string
  lineId:             string
  lineCode:           string
  lineName:           string
  lineMetrics:        LineMetrics | null
  // the plan's day type, then its base day type on a special plan (resolveCycleWindow)
  dayTypeCode:        DayTypeCodes
  blocks:             GanttBlock[]
  // trips covering a LineServiceRequirement — their cycle is never shrunk
  coveringTripIds:    Set<string>
  hasPendingChanges:  boolean
  onClose:            () => void
  onPendingAdd:       (entry: PendingAddEntry) => void
  onQueueTripDeletes: (tripIds: string[]) => void
  // clears the trip locks (Trip.constraints) of the targeted trips that stay
  onClearTripLocks:   (tripIds: string[]) => void
}

export function RedistributeModal({
  planId, lineId, lineCode, lineName, lineMetrics, dayTypeCode, blocks, coveringTripIds, hasPendingChanges,
  onClose, onPendingAdd, onQueueTripDeletes, onClearTripLocks,
}: Props) {
  useShortcutContext('redistribute_md')
  const { toast } = useToast()

  useEffect(() => {
    function handleKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', handleKey)
    return () => document.removeEventListener('keydown', handleKey)
  }, [onClose])

  const { data: routes = [] } = useQuery<RouteRecord[]>({
    queryKey: ['transit', 'transit-route', 'by-line', lineId],
    queryFn:  async () => {
      const res = await apiFetch(`/transit/transit-route?f_lineId=${lineId}&pageSize=999`)
      if (!res.ok) return []
      const json = await res.json()
      return json.data ?? []
    },
  })

  // One route per direction (prefers isPrimary) — same convention as
  // LineScheduleGeneratorModal's lineRoutes.
  const routeByDirection = useMemo(() => {
    const map = new Map<Direction, RouteRecord>()
    for (const r of routes) {
      const existing = map.get(r.direction)
      if (!existing || (r.isPrimary && !existing.isPrimary)) map.set(r.direction, r)
    }
    return map
  }, [routes])

  const directions = useMemo(() => DIR_ORDER.filter(d => routeByDirection.has(d)), [routeByDirection])

  const [marginByDirection, setMarginByDirection] = useState<Partial<Record<Direction, number>>>({})
  const [keepOnlyProductive, setKeepOnlyProductive] = useState(true)
  const [keepInterval,       setKeepInterval]       = useState(true)

  const formRef = useRef<HTMLFormElement>(null)
  useShortcut('alt+g', () => formRef.current?.requestSubmit(), {
    desc:    'Redistribuir',
    context: 'redistribute_md',
    icon:    Icons.Shuffle,
    origin:  'apps/web/src/app/transit/vehicle-plan/[id]/components/RedistributeModal.tsx',
    section: SEC_FORM,
  })

  function setMargin(direction: Direction, value: number) {
    setMarginByDirection(prev => ({ ...prev, [direction]: Math.max(0, Math.min(10, value)) }))
  }

  const [busy, setBusy] = useState(false)

  // The line's trips placed again by the server (solver/line-blocks — the vehicle solver's line
  // stage): the fewest vehicles, a cycle pulled in within the margin first, an empty return
  // after that — each trip at its registered cycle (else its current duration). Groups identical
  // to a block that exists stay as they are; the rest is staged (trips deleted and re-added).
  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (hasPendingChanges || busy) return

    const localityNameById = new Map<string, string>()
    const drafts: LineTripDraft[] = []
    // tempId → the trip it stands for
    const tripOf = new Map<string, string>()
    // Signature (ordered "tripId:arrivalMinutes") of each original block's line trips — a
    // proposed group identical to one is skipped instead of deleted and recreated for no reason
    const originalSignatures = new Set<string>()
    // a generator ignores the trip locks and clears them from every trip it targets
    const lockedTripIds: string[] = []

    for (const block of blocks) {
      const lineTrips = block.blockTrips.filter(bt => bt.trip.route.line.id === lineId)
      if (lineTrips.length === 0) continue

      // "Manter somente viagens produtivas" unchecked: a block that already has
      // a deadrun/interval is left untouched — its trips stay exactly as they are.
      const blockHasNonTrip = block.blockDeadruns.length > 0 || block.blockIntervals.length > 0
      if (!keepOnlyProductive && blockHasNonTrip) continue

      const sortedLineTrips = [...lineTrips].sort((a, b) => a.trip.departureMinutes - b.trip.departureMinutes)
      for (const bt of sortedLineTrips) {
        const t = bt.trip
        if (t.constraints?.locked?.length) lockedTripIds.push(t.id)
        localityNameById.set(t.route.originLocality.id,      t.route.originLocality.name)
        localityNameById.set(t.route.destinationLocality.id, t.route.destinationLocality.name)
        const direction = t.route.direction as Direction
        const window = resolveCycleWindow(lineMetrics, dayTypeCode, direction, t.departureMinutes)
        const arrival = t.departureMinutes + (window?.minutes ?? t.arrivalMinutes - t.departureMinutes)
        const tempId = crypto.randomUUID()
        tripOf.set(tempId, t.id)
        drafts.push({
          tempId, routeId: t.routeId, direction,
          originLocalityId: t.route.originLocality.id, destinationLocalityId: t.route.destinationLocality.id,
          departureMinutes: t.departureMinutes, arrivalMinutes: arrival,
          requiredVehicleType: t.requiredVehicleType ?? null, stopPattern: t.stopPattern,
          minLayover: keepInterval ? window?.intervalMinutes : undefined,
          // a trip covering a service requirement keeps its cycle
          maxShrink: coveringTripIds.has(t.id) ? 0 : Math.min(marginByDirection[direction] ?? 0, arrival - t.departureMinutes),
        })
      }
      originalSignatures.add(sortedLineTrips.map(bt => `${bt.trip.id}:${bt.trip.arrivalMinutes}`).join('|'))
    }

    if (drafts.length === 0) {
      toast.error('Nenhuma viagem elegível para redistribuir')
      return
    }

    setBusy(true)
    try {
      const proposal = await proposeLineBlocks(planId, lineId, drafts)
      const draftById = new Map(drafts.map(d => [d.tempId, d]))
      // groups whose trips, order and arrivals match a block that exists are left alone
      const changed = proposal.blocks.filter(b =>
        !originalSignatures.has(b.tripIds.map(id => `${tripOf.get(id)}:${arrivalOf(proposal, draftById.get(id)!)}`).join('|')))
      const touched = changed.flatMap(b => b.tripIds)
      const shrunk = Object.keys(proposal.arrivals).length
      // the touched trips are deleted and re-added (no lock); the rest stay and are unlocked
      const deleted  = new Set(touched.map(id => tripOf.get(id)!))
      const unlocked = lockedTripIds.filter(id => !deleted.has(id))
      if (unlocked.length > 0) onClearTripLocks(unlocked)

      if (touched.length === 0) {
        toast.success('Nenhuma alteração necessária — distribuição atual já é a mais eficiente dentro da margem informada')
        onClose()
        return
      }

      stageLineBlocks(proposal, changed, drafts, { lineId, lineCode, lineName, lineMetrics }, id => localityNameById.get(id) ?? '', onPendingAdd)
      onQueueTripDeletes(touched.map(id => tripOf.get(id)!))

      const parts = [
        `${touched.length} viagem(ns) redistribuída(s) em ${changed.length} bloco(s)`,
        proposal.blocks.length > changed.length ? `${proposal.blocks.length - changed.length} bloco(s) mantido(s) sem alteração` : null,
        shrunk > 0 ? `${shrunk} ciclo(s) apertado(s)` : null,
      ].filter(Boolean)
      toast.success(`${parts.join(' — ')} — use Salvar para persistir`)
      onClose()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Erro ao redistribuir')
      setBusy(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div className="absolute inset-0 bg-black/40" onClick={onClose} />
      <form
        ref={formRef}
        onSubmit={handleSubmit}
        className="relative z-10 bg-card border border-border rounded-lg shadow-xl w-full max-w-md mx-4 p-6 space-y-5"
      >
        <h2 className="text-base font-semibold">Redistribuir viagens — {lineCode}</h2>

        {hasPendingChanges && (
          <div className="flex items-center gap-2 rounded-md bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 px-3 py-2 text-xs text-amber-700 dark:text-amber-400">
            <Icons.AlertCircle className="w-4 h-4 shrink-0" />
            Salve ou descarte as alterações pendentes antes de redistribuir.
          </div>
        )}

        <div className="space-y-2">
          <p className="text-xs font-medium text-muted-foreground uppercase tracking-wider">Margem de manobra (min)</p>
          {directions.length === 0 ? (
            <p className="text-xs text-muted-foreground">Nenhum sentido cadastrado para esta linha</p>
          ) : (
            <div className="grid grid-cols-2 gap-3">
              {directions.map((d, i) => (
                <div key={d}>
                  <label className="text-xs text-muted-foreground">{DIR_LABEL[d]}</label>
                  <input
                    type="number" min={0} max={10}
                    autoFocus={i === 0}
                    value={marginByDirection[d] ?? 0}
                    onChange={e => setMargin(d, Number(e.target.value) || 0)}
                    className="w-full mt-1 rounded-sm border border-input bg-input-bg px-2 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-ring"
                  />
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="space-y-3">
          <div className="flex items-start gap-2.5">
            <Switch checked={keepOnlyProductive} onToggle={() => setKeepOnlyProductive(v => !v)} className="mt-0.5" />
            <div>
              <span className="text-sm cursor-pointer select-none" onClick={() => setKeepOnlyProductive(v => !v)}>
                Manter somente viagens produtivas
              </span>
              <p className="text-xs text-muted-foreground">
                Desconsidera vazios e intervalos existentes, forçando a redistribuição de todas as partidas
              </p>
            </div>
          </div>

          <div className="flex items-start gap-2.5">
            <Switch checked={keepInterval} onToggle={() => setKeepInterval(v => !v)} className="mt-0.5" />
            <div>
              <span className="text-sm cursor-pointer select-none" onClick={() => setKeepInterval(v => !v)}>
                Manter intervalo entre viagens inalterado
              </span>
              <p className="text-xs text-muted-foreground">
                Desmarcado, usa a parada mínima das configurações do planejamento ao invés do intervalo cadastrado
              </p>
            </div>
          </div>
        </div>

        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="cancel" size="sm" tabIndex={-1} onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" size="sm" disabled={hasPendingChanges || directions.length === 0 || busy}>
            {busy ? 'Calculando…' : 'Redistribuir'}
          </Button>
        </div>
      </form>
    </div>
  )
}
