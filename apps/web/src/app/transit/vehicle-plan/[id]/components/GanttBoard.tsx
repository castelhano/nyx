'use client'

import { useEffect, useRef, useState, useMemo, forwardRef, useImperativeHandle, memo } from 'react'
import { useTheme } from 'next-themes'
import { useShortcut } from '@/lib/keywatch'
import type { ShortcutSection } from '@/lib/keywatch'
import { Icons } from '@/lib/icons'
import { GanttEngine, type EngineState } from '../engine/gantt-engine'
import { vehiclesView, computeHeadway, type VehiclePlanGanttData, type GanttBlock, type GanttBlockTrip } from '../views/vehicles.view'
import { TimeRuler }          from './TimeRuler'
import { RowList }            from './RowList'
import { SegmentTooltip }     from './SegmentTooltip'
import { BlockDetailPopover } from './BlockDetailPopover'
import { BlockSelectionHint } from './BlockSelectionHint'
import type { LayoutRow, LayoutSegment } from '../engine/layout/layout.types'
import type { ViewportSnapshot, Selection, GanttActionSpec, RowHintEntry } from '../engine/gantt.types'

export interface GanttBoardHandle {
  getSegments: () => LayoutSegment[]
  getRows:     () => LayoutRow[]
  centerRow:   (rowId: string) => void
  // scrolls the window into the middle of the view and highlights it for a few seconds
  revealTime:  (from: number, to: number) => void
}

const TIME_HIGHLIGHT_MS = 4000

const RULER_HEIGHT = 40   // px — matches TimeRuler h-10
export const LABEL_WIDTH  = 160  // px — matches RowList width

const SEC_ZOOM: ShortcutSection = { label: 'Zoom / Grid do Gantt' }

const EMPTY_HINTS: RowHintEntry[] = []

interface Props {
  data:               VehiclePlanGanttData
  onViewportChange?:  (vp: ViewportSnapshot) => void
  selection?:         Selection | null
  onSelectionChange?: (sel: Selection | null) => void
  actionSpec?:        GanttActionSpec<VehiclePlanGanttData>
  onBlockUpdate?:     () => void
  focusedSegId?:      string | null
  moveTargetBlockId?: string | null
  moveTargetHints?:   RowHintEntry[]
  highlightedSegIds?: Set<string> | null
  rightInset?:        number // px reserved by an overlay covering the right edge (e.g. LineFreqPanel)
  // Block filter pin toggle — see RowList.tsx and docs/proposal/
  // plan_vehicle_plan_block_filter_v1.md §2. Gated to the filter bar being
  // *open*, not to a filter being active: a block hidden by a live filter has
  // no row left to click, so pinning has to happen before/while typing the
  // criteria, not after.
  filterBarOpen?:     boolean
  pinnedBlockIds?:    Set<string>
  onTogglePin?:       (blockId: string) => void
}

interface TooltipState {
  segment: LayoutSegment
  rect:    DOMRect
  headway: number | null
}

interface BlockDetailState {
  block:   GanttBlock
  screenY: number
  screenX: number
}

const INITIAL_VP: ViewportSnapshot = {
  scrollX: 0, scrollY: 0, pixelsPerMinute: 1.2,
  width: 0, dayStartMinute: 0,
}

function refreshSelection(sel: Selection, freshSegs: LayoutSegment[]): Selection | null {
  if (sel.type === 'trip') {
    const fresh = freshSegs.find(s => s.id === sel.segment.id)
    return fresh ? { type: 'trip', segment: fresh } : null
  }
  const freshFrom = freshSegs.find(s => s.id === sel.from.id)
  const freshTo   = freshSegs.find(s => s.id === sel.to.id)
  if (!freshFrom || !freshTo) return null
  const freshSegments = sel.segments
    .map(s => freshSegs.find(f => f.id === s.id))
    .filter((s): s is LayoutSegment => s !== undefined)
  return { ...sel, from: freshFrom, to: freshTo, segments: freshSegments }
}

