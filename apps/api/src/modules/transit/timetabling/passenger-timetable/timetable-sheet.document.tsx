import { Document, StyleSheet, Text, View } from '@react-pdf/renderer'
import { base, colors } from '../../../../core/pdf/pdf-theme'
import { ReportHeader, ReportPage } from '../../../../core/pdf/pdf-components'
import { DIRECTION_LABEL, clock, date } from '../vehicle-plan/line-report/line-report.format'
import type { SheetDirection, TimetableSheet } from './timetable-sheet'

// across the page, shared by the day type's directions; letters need wider ones
const COLUMNS = 12
const LETTERED_COLUMNS = 10
const LEGEND_COLUMNS = 2
// room for the day types and the legend, under the header
const PAGE_HEIGHT = 680
// a day type's title, its directions' names and the gap to the next one
const DAY_HEIGHT  = 60
const LEGEND_ROW  = 12
// the largest that fits the line's sheet in one page is used
const SIZES = [
  { font: 11,  row: 18 },
  { font: 10,  row: 15.5 },
  { font: 9,   row: 13 },
  { font: 8,   row: 11 },
  { font: 7,   row: 9.2 },
]

const s = StyleSheet.create({
  day:        { marginBottom: 14 },
  dayHead:    { flexDirection: 'row', alignItems: 'baseline', gap: 8, backgroundColor: colors.surface, paddingVertical: 4, paddingHorizontal: 8, marginBottom: 6 },
  dayName:    { fontSize: 11, fontWeight: 700, color: colors.accent },
  directions: { flexDirection: 'row', gap: 22 },
  direction:  { flexDirection: 'row', alignItems: 'baseline', gap: 5, borderBottomWidth: 0.75, borderBottomColor: colors.muted, paddingBottom: 3, marginBottom: 2 },
  // read across, then the next row
  times:      { flexDirection: 'row', flexWrap: 'wrap' },
  time:       { flexDirection: 'row', alignItems: 'center' },
  note:       { fontWeight: 600, color: colors.accent, marginLeft: 1.5 },
  legend:     { flexDirection: 'row', flexWrap: 'wrap' },
  legendItem: { width: `${100 / LEGEND_COLUMNS}%`, flexDirection: 'row', gap: 5, paddingRight: 10, height: LEGEND_ROW, fontSize: 8 },
  legendKey:  { width: 14, fontWeight: 600, color: colors.accent },
})

type Size = (typeof SIZES)[number]

const columnsOf = (sheet: TimetableSheet, directions: SheetDirection[]) =>
  Math.floor((sheet.legend.length ? LETTERED_COLUMNS : COLUMNS) / Math.max(1, directions.length))

function sizeOf(sheet: TimetableSheet): Size {
  const { days, legend } = sheet
  const rows  = days.reduce((n, { directions }) => n + Math.max(1, ...directions.map(d => Math.ceil(d.departures.length / columnsOf(sheet, directions)))), 0)
  const fixed = days.length * DAY_HEIGHT + Math.ceil(legend.length / LEGEND_COLUMNS) * LEGEND_ROW
  return SIZES.find(size => fixed + rows * size.row <= PAGE_HEIGHT) ?? SIZES[SIZES.length - 1]
}

function Departures({ way, columns, size }: { way: SheetDirection; columns: number; size: Size }) {
  return (
    <View style={{ flex: 1 }}>
      <View style={s.direction}>
        <Text style={{ fontSize: 9, fontWeight: 600 }}>{DIRECTION_LABEL[way.direction]}</Text>
        {way.origin && <Text style={base.caption}>saída de {way.origin}</Text>}
      </View>
      <View style={s.times}>
        {way.departures.map((t, i) => (
          <View key={i} style={[s.time, { width: `${100 / columns}%`, height: size.row }]}>
            <Text style={[base.mono, { fontSize: size.font }]}>{clock(t.minutes)}</Text>
            {t.notes.length > 0 && <Text style={[s.note, { fontSize: size.font * 0.65 }]}>{t.notes.join(' ')}</Text>}
          </View>
        ))}
      </View>
    </View>
  )
}

function SheetPage({ sheet, validFrom }: { sheet: TimetableSheet; validFrom: Date | null }) {
  const size = sizeOf(sheet)
  return (
    <ReportPage footer={validFrom ? `Horários válidos a partir de ${date(validFrom)}` : ''} unnumbered>
      <ReportHeader overline="HORÁRIOS DE PARTIDA" title={`${sheet.code}  ${sheet.name}`} />
      {sheet.days.map(day => (
        <View key={day.title} style={s.day}>
          <View style={s.dayHead}>
            <Text style={s.dayName}>{day.title}</Text>
            {day.note && <Text style={base.caption}>{day.note}</Text>}
          </View>
          {day.directions.length === 0 && <Text style={{ color: colors.muted, paddingHorizontal: 8 }}>Não opera</Text>}
          <View style={s.directions}>
            {day.directions.map(way => <Departures key={way.direction} way={way} columns={columnsOf(sheet, day.directions)} size={size} />)}
          </View>
        </View>
      ))}
      <View style={s.legend}>
        {sheet.legend.map(n => (
          <View key={n.key} style={s.legendItem}>
            <Text style={s.legendKey}>{n.key}</Text>
            <Text style={{ flex: 1 }}>{n.text}</Text>
          </View>
        ))}
      </View>
    </ReportPage>
  )
}

export function TimetableDocument({ sheets, validFrom }: { sheets: TimetableSheet[]; validFrom: Date | null }) {
  return (
    <Document title="Horários de partida" language="pt-BR">
      {sheets.map(sheet => <SheetPage key={sheet.code} sheet={sheet} validFrom={validFrom} />)}
    </Document>
  )
}
