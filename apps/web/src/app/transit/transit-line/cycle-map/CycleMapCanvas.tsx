'use client'

import { useEffect, useRef, useState } from 'react'
import { useTheme }      from 'next-themes'
import { CycleEngine }   from './cycle-engine'
import { markOutliers, windowKey, type Methodology, type Window, type WindowOverrides } from './cycle-utils'
import type { Direction, DotCluster, MarqueeSelection, PillClickInfo } from './types'

const DIR_LABEL: Record<Direction, string> = {
  OUTBOUND: 'IDA',
  INBOUND:  'VOLTA',
  CIRCULAR: 'ÚNICO',
}

interface Props {
  direction:      Direction
  hourClusters:   Map<number, DotCluster[]>
  cuts:           number[]
  subCuts:        number[]
  methodology:    Methodology
  // the line's saved windows for this direction and day type; null hides them
  saved:          Window[] | null
  overrides:      WindowOverrides
  // minutes typed for a window, or null to go back to the calculated value
  onOverride:     (key: string, minutes: number | null) => void
  onCutsChange:   (cuts: number[]) => void
  onSubCutsChange: (subCuts: number[]) => void
  onHourClustersChange: (updated: Map<number, DotCluster[]>) => void
}

interface DetailPopup {
  cluster: DotCluster
  hour:    number
  x:       number
  y:       number
}

