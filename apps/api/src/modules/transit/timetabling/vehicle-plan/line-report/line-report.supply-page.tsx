import { StyleSheet, Text, View } from '@react-pdf/renderer'
import { base, colors } from '../../../../../core/pdf/pdf-theme'
import { Figures, ReportHeader, ReportPage } from '../../../../../core/pdf/pdf-components'
import { HourlyChart, type HourlyChartRow } from '../../../../../core/pdf/pdf-hourly-chart'
import { DIRECTION_LABEL, number } from './line-report.format'
import type { LineFigures } from './line-report.data'
import type { HourFigures } from './line-report.supply'

// A4 landscape inside the margins
const CHART_WIDTH  = 769
const CHART_HEIGHT = { one: 250, several: 84 }

const s = StyleSheet.create({
  chart:  { marginBottom: 9 },
  head:   { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 4 },
  name:   { fontSize: 10, fontWeight: 600 },
  legend: { flexDirection: 'row', alignItems: 'center', gap: 4 },
})

const FULL     = { color: colors.danger, background: colors.dangerSurface }
const CROWDED  = { color: colors.warning, background: colors.warningSurface }

// same levels as the modal: from 90% it is close to full, past 100% someone stays behind
function occupancyCell({ demand, supply }: HourFigures): HourlyChartRow['cells'][number] {
  if (supply === 0) return demand > 0 ? { text: 's/ oferta', tint: FULL } : { text: '–' }
  const share = demand / supply
  return { text: `${number(share * 100)}%`, ...(share > 1 ? { tint: FULL } : share > 0.9 ? { tint: CROWDED } : {}) }
}

function Legend({ color, label, thin }: { color: string; label: string; thin?: boolean }) {
  return (
    <View style={s.legend}>
      <View style={{ width: 9, height: thin ? 2 : 7, backgroundColor: color }} />
      <Text style={base.caption}>{label}</Text>
    </View>
  )
}

export function SupplyPage({ line, subtitle, footer }: { line: LineFigures; subtitle: string; footer: string }) {
  const { kpis, occupancy, fullHours, uncoveredHours, directions, avgCapacity, renewalIndex, demandFrom } = line.supply
  const max    = Math.max(...directions.flatMap(d => d.hours.flatMap(h => [h.demand, h.supply])))
  const cells  = (hours: HourFigures[], value: (h: HourFigures) => number) => hours.map(h => ({ text: number(value(h)) }))
  const source = [
    `Oferta: capacidade média de ${avgCapacity} lugares por viagem${renewalIndex > 0 ? `, mais ${number(renewalIndex)}% de renovação` : ''}`,
    ...(demandFrom ? [`demanda de ${demandFrom}`] : []),
    'passageiros por hora de saída',
  ].join('  •  ')

  return (
    <ReportPage orientation="landscape" footer={footer}>
      <ReportHeader overline="OFERTA X DEMANDA" title={`${line.code}  ${line.name}`}>
        <Text style={{ fontWeight: 600 }}>{subtitle}</Text>
      </ReportHeader>

      {kpis ? (
        <Figures items={[
          { label: 'Demanda',             value: number(kpis.totalDailyDemand), detail: 'passageiros/dia' },
          { label: 'Oferta',              value: number(kpis.totalDailySupply), detail: 'lugares/dia' },
          { label: 'Ocupação média',      value: occupancy === null ? '–' : `${number(occupancy * 100)}%`, detail: 'demanda / oferta' },
          { label: 'Horas acima de 100%', value: number(fullHours), detail: 'em algum sentido' },
          { label: 'Horas sem viagem',    value: number(uncoveredHours), detail: 'com demanda, em algum sentido' },
        ]} />
      ) : <Text style={{ color: colors.muted, marginBottom: 12 }}>Sem demanda registrada para este tipo de dia.</Text>}

      {directions.map(({ direction, hours }) => (
        <View key={direction} style={s.chart} wrap={false}>
          <View style={s.head}>
            <Text style={s.name}>{DIRECTION_LABEL[direction]}</Text>
            <Legend color={colors.supply} label="Oferta" />
            {kpis && <Legend color={colors.demand} label="Demanda" thin />}
          </View>
          <HourlyChart
            width={CHART_WIDTH}
            height={directions.length > 1 ? CHART_HEIGHT.several : CHART_HEIGHT.one}
            hours={hours.map(h => `${String(h.hour).padStart(2, '0')}h`)}
            bars={hours.map(h => h.supply)}
            line={kpis ? hours.map(h => h.demand) : []}
            max={max}
            rows={[
              { label: 'Oferta', cells: cells(hours, h => h.supply) },
              ...(kpis ? [
                { label: 'Demanda', cells: cells(hours, h => h.demand) },
                { label: 'Ocupação', cells: hours.map(occupancyCell) },
              ] : []),
            ]}
          />
        </View>
      ))}
      <Text style={base.caption}>{source}</Text>
    </ReportPage>
  )
}
