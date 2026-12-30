import { G, Line, Polyline, Rect, Svg, Text as SvgText, Circle } from '@react-pdf/renderer'
import { colors } from './pdf-theme'

// Bars (one or more series side by side) against a line, one column per hour, with the figures of each hour under its column — the
// printed page has no tooltip to read them from.

export interface HourlyChartRow {
  label:  string
  // one per hour; tint marks the ones worth a look
  cells:  { text: string; tint?: { color: string; background: string } }[]
}

interface Props {
  width:  number
  // of the plot alone, the rows below add to it
  height: number
  hours:  string[]
  bars:   { color: string; values: number[] }[]
  line:   number[]
  // top of the axis, shared by charts meant to be compared
  max:    number
  rows:   HourlyChartRow[]
}

const GUTTER     = 62
const ROW_HEIGHT = 14
const TOP        = 6
const TEXT       = { fontFamily: 'Inter', fontSize: 7 }
const MONO       = { fontFamily: 'JetBrains Mono', fontSize: 6.8 }

// a round step giving about four gridlines
export function axisStep(max: number): number {
  const rough = Math.max(max, 1) / 4
  const power = 10 ** Math.floor(Math.log10(rough))
  return Math.max(1, [1, 2, 2.5, 5, 10].map(m => m * power).find(step => step >= rough)!)
}

export function HourlyChart({ width, height, hours, bars, line, max, rows }: Props) {
  const step   = axisStep(max)
  const top    = Math.ceil(Math.max(max, 1) / step) * step
  const ticks  = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step)
  const column = (width - GUTTER) / hours.length
  const center = (i: number) => GUTTER + column * (i + 0.5)
  const y      = (v: number) => TOP + height * (1 - v / top)
  const group  = Math.min(column * (bars.length > 1 ? 0.76 : 0.62), 26)
  const bar    = group / bars.length
  const rowY   = (r: number) => TOP + height + ROW_HEIGHT * (r + 1)

  return (
    <Svg width={width} height={TOP + height + ROW_HEIGHT * (rows.length + 1) + 2}>
      {ticks.map(t => (
        <G key={t}>
          <Line x1={GUTTER} x2={width} y1={y(t)} y2={y(t)} stroke={t === 0 ? colors.muted : colors.line} strokeWidth={0.5} />
          <SvgText x={GUTTER - 6} y={y(t) + 2.5} textAnchor="end" fill={colors.muted} style={MONO}>{t.toLocaleString('pt-BR')}</SvgText>
        </G>
      ))}
      {bars.map(({ color, values }, b) => values.map((v, i) => (v > 0
        ? <Rect key={`${b}-${i}`} x={center(i) - group / 2 + bar * b} y={y(v)} width={bar} height={y(0) - y(v)} fill={color} />
        : null)))}
      <Polyline points={line.map((v, i) => `${center(i)},${y(v)}`).join(' ')} fill="none" stroke={colors.demand} strokeWidth={1.75} />
      {line.map((v, i) => <Circle key={i} cx={center(i)} cy={y(v)} r={2.1} fill={colors.demand} />)}
      {hours.map((h, i) => (
        <SvgText key={h} x={center(i)} y={rowY(0) - 4} textAnchor="middle" fill={colors.muted} style={MONO}>{h}</SvgText>
      ))}
      {rows.map((row, r) => (
        <G key={row.label}>
          <Line x1={0} x2={width} y1={rowY(r)} y2={rowY(r)} stroke={colors.line} strokeWidth={0.5} />
          <SvgText x={0} y={rowY(r + 1) - 4} fill={colors.muted} style={TEXT}>{row.label}</SvgText>
          {row.cells.map((cell, i) => (
            <G key={i}>
              {cell.tint && <Rect x={center(i) - column / 2 + 1} y={rowY(r) + 1} width={column - 2} height={ROW_HEIGHT - 2} fill={cell.tint.background} />}
              <SvgText x={center(i)} y={rowY(r + 1) - 4} textAnchor="middle" fill={cell.tint?.color ?? colors.ink} style={/\d/.test(cell.text) ? MONO : TEXT}>{cell.text}</SvgText>
            </G>
          ))}
        </G>
      ))}
    </Svg>
  )
}
