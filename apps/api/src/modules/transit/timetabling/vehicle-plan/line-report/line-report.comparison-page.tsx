import { StyleSheet, Text, View } from '@react-pdf/renderer'
import { base, colors } from '../../../../../core/pdf/pdf-theme'
import { Figures, Legend, ReportHeader, ReportPage, SectionTitle, Table, type Column } from '../../../../../core/pdf/pdf-components'
import { HourlyChart } from '../../../../../core/pdf/pdf-hourly-chart'
import { DIRECTION_LABEL, clock, date, number, range, signed } from './line-report.format'
import { compareLines, type Indicator, type LineComparison, type SupplyComparison } from './line-report.comparison'
import type { OperationBand } from './line-bands'
import type { LineFigures, LineReportData } from './line-report.data'

// A4 portrait inside the margins
const CHART_WIDTH  = 523
const CHART_HEIGHT = 62

const s = StyleSheet.create({
  block:  { marginBottom: 12 },
  halves: { flexDirection: 'row', gap: 20 },
  half:   { flex: 1 },
  side:   { fontSize: 8, fontWeight: 600, marginBottom: 4 },
  chart:  { marginBottom: 6 },
  head:   { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 3 },
  name:   { fontSize: 9, fontWeight: 600 },
})

const SHOW: Record<Indicator['kind'], (v: number) => string> = {
  count:   v => number(v),
  share:   v => `${number(v * 100)}%`,
  clock,
  minutes: v => number(v),
}

// differences are taken from the figures as printed, so the row adds up for who reads it
function change({ kind, current, proposed }: Indicator): string {
  if (current === null || proposed === null) return '–'
  if (kind === 'share') return `${signed(Math.round(proposed * 100) - Math.round(current * 100))} p.p.`
  const diff = Math.round(proposed) - Math.round(current)
  if (kind === 'clock' || kind === 'minutes') return `${signed(diff)} min`
  if (diff === 0 || Math.round(current) === 0) return signed(diff)
  // rounded on the size, so −37,5% and +37,5% both read 38%
  const share = Math.round((Math.abs(diff) / Math.round(current)) * 100)
  return `${signed(diff)} (${signed(Math.sign(diff) * share)}%)`
}

interface IndicatorRow { label: string; current: string; proposed: string; change: string }

const indicatorColumns: Column<IndicatorRow>[] = [
  { label: 'Indicador', flex: 1.5, strong: true, value: i => i.label },
  { label: 'Atual',     flex: 1.3, align: 'right', value: i => i.current },
  { label: 'Proposto',  flex: 1.3, align: 'right', value: i => i.proposed },
  { label: 'Variação',  flex: 1.1, align: 'right', value: i => i.change },
]

const vehiclesText = (line: LineFigures | null) =>
  (line ? line.vehicles.map(v => (line.vehicles.length > 1 ? `${v.fleet} ${v.type}` : v.type)).join(' + ') : '–')

// the vehicle type goes in only when it changes: it explains places going up or down on the same trips
function indicatorRows({ indicators, current, proposed }: LineComparison): IndicatorRow[] {
  const text  = (i: Indicator, v: number | null) => (v === null ? '–' : SHOW[i.kind](v))
  const rows  = indicators.map(i => ({ label: i.label, current: text(i, i.current), proposed: text(i, i.proposed), change: change(i) }))
  const types = (line: LineFigures | null) => line?.vehicles.map(v => v.type).sort().join()
  if (types(current) === types(proposed)) return rows
  const [fleet, ...rest] = rows
  return [fleet, { label: 'Tipo de veículo', current: vehiclesText(current), proposed: vehiclesText(proposed), change: current && proposed ? 'alterado' : '–' }, ...rest]
}

const bandColumns: Column<OperationBand>[] = [
  { label: 'Faixa',   flex: 2.4, strong: true, mono: true, value: b => range(b.from, b.to, clock, ' • ') },
  { label: 'Frota',   flex: 1, align: 'right', value: b => number(b.fleet) },
  { label: 'Viagens', flex: 1.2, align: 'right', value: b => number(b.outbound + b.inbound + b.circular) },
  { label: 'Ciclo',   flex: 1, align: 'right', value: b => (b.cycleMinutes === null ? '–' : String(b.cycleMinutes)) },
  { label: 'Freq.',   flex: 1.2, align: 'right', value: b => (b.intervalMinutes === null ? '–' : String(b.intervalMinutes)) },
]

