import type { Viewport } from './viewport'
import type { LayoutRow, LayoutSegment } from './layout/layout.types'
import type { GanttFrame } from './gantt.types'

const SEG_RADIUS  = 3
const SEG_PADDING = 3   // px vertical
const LABEL_FONT  = '11px Inter, system-ui, sans-serif'
const DEADHEAD_PATTERN_ALPHA = 0.4
const DIM_ALPHA              = 0.25
const SELECTION_RING_WIDTH   = 2.5
const LOCK_DOT_RADIUS        = 3
const LOCK_DOT_COLOR         = '#0f172a'
const LOCK_DOT_MIN_WIDTH     = 12  // skip dot below this segment width
const DRIFT_RIBBON_SIZE      = 10  // px — right-triangle leg length, clipped into the block's own corner
const DRIFT_RIBBON_COLOR     = '#f43f5e'  // rose-500 — distinct from lock's slate and the isDrifted line dot's amber
const DRIFT_RIBBON_MIN_WIDTH = 16  // skip below this segment width
const MARK_DASH_WIDTH        = 8
const MARK_DASH_HEIGHT       = 3
const MARK_DASH_COLOR        = '#ffffff'  // white — a violet tried first washed out against the palette's own purple line color; white holds contrast on every line color, incl. the lightened INBOUND variant
const MARK_DASH_MIN_WIDTH    = 12  // skip below this segment width, same threshold as the lock dot
const STOP_PATTERN_COLOR     = '#ffffff'  // white — same reasoning as the mark dash, holds contrast on every line color
const STOP_PATTERN_SIZE      = 3   // px — chevron half-height/width, top-left corner (the one still free)
const STOP_PATTERN_MIN_WIDTH = 12  // skip below this segment width, same threshold as lock/marked
// Marco (LineServiceRequirement) marker — a thicker
// top border, inside the bar and clipped to its rounded corners so it never spills onto a
// neighbor. Theme-aware: dark on the light theme, light on the dark one.
const REQ_STRIPE_HEIGHT      = 4   // px
const REQ_STRIPE_COLOR       = '#171717'  // neutral-900 — near-black, no blue tint
const REQ_STRIPE_COLOR_DARK  = '#a3a3a3'  // neutral-400 — no hue at all, so it never reads as a line color (the palette is all tinted, lib/palette.ts)
const REQ_STRIPE_MIN_WIDTH   = 12  // skip below this segment width, same threshold as lock/marked
const TIME_HIGHLIGHT_FILL    = 'rgba(245, 158, 11, 0.14)'  // amber-500 — a window being pointed at (e.g. an uncovered requirement)
const TIME_HIGHLIGHT_EDGE    = 'rgba(245, 158, 11, 0.8)'
// outlined segment (an uncontrolled company's vehicle) — hollow, so it never reads as one of ours
const OUTLINE_WIDTH          = 1.5
const OUTLINE_FILL_ALPHA     = 0.12
// its text and marks: neutral — in the line's tones they fade into the faint fill
const OUTLINE_INK            = '#475569'  // slate-600
const OUTLINE_INK_DARK       = '#cbd5e1'  // slate-300
const ROW_TINT_COLOR         = 'rgba(100, 116, 139, 0.10)'  // slate-500
const ROW_TINT_COLOR_DARK    = 'rgba(148, 163, 184, 0.12)'  // slate-400
const MOVE_TARGET_COLOR      = '#3b82f6'
const MOVE_TARGET_FILL       = 'rgba(59, 130, 246, 0.08)'
const MOVE_TARGET_WIDTH      = 2

// ── break (intervalo) — bracket: linha + marcas verticais, sem preencher a faixa ──
const BRACKET_TICK_RATIO  = 0.5   // fração da altura da linha usada pelas marcas verticais
const BRACKET_LINE_WIDTH  = 1.25
const BRACKET_DASH        = [3, 2]  // não remunerado
const BRACKET_COLOR       = '#64748b'  // slate-500
const BRACKET_LABEL_FONT  = '10px Inter, system-ui, sans-serif'
const BRACKET_LABEL_GAP   = 4  // px entre a linha e o rótulo, abaixo
const IRREGULAR_COLOR     = '#f59e0b'  // amber-500 — intervalo fora do min/máx

