import { Document, Text } from '@react-pdf/renderer'
import { base } from '../../../../../core/pdf/pdf-theme'
import { Figures, ReportHeader, ReportPage, Section, Table, Tag, type Column } from '../../../../../core/pdf/pdf-components'
import { DIRECTION_LABEL, clock, date, number, range } from './line-report.format'
import { SupplyPage } from './line-report.supply-page'
import { ComparisonPage } from './line-report.comparison-page'
import { TripsPage } from './line-report.trips-page'
import type { BandDirection, OperationBand } from './line-bands'
import type { DirectionFigures, LineFigures, LineReportData, OperatorFigures } from './line-report.data'

const DIRECTION_COUNT: Record<BandDirection, string> = { OUTBOUND: 'idas', INBOUND: 'voltas', CIRCULAR: 'circulares' }
const STATUS_LABEL = { DRAFT: 'RASCUNHO', ACTIVE: 'ATIVO', SUPERSEDED: 'SUBSTITUÍDO' } as const

function tripsDetail(lines: LineFigures[]): string {
  return (['OUTBOUND', 'INBOUND', 'CIRCULAR'] as BandDirection[]).flatMap(direction => {
    const trips = lines.flatMap(l => l.directions).filter(d => d.direction === direction).reduce((n, d) => n + d.trips, 0)
    return trips > 0 ? [`${trips} ${DIRECTION_COUNT[direction]}`] : []
  }).join(' + ')
}

const operatorColumns: Column<OperatorFigures>[] = [
  { label: 'Operadora',       flex: 3, strong: true, value: o => o.operator },
  { label: 'Tipo de veículo', flex: 3, value: o => o.vehicleType },
  { label: 'Frota',           flex: 1, align: 'right', value: o => number(o.fleet) },
  { label: 'Viagens',         flex: 1, align: 'right', value: o => number(o.trips) },
  { label: 'Km/dia',          flex: 1, align: 'right', value: o => number(o.km) },
]

const directionColumns: Column<DirectionFigures>[] = [
  { label: 'Sentido',        flex: 1.1, strong: true, value: d => DIRECTION_LABEL[d.direction] },
  { label: 'Origem',         flex: 2.2, value: d => d.origin },
  { label: 'Destino',        flex: 2.2, value: d => d.destination },
  { label: 'Extensão (km)',  flex: 1.4, align: 'right', value: d => (d.extensionKm === null ? '–' : number(d.extensionKm, 2)) },
  { label: 'Viagens',        flex: 1,   align: 'right', value: d => number(d.trips) },
  { label: 'Primeira',       flex: 1,   align: 'right', value: d => clock(d.first) },
  { label: 'Última',         flex: 1,   align: 'right', value: d => clock(d.last) },
  { label: 'Percurso (min)', flex: 1.4, align: 'right', value: d => range(d.minMinutes, d.maxMinutes, String, ' a ') },
  { label: 'Km/dia',         flex: 1,   align: 'right', value: d => number(d.km) },
]

function bandColumns(bands: OperationBand[]): Column<OperationBand>[] {
  const count = (label: string, value: (b: OperationBand) => number): Column<OperationBand>[] =>
    bands.some(b => value(b) > 0) ? [{ label, flex: 1, align: 'right', value: b => number(value(b)) }] : []
  const minutes = (v: number | null) => (v === null ? '–' : String(v))
  return [
    { label: 'Faixa', flex: 2, strong: true, mono: true, value: b => range(b.from, b.to, clock, ' • ') },
    { label: 'Frota', flex: 1, align: 'right', value: b => number(b.fleet) },
    ...count('Idas', b => b.outbound),
    ...count('Voltas', b => b.inbound),
    ...count('Viagens', b => b.circular),
    { label: 'Ciclo (min)',     flex: 1.2, align: 'right', value: b => minutes(b.cycleMinutes) },
    { label: 'Frequência (min)', flex: 1.2, align: 'right', value: b => minutes(b.intervalMinutes) },
  ]
}

function lineNote(line: LineFigures): string {
  return [
    line.approvalRef ? `OSO ${line.approvalRef}${line.osoPending ? ' (alterada neste plano)' : ''}` : 'Sem OSO vinculada',
    `${line.fleet} ${line.fleet === 1 ? 'veículo' : 'veículos'}`,
    ...(line.avgSpeed === null ? [] : [`${number(line.avgSpeed, 1)} km/h`]),
    ...(line.occupancy === null ? [] : [`ocupação média ${number(line.occupancy * 100)}%`]),
  ].join('  •  ')
}

function LineSections({ line }: { line: LineFigures }) {
  const cycleNote = line.oneWay
    ? 'ciclo = viagem + retorno sem passageiros; faixa por saídas de cada sentido'
    : 'ciclo completo; faixa e frequência pelas saídas de um sentido'
  return (
    <>
      <Section title={`${line.code}  ${line.name}`} note={lineNote(line)}>
        <Table columns={directionColumns} rows={line.directions} />
      </Section>
      <Section title={`Patamares de operação  ${line.code}`} note={cycleNote}>
        <Table columns={bandColumns(line.bands)} rows={line.bands} />
      </Section>
    </>
  )
}

interface LineReportProps {
  data:        LineReportData
  // the plan in force, for the optional comparison page
  current:     LineReportData | null
  generatedAt: Date
}

export function LineReportDocument({ data, current, generatedAt }: LineReportProps) {
  const trips    = data.operators.reduce((n, o) => n + o.trips, 0)
  const validity = data.validFrom && `Vigência: ${date(data.validFrom)}${data.validTo ? ` a ${date(data.validTo)}` : ''}`
  const variants = data.lines.slice(1).map(l => l.code)
  const footer   = [`Linha ${data.lines[0].code}`, data.dayType, data.plan, `gerado em ${generatedAt.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}`].filter(Boolean).join('  •  ')

  return (
    <Document title={`Plano operacional ${data.lines[0].code} ${data.dayType}`} language="pt-BR">
      <ReportPage footer={footer}>
        <ReportHeader overline={`PLANO OPERACIONAL  •  ${data.scope}`} title={data.title}>
          <Tag tone={data.status === 'ACTIVE' ? 'neutral' : 'warning'}>{STATUS_LABEL[data.status]}</Tag>
          <Text style={{ fontWeight: 600 }}>{data.dayType}</Text>
          {data.plan && <Text style={base.caption}>Plano: {data.plan}</Text>}
          {validity && <Text style={base.caption}>{validity}</Text>}
        </ReportHeader>

        <Figures items={[
          { label: 'Frota',          value: number(data.fleet), detail: variants.length ? `inclui ${variants.join(', ')}` : 'veículos' },
          { label: 'Viagens/dia',    value: number(trips),      detail: tripsDetail(data.lines) },
          { label: 'Km/dia',         value: number(data.km),    detail: `+ ${number(data.idleKm)} km ociosos` },
          { label: 'Operação',       value: `${number((data.end - data.start) / 60, 1)} h`, detail: `${clock(data.start)} às ${clock(data.end)}` },
        ]} />

        <Section title="Frota e operadoras">
          <Table columns={operatorColumns} rows={data.operators} />
        </Section>

        {data.lines.map(line => <LineSections key={line.code} line={line} />)}
      </ReportPage>

      {data.lines.map(line => <SupplyPage key={line.code} line={line} subtitle={data.dayType} footer={footer} />)}

      <TripsPage lines={data.lines} title={data.title} subtitle={data.dayType} footer={footer} />

      {current && <ComparisonPage current={current} proposed={data} footer={footer} />}
    </Document>
  )
}