export const GanttBoard = memo(forwardRef<GanttBoardHandle, Props>(function GanttBoard(
  { data, onViewportChange, selection, onSelectionChange, actionSpec, onBlockUpdate, focusedSegId, moveTargetBlockId, moveTargetHints = EMPTY_HINTS, highlightedSegIds, rightInset = 0, filterBarOpen, pinnedBlockIds, onTogglePin }: Props,
  ref,
) {
  const canvasRef             = useRef<HTMLCanvasElement>(null)
  const containerRef          = useRef<HTMLDivElement>(null)
  const engineRef             = useRef<GanttEngine | null>(null)

  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useImperativeHandle(ref, () => ({
    getSegments: () => engineRef.current?.getLayoutSegments() ?? [],
    getRows:     () => engineRef.current?.getLayoutRows()     ?? [],
    centerRow:   (rowId) => {
      const engine = engineRef.current
      const row    = engine?.getLayoutRows().find(r => r.id === rowId)
      if (!engine || !row) return
      engine.viewport.scrollTo(row.y + row.height / 2 - engine.viewport.height / 2)
      // notify only re-renders the React side (RowList) — the canvas needs its own redraw
      engine.requestDraw()
      engine.notify()
    },
    revealTime: (from, to) => {
      const engine = engineRef.current
      if (!engine) return
      const vp     = engine.viewport
      const center = ((from + to) / 2 - vp.dayStartMinute) * vp.pixelsPerMinute
      vp.scrollXTo(center - (vp.width - vp.rightInset) / 2)
      engine.setTimeHighlight({ from, to })
      engine.notify()
      if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current)
      highlightTimerRef.current = setTimeout(() => engineRef.current?.setTimeHighlight(null), TIME_HIGHLIGHT_MS)
    },
  }), [])
  useEffect(() => () => { if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current) }, [])
  const onViewportChangeRef   = useRef(onViewportChange)
  const onSelectionChangeRef  = useRef(onSelectionChange)
  const actionSpecRef         = useRef(actionSpec)
  const selectionRef          = useRef<Selection | null>(selection ?? null)
  const dataRef               = useRef(data)
  useEffect(() => { onViewportChangeRef.current   = onViewportChange },  [onViewportChange])
  useEffect(() => { onSelectionChangeRef.current  = onSelectionChange }, [onSelectionChange])
  useEffect(() => { actionSpecRef.current         = actionSpec },         [actionSpec])
  useEffect(() => { selectionRef.current          = selection ?? null },  [selection])
  useEffect(() => { dataRef.current               = data },               [data])

  const [vp,           setVp]           = useState<ViewportSnapshot>(INITIAL_VP)
  const [layoutRows,   setLayoutRows]   = useState<LayoutRow[]>([])
  const [canvasH,      setCanvasH]      = useState(0)
  const [tooltip,      setTooltip]      = useState<TooltipState | null>(null)
  const [blockDetail,  setBlockDetail]  = useState<BlockDetailState | null>(null)
  const lastEmittedVpRef               = useRef<ViewportSnapshot | null>(null)
  const { resolvedTheme }              = useTheme()

  // ── engine lifecycle ────────────────────────────────────────────────────────

  useEffect(() => {
    const canvas = canvasRef.current
    const wrap   = containerRef.current
    if (!canvas || !wrap) return

    const engine      = new GanttEngine()
    engineRef.current = engine
    let initialized   = false

    const ro = new ResizeObserver((entries) => {
      const { width, height } = entries[0].contentRect
      setCanvasH(height)
      if (!initialized) {
        engine.viewport.resize(width, height)
        engine.init(canvas)
        initialized = true
      } else {
        engine.resize(width, height)
      }
    })
    ro.observe(wrap)

    engine.onStateChangeCallback((state: EngineState) => {
      setVp(state.viewport)
      setLayoutRows(state.layoutRows)

      // only propagate to parent when viewport fields actually changed
      const prev = lastEmittedVpRef.current
      const next = state.viewport
      if (
        !prev ||
        prev.scrollX         !== next.scrollX         ||
        prev.scrollY         !== next.scrollY         ||
        prev.pixelsPerMinute !== next.pixelsPerMinute ||
        prev.width           !== next.width           ||
        prev.dayStartMinute  !== next.dayStartMinute
      ) {
        lastEmittedVpRef.current = next
        onViewportChangeRef.current?.(next)
      }

      if (state.hoveredSegment) {
        const rect = engine.getSegmentRect(state.hoveredSegment.id)
        if (rect) {
          setTooltip({
            segment: state.hoveredSegment,
            rect,
            headway: state.hoveredSegment.kind === 'trip'
              ? computeHeadway(state.hoveredSegment.data as GanttBlockTrip, dataRef.current?.blocks ?? [])
              : null,
          })
        }
      } else {
        setTooltip(null)
      }
    })

    engine.onSegmentClickCallback((seg) => {
      const spec = actionSpecRef.current
      if (spec) {
        const ctx = { allSegments: engine.getLayoutSegments(), allRows: engine.getLayoutRows() }
        const next = spec.resolveSelection(seg, selectionRef.current, ctx)
        onSelectionChangeRef.current?.(next)
      } else {
        const rect = engine.getSegmentRect(seg.id)
        if (rect) {
          setTooltip({
            segment: seg,
            rect,
            headway: seg.kind === 'trip'
              ? computeHeadway(seg.data as GanttBlockTrip, dataRef.current?.blocks ?? [])
              : null,
          })
        }
      }
    })

    return () => {
      ro.disconnect()
      engine.dispose()
      engineRef.current = null
    }
  }, [])

  // renderer colors are read from the DOM at draw time — force a redraw when
  // the theme actually changes so they don't stay stuck on whichever mode
  // was active on mount
  useEffect(() => {
    engineRef.current?.requestDraw()
  }, [resolvedTheme])

  // ── sync right inset (overlay panels covering the right edge) ───────────────

  useEffect(() => {
    const engine = engineRef.current
    if (!engine) return
    engine.viewport.rightInset = rightInset
    engine.viewport.scrollXTo(engine.viewport.scrollX) // reclamp against the new bound
    engine.notify()
    engine.requestDraw()
  }, [rightInset])

  // ── sync selection highlight with engine ────────────────────────────────────

  useEffect(() => {
    const engine = engineRef.current
    if (!engine) return

    const ids = new Set<string>()
    if (highlightedSegIds) for (const id of highlightedSegIds) ids.add(id)

    if (selection) {
      if (selection.type === 'trip') {
        ids.add(selection.segment.id)
      } else {
        // interval: highlight all segs in the row within the time span (incl. deadheads)
        const { rowId, from, to } = selection
        const spanStart = Math.min(from.startMinute, to.startMinute)
        const spanEnd   = Math.max(from.endMinute,   to.endMinute)
        for (const s of engine.getLayoutSegments()) {
          if (s.rowId === rowId && s.endMinute > spanStart && s.startMinute < spanEnd) ids.add(s.id)
        }
      }
    }

    engine.setSelectedSegIds(ids)
  }, [selection, highlightedSegIds])

  // ── sync focused segment (keyboard nav) ────────────────────────────────────

  useEffect(() => {
    const engine = engineRef.current
    if (!engine) return

    if (focusedSegId) {
      const seg = engine.getLayoutSegments().find(s => s.id === focusedSegId)
      if (seg) {
        const row = engine.getLayoutRows().find(r => r.id === seg.rowId)
        const vp  = engine.viewport
        let scrolled = false

        const segStartX = (seg.startMinute - vp.dayStartMinute) * vp.pixelsPerMinute
        const segEndX   = (seg.endMinute   - vp.dayStartMinute) * vp.pixelsPerMinute
        const MARGIN_X  = 60
        if (segStartX < vp.scrollX + MARGIN_X) {
          vp.scrollXTo(segStartX - MARGIN_X)
          scrolled = true
        } else if (segEndX > vp.scrollX + vp.width - vp.rightInset - MARGIN_X) {
          vp.scrollXTo(segEndX - vp.width + vp.rightInset + MARGIN_X)
          scrolled = true
        }

        if (row) {
          const MARGIN_Y = 8
          if (row.y < vp.scrollY + MARGIN_Y) {
            vp.scrollTo(row.y - MARGIN_Y)
            scrolled = true
          } else if (row.y + row.height > vp.scrollY + vp.height - MARGIN_Y) {
            vp.scrollTo(row.y + row.height - vp.height + MARGIN_Y)
            scrolled = true
          }
        }

        if (scrolled) engine.notify()
      }
    }

    engine.setFocusedSegId(focusedSegId ?? null)
  }, [focusedSegId])

  // ── sync move-target row highlight + scroll into view ───────────────────────

  useEffect(() => {
    const engine = engineRef.current
    if (!engine) return
    engine.setMoveTargetRowId(moveTargetBlockId ?? null)

    if (!moveTargetBlockId) return
    const row = engine.getLayoutRows().find(r => r.id === moveTargetBlockId)
    if (!row) return
    const vp = engine.viewport
    const MARGIN_Y = 8
    let scrolled = false
    if (row.y < vp.scrollY + MARGIN_Y) {
      vp.scrollTo(row.y - MARGIN_Y)
      scrolled = true
    } else if (row.y + row.height > vp.scrollY + vp.height - MARGIN_Y) {
      vp.scrollTo(row.y + row.height - vp.height + MARGIN_Y)
      scrolled = true
    }
    if (scrolled) engine.notify()
  }, [moveTargetBlockId])

  // ── load view when data changes ─────────────────────────────────────────────

  useEffect(() => {
    const engine = engineRef.current
    if (!engine || !data) return
    engine.setView(vehiclesView, data)

    // refresh selection so consumers get updated segment data (e.g. fresh constraints)
    const sel = selectionRef.current
    if (sel && onSelectionChangeRef.current) {
      onSelectionChangeRef.current(refreshSelection(sel, engine.getLayoutSegments()))
    }
  }, [data])

  // ── grid keyboard navigation ────────────────────────────────────────────────

  useShortcut('ctrl+←', () => {
    const e = engineRef.current
    if (!e) return
    e.viewport.scrollXTo(e.viewport.scrollX - 80)
    e.notify()
    e.requestDraw()
  }, { desc: 'Mover grid para esquerda', icon: Icons.ArrowLeft,  origin: 'apps/web/src/app/transit/vehicle-plan/[id]/components/GanttBoard', section: SEC_ZOOM })

  useShortcut('ctrl+→', () => {
    const e = engineRef.current
    if (!e) return
    e.viewport.scrollXTo(e.viewport.scrollX + 80)
    e.notify()
    e.requestDraw()
  }, { desc: 'Mover grid para direita', icon: Icons.ArrowRight, origin: 'apps/web/src/app/transit/vehicle-plan/[id]/components/GanttBoard', section: SEC_ZOOM })

  useShortcut('ctrl++', () => {
    const e = engineRef.current
    if (!e) return
    e.viewport.zoom(1.15, e.viewport.width / 2)
    e.notify()
    e.requestDraw()
  }, { desc: 'Zoom in', icon: Icons.ZoomIn,  origin: 'apps/web/src/app/transit/vehicle-plan/[id]/components/GanttBoard', section: SEC_ZOOM })

  useShortcut('ctrl+-', () => {
    const e = engineRef.current
    if (!e) return
    e.viewport.zoom(1 / 1.15, e.viewport.width / 2)
    e.notify()
    e.requestDraw()
  }, { desc: 'Zoom out', icon: Icons.ZoomOut, origin: 'apps/web/src/app/transit/vehicle-plan/[id]/components/GanttBoard', section: SEC_ZOOM })

  useShortcut('ctrl+0', () => {
    const e = engineRef.current
    if (!e) return
    e.viewport.pixelsPerMinute = 1.2
    e.viewport.scrollXTo(e.viewport.scrollX)
    e.notify()
    e.requestDraw()
  }, { desc: 'Zoom padrão', icon: Icons.ZoomIn, origin: 'apps/web/src/app/transit/vehicle-plan/[id]/components/GanttBoard', section: SEC_ZOOM })

  // ── block detail popover ────────────────────────────────────────────────────

  useEffect(() => {
    if (!blockDetail) return
    const updated = data.blocks.find(b => b.id === blockDetail.block.id)
    if (updated && updated !== blockDetail.block) setBlockDetail(prev => prev ? { ...prev, block: updated } : null)
  }, [data, blockDetail])

  function handleRowInfo(row: LayoutRow) {
    const block   = row.data as GanttBlock
    const screenY = RULER_HEIGHT + row.y - vp.scrollY
    const screenX = LABEL_WIDTH + 8
    setBlockDetail({ block, screenY, screenX })
  }

  const moveTargetRect = useMemo(() => {
    if (!moveTargetBlockId) return null
    const row = layoutRows.find(r => r.id === moveTargetBlockId)
    if (!row) return null
    return { x: 0, y: row.y - vp.scrollY, width: vp.width, height: row.height }
  }, [moveTargetBlockId, layoutRows, vp.scrollY, vp.width])

  // the block being worked on, marked on the label panel — the focused segment's, else the selection's
  const focusedRowId = useMemo(() => {
    const focused = focusedSegId && data.blocks.find(b =>
      b.blockTrips.some(bt => bt.id === focusedSegId)
      || b.blockDeadruns.some(dr => `${dr.id}:dr` === focusedSegId)
      || b.blockIntervals.some(bi => `${bi.id}:bk` === focusedSegId))
    if (focused) return focused.id
    if (!selection) return null
    return selection.type === 'trip' ? selection.segment.rowId : selection.rowId
  }, [data, focusedSegId, selection])

  // ── render ──────────────────────────────────────────────────────────────────

  return (
    <div className="flex flex-col h-full overflow-hidden bg-background relative">
      {/* header: corner + time ruler */}
      <div className="flex shrink-0" style={{ height: RULER_HEIGHT }}>
        <div
          className="shrink-0 border-b border-r bg-muted/30 z-10 flex items-end px-3 pb-1"
          style={{ width: LABEL_WIDTH }}
        >
          <span className="text-[10px] text-muted-foreground uppercase tracking-wider">Bloco</span>
        </div>
        <div className="flex-1 min-w-0">
          <TimeRuler viewport={vp} />
        </div>
      </div>

      {/* content: row labels + canvas */}
      <div className="flex flex-1 overflow-hidden">
        <div className="border-r bg-muted/10 shrink-0" style={{ width: LABEL_WIDTH }}>
          <RowList
            rows={layoutRows}
            scrollY={vp.scrollY}
            height={canvasH}
            focusedRowId={focusedRowId}
            onInfoClick={handleRowInfo}
            showPinToggle={filterBarOpen}
            pinnedBlockIds={pinnedBlockIds}
            onTogglePin={onTogglePin}
            uncontrolledOperators={data?.uncontrolledOperators}
          />
        </div>

        <div ref={containerRef} className="relative flex-1 overflow-hidden">
          <canvas
            ref={canvasRef}
            className="absolute inset-0 w-full h-full"
          />

          {tooltip && (
            <SegmentTooltip
              segment={tooltip.segment}
              rect={tooltip.rect}
              containerW={vp.width}
              containerH={canvasH}
              headway={tooltip.headway}
              serviceLabels={tooltip.segment.kind === 'trip'
                ? data.serviceTripLabels?.get((tooltip.segment.data as GanttBlockTrip).trip.id)
                : undefined}
            />
          )}

          {moveTargetRect && (
            <BlockSelectionHint rect={moveTargetRect} hints={moveTargetHints} />
          )}
        </div>
      </div>

      {/* block detail popover — positioned relative to the full board */}
      {blockDetail && (
        <BlockDetailPopover
          block={blockDetail.block}
          screenY={blockDetail.screenY}
          screenX={blockDetail.screenX}
          onClose={() => setBlockDetail(null)}
          onUpdate={() => onBlockUpdate?.()}
        />
      )}

    </div>
  )
}))