// ── frame (e.g. trip group) — border only, hugging the row, around the segments' padding ──
const FRAME_INSET       = 1     // px from the row's top/bottom edge
const FRAME_OUTSET      = 2     // px beyond the first/last minute
const FRAME_WIDTH       = 1.5
const FRAME_RADIUS      = 5
const FRAME_DASH        = [4, 3]
const FRAME_BROKEN      = '#f59e0b'  // amber-500, same as irregular

const EMPTY_SET = new Set<string>()

export class Renderer {
  private ctx!: CanvasRenderingContext2D

  init(ctx: CanvasRenderingContext2D): void {
    this.ctx = ctx
  }

  private isDark(): boolean {
    return typeof document !== 'undefined' && document.documentElement.classList.contains('dark')
  }

  render(
    viewport:        Viewport,
    rows:            LayoutRow[],
    segments:        LayoutSegment[],
    hoveredSegId:    string | null,
    selectedSegIds:  Set<string> = EMPTY_SET,
    focusedSegId:    string | null = null,
    moveTargetRowId: string | null = null,
    frames:          GanttFrame[] = [],
    timeHighlight:   { from: number; to: number } | null = null,
  ): void {
    const { ctx } = this
    ctx.clearRect(0, 0, viewport.width, viewport.height)
    this.drawRowBands(viewport, rows)
    this.drawMoveTargetFill(viewport, rows, moveTargetRowId)
    this.drawTimeGrid(viewport)
    this.drawDayBoundaries(viewport)
    this.drawTimeHighlight(viewport, timeHighlight)
    this.drawSegments(viewport, rows, segments, hoveredSegId, selectedSegIds, focusedSegId)
    this.drawFrames(viewport, rows, frames)
    this.drawMoveTargetBorder(viewport, rows, moveTargetRowId)
  }

  private drawFrames(viewport: Viewport, rows: LayoutRow[], frames: GanttFrame[]): void {
    if (frames.length === 0) return
    const { ctx }  = this
    const rowMap   = new Map(rows.map((r) => [r.id, r]))
    const neutral  = this.isDark() ? 'rgba(226, 232, 240, 0.85)' : 'rgba(51, 65, 85, 0.85)'  // slate-200 / slate-700
    ctx.save()
    ctx.lineWidth = FRAME_WIDTH
    for (const f of frames) {
      if (!viewport.isTimeVisible(f.startMinute, f.endMinute)) continue
      const row = rowMap.get(f.rowId)
      if (!row || !viewport.isRowVisible(row.y, row.height)) continue
      const x = viewport.minuteToX(f.startMinute) - FRAME_OUTSET
      const w = (f.endMinute - f.startMinute) * viewport.pixelsPerMinute + FRAME_OUTSET * 2
      const y = viewport.contentToCanvasY(row.y) + FRAME_INSET
      ctx.strokeStyle = f.broken ? FRAME_BROKEN : neutral
      ctx.setLineDash(f.broken ? FRAME_DASH : [])
      ctx.beginPath()
      ctx.roundRect(x, y, w, row.height - FRAME_INSET * 2, FRAME_RADIUS)
      ctx.stroke()
    }
    ctx.restore()
  }

  // translucent band across every row, edges marked — drawn under the segments
  private drawTimeHighlight(viewport: Viewport, range: { from: number; to: number } | null): void {
    if (!range || !viewport.isTimeVisible(range.from, range.to + 1)) return
    const { ctx } = this
    const x1 = viewport.minuteToX(range.from)
    // inclusive end — a one-minute window still shows as a sliver
    const x2 = viewport.minuteToX(range.to + 1)
    ctx.save()
    ctx.fillStyle = TIME_HIGHLIGHT_FILL
    ctx.fillRect(x1, 0, x2 - x1, viewport.height)
    ctx.strokeStyle = TIME_HIGHLIGHT_EDGE
    ctx.lineWidth   = 1
    for (const x of [x1, x2]) {
      ctx.beginPath()
      ctx.moveTo(Math.round(x) + 0.5, 0)
      ctx.lineTo(Math.round(x) + 0.5, viewport.height)
      ctx.stroke()
    }
    ctx.restore()
  }

