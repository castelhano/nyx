import type { ReactNode } from 'react'
import { Page, StyleSheet, Text, View } from '@react-pdf/renderer'
import { base, colors, PAGE_MARGIN } from './pdf-theme'

// Building blocks shared by the system's PDF reports.

const s = StyleSheet.create({
  header:      { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', paddingBottom: 12, marginBottom: 14, borderBottomWidth: 1.5, borderBottomColor: colors.accent },
  overline:    { fontSize: 7.5, fontWeight: 600, color: colors.accent, marginBottom: 4 },
  title:       { fontSize: 17, fontWeight: 700 },
  headerSide:  { alignItems: 'flex-end', gap: 3 },
  footer:      { position: 'absolute', left: PAGE_MARGIN, right: PAGE_MARGIN, bottom: 22, flexDirection: 'row', justifyContent: 'space-between', paddingTop: 6, borderTopWidth: 0.5, borderTopColor: colors.line },
  tag:         { fontSize: 7.5, fontWeight: 600, paddingVertical: 2.5, paddingHorizontal: 7, borderRadius: 3 },
  section:     { marginBottom: 14 },
  sectionHead: { flexDirection: 'row', alignItems: 'baseline', gap: 6, marginBottom: 5 },
  sectionName: { fontSize: 10, fontWeight: 600 },
  figures:     { flexDirection: 'row', backgroundColor: colors.surface, borderRadius: 4, paddingVertical: 10, marginBottom: 16 },
  figure:      { flex: 1, paddingHorizontal: 12, borderLeftWidth: 0.5, borderLeftColor: colors.line },
  figureValue: { fontSize: 16, fontWeight: 700, marginTop: 3, marginBottom: 3 },
  row:         { flexDirection: 'row', borderBottomWidth: 0.5, borderBottomColor: colors.line, paddingVertical: 4.5 },
  headRow:     { flexDirection: 'row', borderBottomWidth: 0.75, borderBottomColor: colors.muted, paddingBottom: 4 },
  headCell:    { fontSize: 7, fontWeight: 500, color: colors.muted },
})

interface ReportPageProps {
  orientation?: 'portrait' | 'landscape'
  footer:       string
  // pages handed out one by one
  unnumbered?:  boolean
  children:     ReactNode
}

export function ReportPage({ orientation = 'portrait', footer, unnumbered, children }: ReportPageProps) {
  return (
    <Page size="A4" orientation={orientation} style={base.page}>
      {children}
      <View fixed style={s.footer}>
        <Text style={base.caption}>{footer}</Text>
        {!unnumbered && <Text style={base.caption} render={({ pageNumber, totalPages }) => `${pageNumber} de ${totalPages}`} />}
      </View>
    </Page>
  )
}

export function ReportHeader({ overline, title, children }: { overline: string; title: string; children?: ReactNode }) {
  return (
    <View style={s.header}>
      <View style={{ flex: 1, paddingRight: 16 }}>
        <Text style={s.overline}>{overline}</Text>
        <Text style={s.title}>{title}</Text>
      </View>
      <View style={s.headerSide}>{children}</View>
    </View>
  )
}

export function Tag({ children, tone = 'neutral' }: { children: string; tone?: 'neutral' | 'warning' }) {
  const color = tone === 'warning'
    ? { color: colors.warning, backgroundColor: colors.warningSurface }
    : { color: colors.accent, backgroundColor: colors.surface }
  return <Text style={[s.tag, color]}>{children}</Text>
}

export function SectionTitle({ title, note }: { title: string; note?: string }) {
  return (
    <View style={s.sectionHead}>
      <Text style={s.sectionName}>{title}</Text>
      {note && <Text style={base.caption}>{note}</Text>}
    </View>
  )
}

export function Section({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <View style={s.section} wrap={false}>
      <SectionTitle title={title} note={note} />
      {children}
    </View>
  )
}

export function Legend({ color, label, thin }: { color: string; label: string; thin?: boolean }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
      <View style={{ width: 9, height: thin ? 2 : 7, backgroundColor: color }} />
      <Text style={base.caption}>{label}</Text>
    </View>
  )
}

export interface Figure { label: string; value: string; detail?: string }

export function Figures({ items }: { items: Figure[] }) {
  return (
    <View style={s.figures}>
      {items.map((f, i) => (
        <View key={f.label} style={i === 0 ? [s.figure, { borderLeftWidth: 0 }] : s.figure}>
          <Text style={base.caption}>{f.label}</Text>
          <Text style={s.figureValue}>{f.value}</Text>
          {f.detail && <Text style={base.caption}>{f.detail}</Text>}
        </View>
      ))}
    </View>
  )
}

export interface Column<T> {
  label:   string
  // share of the table's width
  flex:    number
  align?:  'left' | 'right'
  strong?: boolean
  // figures or times; right-aligned columns always are
  mono?:   boolean
  value:   (row: T) => string
}

export function Table<T>({ columns, rows, dense }: { columns: Column<T>[]; rows: T[]; dense?: boolean }) {
  const cell = (c: Column<T>, i: number) =>
    ({ flex: c.flex, textAlign: c.align ?? 'left', paddingRight: i === columns.length - 1 ? 0 : 6 }) as const
  return (
    <View>
      <View style={s.headRow}>
        {columns.map((c, i) => <Text key={c.label} style={[s.headCell, cell(c, i)]}>{c.label}</Text>)}
      </View>
      {rows.map((row, r) => (
        <View key={r} style={dense ? [s.row, { paddingVertical: 2.5 }] : s.row} wrap={false}>
          {columns.map((c, i) => <Text key={c.label} style={[c.mono || c.align === 'right' ? base.mono : {}, cell(c, i), { fontWeight: c.strong ? 600 : 400 }]}>{c.value(row)}</Text>)}
        </View>
      ))}
    </View>
  )
}