function Bands({ title, line }: { title: string; line: LineFigures | null }) {
  return (
    <View style={s.half}>
      <Text style={s.side}>{title}</Text>
      {line ? <Table dense columns={bandColumns} rows={line.bands} /> : <Text style={base.caption}>Não opera</Text>}
    </View>
  )
}

function SupplyChart({ supply, max, hasDemand }: { supply: SupplyComparison; max: number; hasDemand: boolean }) {
  const { hours } = supply
  return (
    <View style={s.chart} wrap={false}>
      <View style={s.head}>
        <Text style={s.name}>Oferta  {DIRECTION_LABEL[supply.direction]}</Text>
        <Legend color={colors.previous} label="Atual" />
        <Legend color={colors.supply} label="Proposta" />
        {hasDemand && <Legend color={colors.demand} label="Demanda" thin />}
      </View>
      <HourlyChart
        width={CHART_WIDTH}
        height={CHART_HEIGHT}
        hours={hours.map(h => `${String(h.hour).padStart(2, '0')}h`)}
        bars={[
          { color: colors.previous, values: hours.map(h => h.current) },
          { color: colors.supply,   values: hours.map(h => h.proposed) },
        ]}
        line={hasDemand ? hours.map(h => h.demand) : []}
        max={max}
        rows={[
          { label: 'Atual',    cells: hours.map(h => ({ text: number(h.current) })) },
          { label: 'Proposta', cells: hours.map(h => ({ text: number(h.proposed) })) },
          { label: 'Variação', cells: hours.map(h => ({ text: signed(Math.round(h.proposed) - Math.round(h.current)) })) },
        ]}
      />
    </View>
  )
}

function LineSection({ line, titled }: { line: LineComparison; titled: boolean }) {
  const title = `${line.code}  ${line.name}`
  if (line.unchanged) {
    return (
      <View style={s.block} wrap={false}>
        {titled && <SectionTitle title={title} />}
        <Text style={{ color: colors.muted }}>Sem alteração em relação ao plano atual.</Text>
      </View>
    )
  }
  const note      = line.current === null ? 'linha nova neste plano' : line.proposed === null ? 'deixa de operar neste plano' : undefined
  const hasDemand = Boolean((line.proposed ?? line.current)!.supply.kpis)
  const max       = Math.max(...line.supply.flatMap(d => d.hours.flatMap(h => [h.current, h.proposed, hasDemand ? h.demand : 0])))
  return (
    <>
      <View style={s.block} wrap={false}>
        {(titled || note) && <SectionTitle title={title} note={note} />}
        <Table dense columns={indicatorColumns} rows={indicatorRows(line)} />
      </View>
      <View style={s.block} wrap={false}>
        <SectionTitle title="Patamares de operação" note="ciclo e frequência em minutos" />
        <View style={s.halves}>
          <Bands title="Atual" line={line.current} />
          <Bands title="Proposto" line={line.proposed} />
        </View>
      </View>
      {line.sameSupply
        ? <Text style={[s.block, { color: colors.muted }]}>Oferta por hora sem alteração em relação ao plano atual.</Text>
        : line.supply.map(d => <SupplyChart key={d.direction} supply={d} max={max} hasDemand={hasDemand} />)}
    </>
  )
}

const sideText = (data: LineReportData) => [data.plan, data.validFrom && `desde ${date(data.validFrom)}`].filter(Boolean).join(', ') || '–'

export function ComparisonPage({ current, proposed, footer }: { current: LineReportData; proposed: LineReportData; footer: string }) {
  const lines  = compareLines(current, proposed)
  const family = lines.length > 1
  const total  = (label: string, value: (d: LineReportData) => number) => {
    const row: Indicator = { label, kind: 'count', current: value(current), proposed: value(proposed) }
    return { label, value: number(value(proposed)), detail: `atual ${number(value(current))}  •  ${change(row)}` }
  }
  return (
    <ReportPage footer={footer}>
      <ReportHeader overline="COMPARATIVO COM O PLANO ATUAL" title={proposed.title}>
        <Text style={{ fontWeight: 600 }}>{proposed.dayType}</Text>
        <Text style={base.caption}>Atual: {sideText(current)}</Text>
        <Text style={base.caption}>Proposto: {sideText(proposed)}</Text>
      </ReportHeader>
      {/* the lines of a family share cars: their fleets don't add up to the total */}
      {family && (
        <Figures items={[
          total('Frota total',       d => d.fleet),
          total('Viagens/dia total', d => d.operators.reduce((n, o) => n + o.trips, 0)),
          total('Km/dia total',      d => d.km),
        ]} />
      )}
      {lines.map(line => <LineSection key={line.code} line={line} titled={family} />)}
    </ReportPage>
  )
}