  private drawDayBoundaries(viewport: Viewport): void {
    const { ctx } = this
    const start = Math.ceil(viewport.visibleStartMinute / 1440) * 1440
    if (start > viewport.visibleEndMinute) return

    ctx.save()
    ctx.strokeStyle = 'rgba(100, 116, 139, 0.4)'
    ctx.lineWidth   = 1
    ctx.setLineDash([4, 4])

    for (let m = start; m <= viewport.visibleEndMinute; m += 1440) {
      const x = Math.round(viewport.minuteToX(m)) + 0.5
      ctx.beginPath()
      ctx.moveTo(x, 0)
      ctx.lineTo(x, viewport.height)
      ctx.stroke()
    }

    ctx.restore()
  }

  private drawRowBands(viewport: Viewport, rows: LayoutRow[]): void {
    const { ctx } = this
    const bandColor = this.isDark() ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.02)'
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]
      if (!viewport.isRowVisible(row.y, row.height)) continue
      const canvasY = viewport.contentToCanvasY(row.y)
      if (i % 2 === 0) {
        ctx.fillStyle = bandColor
        ctx.fillRect(0, canvasY, viewport.width, row.height)
      }
      if (row.tinted) {
        ctx.fillStyle = this.isDark() ? ROW_TINT_COLOR_DARK : ROW_TINT_COLOR
        ctx.fillRect(0, canvasY, viewport.width, row.height)
      }
    }
  }

  private drawMoveTargetFill(viewport: Viewport, rows: LayoutRow[], rowId: string | null): void {
    if (!rowId) return
    const row = rows.find((r) => r.id === rowId)
    if (!row || !viewport.isRowVisible(row.y, row.height)) return
    const { ctx } = this
    const canvasY = viewport.contentToCanvasY(row.y)
    ctx.fillStyle = MOVE_TARGET_FILL
    ctx.fillRect(0, canvasY, viewport.width, row.height)
  }

  private drawMoveTargetBorder(viewport: Viewport, rows: LayoutRow[], rowId: string | null): void {
    if (!rowId) return
    const row = rows.find((r) => r.id === rowId)
    if (!row || !viewport.isRowVisible(row.y, row.height)) return
    const { ctx } = this
    const canvasY = viewport.contentToCanvasY(row.y)
    ctx.save()
    ctx.strokeStyle = MOVE_TARGET_COLOR
    ctx.lineWidth   = MOVE_TARGET_WIDTH
    ctx.setLineDash([])
    ctx.strokeRect(
      MOVE_TARGET_WIDTH / 2,
      canvasY + MOVE_TARGET_WIDTH / 2,
      viewport.width - MOVE_TARGET_WIDTH,
      row.height - MOVE_TARGET_WIDTH,
    )
    ctx.restore()
  }

  private drawTimeGrid(viewport: Viewport): void {
    const { ctx }           = this
    const interval          = gridInterval(viewport.pixelsPerMinute)
    const startM            = Math.floor(viewport.visibleStartMinute / interval) * interval
    ctx.strokeStyle         = this.isDark() ? 'rgba(255,255,255,0.09)' : 'rgba(0,0,0,0.07)'
    ctx.lineWidth           = 1
    for (let m = startM; m <= viewport.visibleEndMinute; m += interval) {
      const x = Math.round(viewport.minuteToX(m)) + 0.5
      ctx.beginPath()
      ctx.moveTo(x, 0)
      ctx.lineTo(x, viewport.height)
      ctx.stroke()
    }
  }

  private drawSegments(
    viewport:       Viewport,
    rows:           LayoutRow[],
    segments:       LayoutSegment[],
    hoveredSegId:   string | null,
    selectedSegIds: Set<string>,
    focusedSegId:   string | null,
  ): void {
    const { ctx }    = this
    const rowMap     = new Map(rows.map((r) => [r.id, r]))
    const hasSelect  = selectedSegIds.size > 0
    const dark       = this.isDark()
    const ringColor  = dark ? 'rgba(255, 255, 255, 0.9)' : 'rgba(15, 23, 42, 0.85)'
    const hoverColor = dark ? 'rgba(255, 255, 255, 0.8)' : 'rgba(15, 23, 42, 0.75)'
    ctx.font         = LABEL_FONT
    ctx.textBaseline = 'middle'

    // collect selected rects for the ring pass and locked positions for the dot pass
    const rings: Array<{ x: number; y: number; w: number; h: number; radius: number }> = []
    // color: the marks' usual ones don't show on an outlined segment
    const outlineInk = dark ? OUTLINE_INK_DARK : OUTLINE_INK
    const dots:  Array<{ cx: number; cy: number; color: string; dimmed: boolean }> = []
    const driftRibbons: Array<{ x: number; y: number; w: number; h: number; radius: number; dimmed: boolean }> = []
    const markDashes: Array<{ x: number; y: number; color: string; dimmed: boolean }> = []
    const reqStripes: Array<{ x: number; y: number; w: number; h: number; radius: number; dimmed: boolean }> = []
    const stopPatternMarks: Array<{ x: number; y: number; pattern: 'LIMITED' | 'EXPRESS'; color: string; dimmed: boolean }> = []
    let focusRect: { x: number; y: number; w: number; h: number; radius: number } | null = null

    for (const seg of segments) {
      if (!viewport.isTimeVisible(seg.startMinute, seg.endMinute)) continue
      const row = rowMap.get(seg.rowId)
      if (!row || !viewport.isRowVisible(row.y, row.height)) continue

      const isBreak  = seg.kind === 'break'
      const x        = viewport.minuteToX(seg.startMinute)
      const w        = Math.max(2, (seg.endMinute - seg.startMinute) * viewport.pixelsPerMinute)
      const rowTopY  = viewport.contentToCanvasY(row.y)
      const centerY  = rowTopY + row.height / 2
      const tickHalf = (row.height * BRACKET_TICK_RATIO) / 2
      const y        = isBreak ? centerY - tickHalf : rowTopY + SEG_PADDING
      const h        = isBreak ? tickHalf * 2 : row.height - SEG_PADDING * 2
      const radius   = isBreak ? 2 : SEG_RADIUS
      const isSelected = selectedSegIds.has(seg.id)
      const hovered  = seg.id === hoveredSegId
      const dimmed   = hasSelect && !isSelected
      const color    = dark && seg.colorDark ? seg.colorDark : seg.color

      if (seg.kind === 'deadhead') {
        ctx.globalAlpha = dimmed ? DIM_ALPHA * 0.6 : DEADHEAD_PATTERN_ALPHA
      } else {
        ctx.globalAlpha = dimmed ? DIM_ALPHA : 1
      }

      if (isBreak) {
        // bracket: linha central + marcas verticais nas extremidades, sem preencher
        // a faixa — deixa a timeline "limpa" e reserva cor para sinalizar irregularidade
        // (ver docs/proposal/vehicle-plan-block-intervals.md §5.3/§7.1).
        const irregular   = seg.irregular != null
        const strokeColor = irregular ? IRREGULAR_COLOR : BRACKET_COLOR
        ctx.save()
        ctx.strokeStyle = strokeColor
        ctx.lineWidth   = BRACKET_LINE_WIDTH
        ctx.setLineDash(seg.fillStyle === 'outline' ? BRACKET_DASH : [])
        ctx.beginPath()
        ctx.moveTo(x, centerY)
        ctx.lineTo(x + w, centerY)
        ctx.moveTo(x, centerY - tickHalf)
        ctx.lineTo(x, centerY + tickHalf)
        ctx.moveTo(x + w, centerY - tickHalf)
        ctx.lineTo(x + w, centerY + tickHalf)
        ctx.stroke()
        ctx.restore()
      } else if (seg.outlined) {
        const alpha = ctx.globalAlpha
        ctx.beginPath()
        ctx.roundRect(x, y, w, h, radius)
        ctx.fillStyle   = color
        ctx.globalAlpha = alpha * OUTLINE_FILL_ALPHA
        ctx.fill()
        // the border inside the bar, so back-to-back trips don't run into each other
        ctx.globalAlpha = alpha
        ctx.strokeStyle = color
        ctx.lineWidth   = OUTLINE_WIDTH
        ctx.beginPath()
        ctx.roundRect(x + OUTLINE_WIDTH / 2, y + OUTLINE_WIDTH / 2, Math.max(0.5, w - OUTLINE_WIDTH), h - OUTLINE_WIDTH, radius)
        ctx.stroke()
      } else {
        ctx.beginPath()
        ctx.roundRect(x, y, w, h, radius)
        ctx.fillStyle = color
        ctx.fill()
      }

      if (hovered && !hasSelect) {
        ctx.strokeStyle = hoverColor
        ctx.lineWidth   = 2
        ctx.beginPath()
        ctx.roundRect(x, y, w, h, radius)
        ctx.stroke()
      }

      ctx.globalAlpha = 1

      if (isBreak) {
        // rótulo colado logo abaixo da linha — só a duração (ex. "120'"), sem
        // disputar espaço vertical com a faixa da linha seguinte.
        if (w > 20) {
          const irregular = seg.irregular != null
          ctx.save()
          ctx.font         = BRACKET_LABEL_FONT
          ctx.textAlign    = 'center'
          ctx.textBaseline = 'top'
          ctx.fillStyle    = irregular ? IRREGULAR_COLOR : BRACKET_COLOR
          ctx.globalAlpha  = dimmed ? DIM_ALPHA : 1
          ctx.fillText(seg.label, x + w / 2, centerY + BRACKET_LABEL_GAP, w)
          ctx.restore()
        }
      } else if (w > 30) {
        ctx.fillStyle = seg.kind === 'deadhead' ? '#6b7280' : seg.outlined ? outlineInk : '#fff'
        const labelAlpha = dimmed ? DIM_ALPHA : 1
        if (labelAlpha < 1) ctx.globalAlpha = labelAlpha
        // 'middle' baseline centers on the font's em-box (which reserves room for
        // descenders like g/y/p), not the glyphs actually drawn — a label with none
        // (e.g. a line code like "107") ends up looking shifted up. Measuring the
        // real ink box and centering on that instead holds regardless of the label.
        ctx.textBaseline = 'alphabetic'
        const metrics = ctx.measureText(seg.label)
        const optical = (metrics.actualBoundingBoxAscent - metrics.actualBoundingBoxDescent) / 2
        ctx.fillText(seg.label, x + 5, y + h / 2 + optical, Math.max(0, w - 10))
        ctx.textBaseline = 'middle'
        ctx.globalAlpha  = 1
      }

      if (isSelected) rings.push({ x, y, w, h, radius })
      if (seg.id === focusedSegId && !isSelected) focusRect = { x, y, w, h, radius }

      if (seg.locked && seg.kind === 'trip' && w > LOCK_DOT_MIN_WIDTH) {
        dots.push({
          cx:     x + w - LOCK_DOT_RADIUS - 3,
          cy:     y + LOCK_DOT_RADIUS + 3,
          color:  seg.outlined ? outlineInk : LOCK_DOT_COLOR,
          dimmed,
        })
      }

      if (seg.offSchedule && seg.kind === 'trip' && w > DRIFT_RIBBON_MIN_WIDTH) {
        driftRibbons.push({ x, y, w, h, radius, dimmed })
      }

      if (seg.servesRequirement && seg.kind === 'trip' && w > REQ_STRIPE_MIN_WIDTH) {
        reqStripes.push({ x, y, w, h, radius, dimmed })
      }

      if (seg.stopPattern && seg.stopPattern !== 'LOCAL' && seg.kind === 'trip' && w > STOP_PATTERN_MIN_WIDTH) {
        stopPatternMarks.push({ x, y, pattern: seg.stopPattern, color: seg.outlined ? outlineInk : STOP_PATTERN_COLOR, dimmed })
      }

      if (seg.marked && seg.kind === 'trip' && w > MARK_DASH_MIN_WIDTH) {
        markDashes.push({
          x: x + 3,
          y: y + h - MARK_DASH_HEIGHT - 3,
          color: seg.outlined ? outlineInk : MARK_DASH_COLOR,
          dimmed,
        })
      }
    }

    // ring pass: draw selection outline on top of everything
    if (rings.length > 0) {
      ctx.strokeStyle = ringColor
      ctx.lineWidth   = SELECTION_RING_WIDTH
      for (const { x, y, w, h, radius } of rings) {
        ctx.beginPath()
        ctx.roundRect(x, y, w, h, radius)
        ctx.stroke()
      }
    }

    // focus ring pass: keyboard-nav highlight — same ring, no dimming
    if (focusRect) {
      ctx.strokeStyle = ringColor
      ctx.lineWidth   = SELECTION_RING_WIDTH
      ctx.beginPath()
      ctx.roundRect(focusRect.x, focusRect.y, focusRect.w, focusRect.h, focusRect.radius)
      ctx.stroke()
    }

    // dot pass: lock indicator (slate-900, avoids palette color conflicts)
    if (dots.length > 0) {
      for (const { cx, cy, color, dimmed } of dots) {
        ctx.fillStyle   = color
        ctx.globalAlpha = dimmed ? DIM_ALPHA : 1
        ctx.beginPath()
        ctx.arc(cx, cy, LOCK_DOT_RADIUS, 0, Math.PI * 2)
        ctx.fill()
      }
      ctx.globalAlpha = 1
    }

    // ribbon pass: OSO-drift indicator — right-triangle flag clipped into the
    // block's own bottom-right corner (legs flush with the block's edges,
    // hypotenuse cutting the corner diagonally), never the same corner as lock.
    if (driftRibbons.length > 0) {
      ctx.fillStyle = DRIFT_RIBBON_COLOR
      for (const { x, y, w, h, radius, dimmed } of driftRibbons) {
        ctx.save()
        ctx.globalAlpha = dimmed ? DIM_ALPHA : 1
        ctx.beginPath()
        ctx.roundRect(x, y, w, h, radius)
        ctx.clip()
        ctx.beginPath()
        ctx.moveTo(x + w, y + h - DRIFT_RIBBON_SIZE)
        ctx.lineTo(x + w, y + h)
        ctx.lineTo(x + w - DRIFT_RIBBON_SIZE, y + h)
        ctx.closePath()
        ctx.fill()
        ctx.restore()
      }
      ctx.globalAlpha = 1
    }

    // stripe pass: LineServiceRequirement marker — top band clipped to the bar's shape
    if (reqStripes.length > 0) {
      ctx.fillStyle = this.isDark() ? REQ_STRIPE_COLOR_DARK : REQ_STRIPE_COLOR
      for (const { x, y, w, h, radius, dimmed } of reqStripes) {
        ctx.save()
        ctx.globalAlpha = dimmed ? DIM_ALPHA : 1
        ctx.beginPath()
        ctx.roundRect(x, y, w, h, radius)
        ctx.clip()
        ctx.fillRect(x, y, w, REQ_STRIPE_HEIGHT)
        ctx.restore()
      }
      ctx.globalAlpha = 1
    }

    // dash pass: trip-marking indicator (docs/proposal/plan_trip_markings_v1.md) — a single
    // bar regardless of how many markings the trip has, bottom-left corner (never shares a
    // corner with lock's dot or drift's ribbon).
    if (markDashes.length > 0) {
      for (const { x, y, color, dimmed } of markDashes) {
        ctx.fillStyle   = color
        ctx.globalAlpha = dimmed ? DIM_ALPHA : 1
        ctx.beginPath()
        ctx.roundRect(x, y, MARK_DASH_WIDTH, MARK_DASH_HEIGHT, MARK_DASH_HEIGHT / 2)
        ctx.fill()
      }
      ctx.globalAlpha = 1
    }

    // chevron pass: stopPattern indicator — top-left corner (the one still free; lock
    // is top-right, drift bottom-right, marking bottom-left). No color channel, since
    // line identity already owns color (see vehiclesView) — one chevron for LIMITED,
    // two for EXPRESS, none for LOCAL (the common case, kept unmarked to avoid clutter).
    if (stopPatternMarks.length > 0) {
      ctx.lineWidth   = 1.4
      ctx.lineCap     = 'round'
      ctx.lineJoin    = 'round'
      for (const { x, y, pattern, color, dimmed } of stopPatternMarks) {
        ctx.strokeStyle = color
        ctx.globalAlpha = dimmed ? DIM_ALPHA : 1
        const cy = y + 8
        const chevron = (cx: number) => {
          ctx.beginPath()
          ctx.moveTo(cx, cy - STOP_PATTERN_SIZE)
          ctx.lineTo(cx + STOP_PATTERN_SIZE, cy)
          ctx.lineTo(cx, cy + STOP_PATTERN_SIZE)
          ctx.stroke()
        }
        chevron(x + 6)
        if (pattern === 'EXPRESS') chevron(x + 10)
      }
      ctx.globalAlpha = 1
    }
  }
}

function gridInterval(ppm: number): number {
  if (ppm >= 4)   return 15
  if (ppm >= 1.5) return 30
  if (ppm >= 0.8) return 60
  return 120
}
