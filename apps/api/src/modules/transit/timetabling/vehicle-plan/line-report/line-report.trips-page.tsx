import { StyleSheet, Text, View } from '@react-pdf/renderer'
import { base, colors } from '../../../../../core/pdf/pdf-theme'
import { ReportHeader, ReportPage, SectionTitle } from '../../../../../core/pdf/pdf-components'
import { DIRECTION_LABEL, clock, range } from './line-report.format'
import { splitColumns, type Departure, type DirectionDepartures } from './line-report.trips'
import type { LineFigures } from './line-report.data'

// across the page, shared by the line's directions
const COLUMNS = 4
// past this many rows on the page they are drawn closer, so the busiest lines still fit one page
const ROOMY_ROWS = 38

const s = StyleSheet.create({
  directions: { flexDirection: 'row', gap: 20 },
  name:       { fontSize: 9, fontWeight: 600 },
  columns:    { flexDirection: 'row', gap: 14, marginTop: 5 },
  row:        { flexDirection: 'row', borderBottomWidth: 0.5, borderBottomColor: colors.line },
  headRow:    { flexDirection: 'row', borderBottomWidth: 0.75, borderBottomColor: colors.muted, paddingBottom: 3 },
  time:       { flex: 1.1, fontWeight: 600 },
  figure:     { flex: 1, textAlign: 'right' },
  note:       { flex: 0.8, textAlign: 'right', fontWeight: 600, color: colors.accent },
  notes:      { flexDirection: 'row', flexWrap: 'wrap', marginTop: 8 },
  noteItem:   { width: '33.3%', flexDirection: 'row', gap: 5, paddingRight: 8, marginBottom: 3, fontSize: 7.5 },
  noteKey:    { width: 12, fontWeight: 600, color: colors.accent },
})

function DepartureColumn({ rows, dense }: { rows: Departure[]; dense: boolean }) {
  if (rows.length === 0) return <View style={{ flex: 1 }} />
  return (
    <View style={{ flex: 1 }}>
      <View style={s.headRow}>
        <Text style={[base.caption, { flex: 1.1 }]}>Partida</Text>
        <Text style={[base.caption, s.figure]}>Interv.</Text>
        <Text style={[base.caption, s.figure]}>Perc.</Text>
        <Text style={[base.caption, { flex: 0.8 }]} />
      </View>
      {rows.map((d, i) => (
        <View key={i} style={[base.mono, s.row, { paddingVertical: dense ? 1 : 1.9 }]}>
          <Text style={s.time}>{clock(d.departure)}</Text>
          <Text style={s.figure}>{d.interval ?? '–'}</Text>
          <Text style={[s.figure, { color: colors.muted }]}>{d.minutes}</Text>
          <Text style={s.note}>{d.notes.join(' ')}</Text>
        </View>
      ))}
    </View>
  )
}

function directionNote({ origin, departures, minInterval, maxInterval }: DirectionDepartures): string {
  return [
    ...(origin ? [`de ${origin}`] : []),
    `${departures.length} ${departures.length === 1 ? 'partida' : 'partidas'}`,
    ...(minInterval === null || maxInterval === null ? [] : [`intervalo de ${range(minInterval, maxInterval, String, ' a ')} min`]),
  ].join('  •  ')
}

const columnsPerDirection = (line: LineFigures) => Math.max(1, Math.floor(COLUMNS / line.departures.directions.length))
const rowsOf = (line: LineFigures) =>
  Math.max(...line.departures.directions.map(d => Math.ceil(d.departures.length / columnsPerDirection(line))))

function LineDepartures({ line, titled, dense }: { line: LineFigures; titled: boolean; dense: boolean }) {
  const { directions, notes } = line.departures
  return (
    <View style={{ marginBottom: 14 }} wrap={false}>
      {titled && <SectionTitle title={`${line.code}  ${line.name}`} />}
      <View style={s.directions}>
        {directions.map(d => (
          <View key={d.direction} style={{ flex: 1 }}>
            <Text style={s.name}>{DIRECTION_LABEL[d.direction]}</Text>
            <Text style={[base.caption, { marginTop: 2 }]}>{directionNote(d)}</Text>
            <View style={s.columns}>
              {splitColumns(d.departures, columnsPerDirection(line)).map((rows, i) => <DepartureColumn key={i} rows={rows} dense={dense} />)}
            </View>
          </View>
        ))}
      </View>
      {notes.length > 0 && (
        <View style={s.notes}>
          {notes.map(n => (
            <View key={n.key} style={s.noteItem}>
              <Text style={s.noteKey}>{n.key}</Text>
              <Text style={{ flex: 1 }}>{n.text}</Text>
            </View>
          ))}
        </View>
      )}
    </View>
  )
}

export function TripsPage({ lines, title, subtitle, footer }: { lines: LineFigures[]; title: string; subtitle: string; footer: string }) {
  const severalOrigins = lines.some(l => l.departures.directions.some(d => d.origin === null))
  const dense = lines.reduce((n, l) => n + rowsOf(l), 0) > ROOMY_ROWS
  return (
    <ReportPage footer={footer}>
      <ReportHeader overline="VIAGENS" title={title}>
        <Text style={{ fontWeight: 600 }}>{subtitle}</Text>
      </ReportHeader>
      {lines.map(line => <LineDepartures key={line.code} line={line} titled={lines.length > 1} dense={dense} />)}
      <Text style={base.caption}>
        Interv.: minutos desde a partida anterior{severalOrigins ? ' do mesmo ponto' : ''}  •  Perc.: duração da viagem em minutos
      </Text>
    </ReportPage>
  )
}