export function CycleMapCanvas({
  direction,
  hourClusters,
  cuts,
  subCuts,
  methodology,
  saved,
  overrides,
  onOverride,
  onCutsChange,
  onSubCutsChange,
  onHourClustersChange,
}: Props) {
  const canvasRef   = useRef<HTMLCanvasElement>(null)
  const wrapRef     = useRef<HTMLDivElement>(null)
  const engineRef   = useRef<CycleEngine | null>(null)
  const [detail, setDetail]     = useState<DetailPopup | null>(null)
  const [marquee, setMarquee]   = useState<MarqueeSelection | null>(null)
  const [pill, setPill]         = useState<PillClickInfo | null>(null)
  const [containerW, setContainerW] = useState(0)
  const { resolvedTheme } = useTheme()

  // ── engine lifecycle ──────────────────────────────────────────────────────

  useEffect(() => {
    const canvas = canvasRef.current
    const wrap   = wrapRef.current
    if (!canvas || !wrap) return

    const engine      = new CycleEngine()
    engineRef.current = engine
    let initialized   = false

    const ro = new ResizeObserver((entries) => {
      const { width, height } = entries[0].contentRect
      setContainerW(width)
      if (!initialized) {
        engine.resize(width, height)
        engine.init(canvas)
        initialized = true
      } else {
        engine.resize(width, height)
      }
    })
    ro.observe(wrap)

    engine.onCutsChange     = (c)   => onCutsChange(c)
    engine.onSubCutsChange  = (c)   => onSubCutsChange(c)
    engine.onDotClick       = (info) => {
      setDetail({ cluster: info.cluster, hour: info.hour, x: info.canvasX, y: info.canvasY })
    }
    engine.onMarqueeSelect  = (sel) => setMarquee(sel)
    engine.onPillClick      = (info) => { setDetail(null); setPill(info) }

    return () => {
      ro.disconnect()
      engine.dispose()
      engineRef.current = null
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // keep callbacks fresh without re-running engine lifecycle
  useEffect(() => {
    const e = engineRef.current
    if (!e) return
    e.onCutsChange    = onCutsChange
    e.onSubCutsChange = onSubCutsChange
  }, [onCutsChange, onSubCutsChange])

  // sync data to engine (a non-React canvas drawing object) when props change
  useEffect(() => {
    engineRef.current?.setData(hourClusters, cuts, subCuts, methodology, saved, overrides)
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setMarquee(null)
    setPill(null)
    engineRef.current?.clearSelection()
  }, [hourClusters, cuts, subCuts, methodology, saved, overrides])

  // avg pill colors are read from the DOM at draw time — force a redraw
  // when the theme actually changes so they don't stay stuck on whichever
  // mode was active on mount
  useEffect(() => {
    engineRef.current?.requestDraw()
  }, [resolvedTheme])

  // ── dot toggle ────────────────────────────────────────────────────────────

  function handleToggle(hour: number, clusterIdx: number) {
    const next = new Map(hourClusters)
    const cs   = [...(next.get(hour) ?? [])]
    if (!cs[clusterIdx]) return
    cs[clusterIdx] = { ...cs[clusterIdx], isDisabled: !cs[clusterIdx].isDisabled }
    next.set(hour, markOutliers(cs))
    onHourClustersChange(next)
    setDetail(null)
  }

  function handleRemove(hour: number, clusterIdx: number) {
    const next = new Map(hourClusters)
    const cs   = [...(next.get(hour) ?? [])]
    if (!cs[clusterIdx]) return
    cs.splice(clusterIdx, 1)
    next.set(hour, markOutliers(cs))
    onHourClustersChange(next)
    setDetail(null)
  }

  // ── marquee bulk toggle ──────────────────────────────────────────────────

  function closeMarquee() {
    engineRef.current?.clearSelection()
    setMarquee(null)
  }

  function handleBulkToggle(items: { hour: number; idx: number }[], disabled: boolean) {
    if (items.length > 0) {
      const next    = new Map(hourClusters)
      const byHour  = new Map<number, number[]>()
      for (const it of items) {
        byHour.set(it.hour, [...(byHour.get(it.hour) ?? []), it.idx])
      }
      for (const [hour, idxs] of byHour) {
        const cs = [...(next.get(hour) ?? [])]
        for (const idx of idxs) {
          if (!cs[idx]) continue
          cs[idx] = { ...cs[idx], isDisabled: disabled }
        }
        next.set(hour, markOutliers(cs))
      }
      onHourClustersChange(next)
    }
    closeMarquee()
  }

  function handleBulkRemove(items: { hour: number; idx: number }[]) {
    if (items.length > 0) {
      const next   = new Map(hourClusters)
      const byHour = new Map<number, number[]>()
      for (const it of items) {
        byHour.set(it.hour, [...(byHour.get(it.hour) ?? []), it.idx])
      }
      for (const [hour, idxs] of byHour) {
        const cs      = next.get(hour) ?? []
        const removed = new Set(idxs)
        next.set(hour, markOutliers(cs.filter((_, i) => !removed.has(i))))
      }
      onHourClustersChange(next)
    }
    closeMarquee()
  }

  // ── render ────────────────────────────────────────────────────────────────

  const hasData = hourClusters.size > 0

  return (
    <div className="flex flex-col gap-1">
      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground px-1">
        {DIR_LABEL[direction]}
      </p>

      <div
        ref={wrapRef}
        className="relative w-full bg-background border border-border rounded-sm"
        style={{ height: 320 }}
      >
        {!hasData && (
          <div className="absolute inset-0 flex items-center justify-center text-sm text-muted-foreground">
            Sem dados para esta direção
          </div>
        )}

        <canvas
          ref={canvasRef}
          className="absolute inset-0 w-full h-full"
        />

        {/* detail popup */}
        {detail && (
          <DotDetail
            cluster={detail.cluster}
            hour={detail.hour}
            canvasX={detail.x}
            canvasY={detail.y}
            containerW={containerW}
            containerH={320}
            onToggle={() => handleToggle(detail.hour, hourClusters.get(detail.hour)?.indexOf(detail.cluster) ?? -1)}
            onRemove={() => handleRemove(detail.hour, hourClusters.get(detail.hour)?.indexOf(detail.cluster) ?? -1)}
            onClose={() => setDetail(null)}
          />
        )}

        {/* window cycle editor */}
        {pill && (
          <WindowEditor
            info={pill}
            containerW={containerW}
            onApply={m => { onOverride(windowKey(pill), m === pill.calculated ? null : m); setPill(null) }}
            onReset={() => { onOverride(windowKey(pill), null); setPill(null) }}
            onClose={() => setPill(null)}
          />
        )}

        {/* marquee selection popup */}
        {marquee && (
          <MarqueeConfirm
            selection={marquee}
            containerW={containerW}
            containerH={320}
            onDeactivate={() => handleBulkToggle(
              marquee.items.filter(i => !i.cluster.isDisabled).map(i => ({ hour: i.hour, idx: i.idx })),
              true,
            )}
            onActivate={() => handleBulkToggle(
              marquee.items.filter(i => i.cluster.isDisabled).map(i => ({ hour: i.hour, idx: i.idx })),
              false,
            )}
            onRemove={() => handleBulkRemove(marquee.items.map(i => ({ hour: i.hour, idx: i.idx })))}
            onClose={closeMarquee}
          />
        )}
      </div>

      {/* cut zone hint */}
      <p className="text-[10px] text-muted-foreground/60 px-1">
        Clique perto da borda da coluna para corte (arraste para mover, clique de novo para remover)
        Arraste sobre os pontos para selecionar vários. Clique no ciclo de uma janela para ajustá-lo.
      </p>
    </div>
  )
}

// ── detail popup ─────────────────────────────────────────────────────────────

interface DotDetailProps {
  cluster:    DotCluster
  hour:       number
  canvasX:    number
  canvasY:    number
  containerW: number
  containerH: number
  onToggle:   () => void
  onRemove:   () => void
  onClose:    () => void
}

function DotDetail({ cluster, hour, canvasX, canvasY, containerW, containerH, onToggle, onRemove, onClose }: DotDetailProps) {
  const H      = 200  // popup height estimate
  const W      = 240  // popup width estimate (min-w-[220px] + padding)
  const topRaw = canvasY + H > containerH ? canvasY - H - 8 : canvasY + 12
  const top    = Math.max(4, topRaw)
  const maxLeft = Math.max(8, containerW - W - 8)
  const left   = Math.max(8, Math.min(canvasX - W / 2, maxLeft))

  return (
    <div
      className="absolute z-10 bg-popover border border-border rounded shadow-lg p-3 min-w-[220px] text-sm"
      style={{ top, left }}
    >
      <div className="flex items-center justify-between mb-2">
        <span className="font-medium">
          Faixa {hour}h · {cluster.minutes} min
        </span>
        <button
          type="button"
          onClick={onClose}
          className="text-muted-foreground hover:text-foreground"
        >
          ✕
        </button>
      </div>

      <div className="flex gap-1.5 mb-3 text-xs flex-wrap">
        <span className={`px-1.5 py-0.5 rounded-full font-medium ${
          cluster.isOutlier  ? 'bg-red-100 text-red-700'  :
          cluster.isDisabled ? 'bg-gray-100 text-gray-500' :
          'bg-blue-100 text-blue-700'
        }`}>
          {cluster.isOutlier ? 'Outlier' : cluster.isDisabled ? 'Desativado' : 'Ativo'}
        </span>
        {cluster.hasEdited && (
          <span className="px-1.5 py-0.5 rounded-full bg-orange-100 text-orange-700 font-medium">
            Contém editadas
          </span>
        )}
        <span className="px-1.5 py-0.5 rounded-full bg-muted text-muted-foreground">
          {cluster.count} viagem{cluster.count !== 1 ? 's' : ''}
        </span>
      </div>

      <div className="max-h-[120px] overflow-y-auto space-y-1 mb-3 pr-2">
        {cluster.trips.map((t, i) => (
          <div key={i} className="text-xs text-muted-foreground flex justify-between gap-2">
            <span>{t.date} {t.departureTime}</span>
            <span className="font-medium text-foreground">{t.cycleMinutes}min</span>
            <span className="truncate max-w-[80px]">{t.vehicle}</span>
          </div>
        ))}
      </div>

      <div className="flex gap-2">
        <button
          type="button"
          onClick={onToggle}
          className={`flex-1 text-xs rounded px-2 py-1.5 font-medium transition-colors cursor-pointer ${
            cluster.isDisabled
              ? 'bg-blue-600 text-white hover:bg-blue-700'
              : 'bg-muted text-muted-foreground hover:bg-muted/80'
          }`}
        >
          {cluster.isDisabled ? 'Reativar' : 'Desativar'}
        </button>
        <button
          type="button"
          onClick={onRemove}
          className="flex-1 text-xs rounded px-2 py-1.5 font-medium bg-destructive text-destructive-foreground hover:bg-destructive/90 transition-colors cursor-pointer"
        >
          Remover
        </button>
      </div>
    </div>
  )
}

// ── marquee confirm popup ──────────────────────────────────────────────────────

interface MarqueeConfirmProps {
  selection:    MarqueeSelection
  containerW:   number
  containerH:   number
  onActivate:   () => void
  onDeactivate: () => void
  onRemove:     () => void
  onClose:      () => void
}

function MarqueeConfirm({ selection, containerW, containerH, onActivate, onDeactivate, onRemove, onClose }: MarqueeConfirmProps) {
  const hasActive   = selection.items.some(i => !i.cluster.isDisabled)
  const hasDisabled = selection.items.some(i => i.cluster.isDisabled)

  useEffect(() => {
    function onKey(e: KeyboardEvent) { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  useEffect(() => {
    function onPointer(e: PointerEvent) {
      const target = e.target as Element
      if (!target.closest('[data-marquee-popup]')) onClose()
    }
    window.addEventListener('pointerdown', onPointer)
    return () => window.removeEventListener('pointerdown', onPointer)
  }, [onClose])

  const H      = 90   // popup height estimate
  const W      = 220  // popup width estimate (min-w-[200px] + padding)
  const topRaw = selection.y + H > containerH ? selection.y - H - 8 : selection.y + 12
  const top    = Math.max(4, topRaw)
  const maxLeft = Math.max(8, containerW - W - 8)
  const left   = Math.max(8, Math.min(selection.x - W / 2, maxLeft))

  return (
    <div
      data-marquee-popup
      className="absolute z-10 bg-popover border border-border rounded shadow-lg p-3 min-w-[200px] text-sm"
      style={{ top, left }}
    >
      <div className="flex items-center justify-between mb-2">
        <span className="font-medium">
          {selection.items.length} ponto{selection.items.length !== 1 ? 's' : ''}
        </span>
        <button
          type="button"
          onClick={onClose}
          className="text-muted-foreground hover:text-foreground"
        >
          ✕
        </button>
      </div>

      <div className="flex gap-2">
        {hasActive && (
          <button
            type="button"
            onClick={onDeactivate}
            className="flex-1 text-xs rounded px-2 py-1.5 font-medium bg-muted text-muted-foreground hover:bg-muted/80 transition-colors cursor-pointer"
          >
            Desativar
          </button>
        )}
        {hasDisabled && (
          <button
            type="button"
            onClick={onActivate}
            className="flex-1 text-xs rounded px-2 py-1.5 font-medium bg-blue-600 text-white hover:bg-blue-700 transition-colors cursor-pointer"
          >
            Ativar
          </button>
        )}
        <button
          type="button"
          onClick={onRemove}
          className="flex-1 text-xs rounded px-2 py-1.5 font-medium bg-destructive text-destructive-foreground hover:bg-destructive/90 transition-colors cursor-pointer"
        >
          Remover
        </button>
      </div>
    </div>
  )
}

// ── window cycle editor ──────────────────────────────────────────────────────

// 6 → "6h", 6.5 → "6h30"; `to` is the last half-hour slot, so the window ends half an hour later
const slot = (v: number) => `${Math.floor(v)}h${v % 1 ? '30' : ''}`

interface WindowEditorProps {
  info:       PillClickInfo
  containerW: number
  onApply:    (minutes: number) => void
  onReset:    () => void
  onClose:    () => void
}

function WindowEditor({ info, containerW, onApply, onReset, onClose }: WindowEditorProps) {
  const [value, setValue] = useState(String(info.minutes))
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => { inputRef.current?.select() }, [])

  useEffect(() => {
    function onPointer(e: PointerEvent) {
      if (!(e.target as Element).closest('[data-window-editor]')) onClose()
    }
    window.addEventListener('pointerdown', onPointer)
    return () => window.removeEventListener('pointerdown', onPointer)
  }, [onClose])

  const minutes = Math.round(Number(value))
  const valid   = Number.isFinite(minutes) && minutes > 0
  const W       = 220
  const left    = Math.max(8, Math.min(info.canvasX - W / 2, Math.max(8, containerW - W - 8)))

  return (
    <div
      data-window-editor
      className="absolute z-10 bg-popover border border-border rounded shadow-lg p-3 text-sm"
      style={{ top: info.canvasY + 6, left, width: W }}
      onKeyDown={e => {
        if (e.key === 'Escape') { e.stopPropagation(); onClose() }
        if (e.key === 'Enter' && valid) { e.preventDefault(); onApply(minutes) }
      }}
    >
      <div className="flex items-center justify-between mb-2">
        <span className="font-medium">Janela {slot(info.from)}–{slot(info.to + 0.5)}</span>
        <button type="button" onClick={onClose} className="text-muted-foreground hover:text-foreground">✕</button>
      </div>

      <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-0.5 text-xs mb-3">
        <dt className="text-muted-foreground">Calculado</dt>
        <dd className="text-right font-medium">{`${info.calculated}'`}</dd>
        <dt className="text-muted-foreground">Cadastro atual</dt>
        <dd className="text-right font-medium">{info.saved != null ? `${info.saved}'` : '—'}</dd>
      </dl>

      <label className="flex items-center gap-2 mb-3 text-xs">
        <span className="text-muted-foreground">Usar</span>
        <input
          ref={inputRef}
          type="number"
          min={1}
          max={300}
          value={value}
          onChange={e => setValue(e.target.value)}
          className="w-16 px-2 py-1 text-sm border border-input rounded-sm bg-input-bg focus:outline-none focus:ring-1 focus:ring-ring"
        />
        <span className="text-muted-foreground">min</span>
      </label>

      <div className="flex gap-2">
        {info.overridden && (
          <button
            type="button"
            onClick={onReset}
            className="flex-1 text-xs rounded px-2 py-1.5 font-medium bg-muted text-muted-foreground hover:bg-muted/80 transition-colors cursor-pointer"
          >
            Voltar ao calculado
          </button>
        )}
        <button
          type="button"
          disabled={!valid}
          onClick={() => onApply(minutes)}
          className="flex-1 text-xs rounded px-2 py-1.5 font-medium bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 transition-colors cursor-pointer"
        >
          Aplicar
        </button>
      </div>
    </div>
  )
}
