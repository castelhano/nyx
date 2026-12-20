import ExcelJS from 'exceljs'
import type { FuCompany, FuDayGroup, FuExtension, FuRegime } from '@nyx/schemas'
import { FU_REGIMES, type FuFleet } from './fu-geipot.calc'
import type { FuCompanyCalc } from './fu-geipot.service'

// The managing body's monthly FU workbook: a tab per company, SISTEMA adding them up, and DADOS with
// the hours behind the count. Same layout and formulas as theirs, but for what is listed in
// docs/architecture/transit/fu-geipot.md.

export interface FuWorkbookData { month: string; extension: FuExtension | null; companies: FuCompanyCalc[] }

const TABS: Record<FuCompany, { tab: string; title: string }> = {
  RC:   { tab: 'RC', title: 'RÁPIDO CUIABÁ' },
  VPAR: { tab: 'VP', title: 'VPAR TRANSPORTES' },
  CB:   { tab: 'CR', title: 'CARIBUS' },
  IT:   { tab: 'IT', title: 'INTEGRAÇÃO' },
}
const SYSTEM = 'SISTEMA'
const SOURCES = { PLAN: 'Planejamento', CITTATI: 'Cittati (programado)' }
const MONTHS  = ['JANEIRO', 'FEVEREIRO', 'MARÇO', 'ABRIL', 'MAIO', 'JUNHO', 'JULHO', 'AGOSTO', 'SETEMBRO', 'OUTUBRO', 'NOVEMBRO', 'DEZEMBRO']

// CARRO and % columns of each day type; extended: where the tab keeps the count of each regime
const GROUPS: { group: FuDayGroup; label: string; car: string; pct: string; extended: Record<FuRegime, string> }[] = [
  { group: 'DU',  label: 'Dia Útil', car: 'C', pct: 'D', extended: { '5x2': 'J', '6x1': 'K' } },
  { group: 'SAB', label: 'Sábado',   car: 'E', pct: 'F', extended: { '5x2': 'L', '6x1': 'M' } },
  { group: 'DOM', label: 'Domingo',  car: 'G', pct: 'H', extended: { '5x2': 'N', '6x1': 'O' } },
]
const FIRST = 7, LAST = 30, MAX = 31   // rows of the hours, and of their peak
const REGIME = '$H$3'                  // typed on SISTEMA, read by the other tabs

const GREY = 'FFC0C0C0', SALMON = 'FFFFCC99', INPUT = 'FFFFFFCC'
type Line = 'thin' | 'medium' | 'double'
// borders: one entry per side, e.g. { left: 'medium' }
interface Style { size?: number; bold?: boolean; fmt?: string; fill?: string; align?: 'left' | 'center'; border?: Partial<Record<'top' | 'left' | 'bottom' | 'right', Line>> }
const BOX = { top: 'thin', left: 'thin', bottom: 'thin', right: 'thin' } as const

const f = (formula: string): ExcelJS.CellFormulaValue => ({ formula })
const byRegime = (pick: (r: typeof FU_REGIMES[FuRegime]) => number) => `IF(${REGIME}="6x1",${pick(FU_REGIMES['6x1'])},${pick(FU_REGIMES['5x2'])})`

function put(ws: ExcelJS.Worksheet, range: string, value: ExcelJS.CellValue, s: Style = {}) {
  const [from] = range.split(':')
  if (range.includes(':')) ws.mergeCells(range)
  const cell = ws.getCell(from)
  cell.value     = value
  cell.font      = { name: 'Arial', size: s.size ?? 10, bold: s.bold ?? true }
  cell.alignment = { horizontal: s.align ?? 'center', vertical: 'middle' }
  if (s.fmt)  cell.numFmt = s.fmt
  if (s.fill) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: s.fill } }
  if (s.border) cell.border = Object.fromEntries(Object.entries(s.border).map(([side, style]) => [side, { style }]))
}

const hours = (minutes: number) => `${Math.floor(minutes / 60)}h${minutes % 60 ? String(minutes % 60).padStart(2, '0') : ''}`
const basisNote = (extension: FuExtension | null) => extension
  ? `Frota prolongada: espera até ${hours(extension.maxGapMinutes)}, hora extra até ${hours(extension.overtimeMinutes)}`
  : 'Frota pelo uso real'

interface TabInput {
  name: string; title: string; month: string; extension: FuExtension | null
  regime: ExcelJS.CellValue
  // the CARRO cell of an hour
  cars:  (group: typeof GROUPS[number], row: number) => ExcelJS.CellValue
  notes: string[]                        // at most 4, under the FU
}

function renderTab(wb: ExcelJS.Workbook, { name, title, month, extension, regime, cars, notes }: TabInput): ExcelJS.Worksheet {
  const ws = wb.addWorksheet(name, { views: [{ showGridLines: false }] })
  ;[4, 18.4, 13.9, 13.6, 13.9, 13, 13.4, 10.75].forEach((w, i) => { ws.getColumn(i + 1).width = w })
  const [year, m] = month.split('-').map(Number)

  put(ws, 'B2:H2', `FATOR DE UTILIZAÇÃO - ${title} ${MONTHS[m - 1]} ${year}`, { size: 11 })
  put(ws, 'B3:F3', basisNote(extension), { size: 9, bold: false, align: 'left' })
  put(ws, 'G3', 'Regime:', { size: 9 })
  put(ws, 'H3', regime, { border: BOX })

  // ── fleet by hour ──
  put(ws, 'B4', 'Faixa', { border: { top: 'thin' } })
  put(ws, 'B5', 'Horária')
  put(ws, 'C4:H4', 'FROTA OPERANTE', { border: { left: 'medium', top: 'thin', bottom: 'thin' } })
  put(ws, 'B6', null, { border: { bottom: 'double' } })
  for (const { label, car, pct } of GROUPS) {
    put(ws, `${car}5:${pct}5`, label, { border: { left: 'medium', top: 'thin', bottom: 'thin' } })
    put(ws, `${car}6`, 'CARRO', { border: { left: 'medium', right: 'thin', top: 'thin', bottom: 'double' } })
    put(ws, `${pct}6`, '%', { border: { left: 'thin', top: 'thin', bottom: 'double' } })
  }
  const hh = (h: number) => `${String(h).padStart(2, '0')}:00`
  for (let r = FIRST; r <= LAST; r++) {
    put(ws, `B${r}`, `${hh(r - FIRST)} - ${hh(r - FIRST + 1)}`, { border: { bottom: 'thin' } })
    for (const g of GROUPS) {
      put(ws, `${g.car}${r}`, cars(g, r), { fmt: '0', border: { left: 'medium', right: 'thin', bottom: 'thin' } })
      put(ws, `${g.pct}${r}`, f(`${g.car}${r}/$C$${MAX}`), { bold: false, fmt: '0.0%', border: { left: 'thin', bottom: 'thin' } })
    }
    ws.getRow(r).height = 15
  }
  put(ws, `B${MAX}`, 'Máximo', { border: { top: 'double', bottom: 'double' } })
  for (const { car, pct } of GROUPS) {
    put(ws, `${car}${MAX}`, f(`MAX(${car}${FIRST}:${car}${LAST})`), { border: { left: 'medium', right: 'thin', top: 'double', bottom: 'double' } })
    put(ws, `${pct}${MAX}`, f(`MAX(${pct}${FIRST}:${pct}${LAST})`), { fmt: '0.0%', border: { left: 'thin', top: 'double', bottom: 'double' } })
  }
  ws.getRow(32).height = 7.5

  // ── the FU ──
  const steps: [string, string, string, string][] = [
    ['Duração Equivalente da Operação [ (Soma do % em dia útil/100) ]', 'A', `SUM(D${FIRST}:D${LAST})/100`, '0.00%'],
    ['Jornada Diária de Trabalho', 'B', `${byRegime(r => r.shiftMinutes)}/1440`, 'hh:mm'],
    ['Coeficiente de Utilização em Horas Normais (A/B)', 'C', 'H33*100/(24*H34)', '0.00'],
    ['Horas Extras [(C-2) se positivo, se negativo, adotar zero]', 'D', 'IF((H35-2)<0,0,H35-2)', '0.00'],
    ['Horas Normais (C – D)', 'E', 'H35-H36', '0.00'],
    ['Coeficiente de Utilização (E + (D x 1,5) )*', 'F', '(H37+(H36*1.5))', '0.00'],
    ['Percentual de Pessoal para Cobrir Folgas, Férias e Reserva', 'G', 'F67', '0.00%'],
    ['Pessoal para Cobrir Folgas, Férias e Reserva (F x G/100)', 'H', 'H39*H38', '0.00'],
  ]
  steps.forEach(([label, letter, formula, fmt], i) => {
    const r = 33 + i
    put(ws, `B${r}:F${r}`, label, { size: 9, align: 'left', border: { top: 'thin', bottom: 'thin', right: 'thin' } })
    put(ws, `G${r}`, `( ${letter} )`, { border: { top: 'thin', bottom: 'thin', right: 'thin' } })
    put(ws, `H${r}`, f(formula), { fmt, fill: GREY, border: { left: 'thin', top: 'thin', bottom: 'thin' } })
    ws.getRow(r).height = 15
  })
  put(ws, 'B41:G41', 'Fator de utilização de Motoristas e Cobradores (F + H)', { size: 9, align: 'left', border: { top: 'thin', bottom: 'thin', right: 'thin' } })
  put(ws, 'H41', f('H38+H40'), { size: 11, fmt: '0.00', fill: SALMON, border: { top: 'medium', left: 'medium', bottom: 'medium', right: 'medium' } })
  ws.getRow(41).height = 15
  notes.forEach((note, i) => put(ws, `B${42 + i}:H${42 + i}`, note, { size: 8, bold: false, align: 'left' }))

  // ── memória de cálculo ──
  const label = (cell: string, text: string) => put(ws, cell, text, { size: 9, align: 'left' })
  const value = (cell: string, formula: string, fmt = '0.00%') => put(ws, cell, f(formula), { fmt, border: BOX })
  put(ws, 'A47', 'Memória de Cálculo:', { size: 14, align: 'left' })
  ws.getRow(47).height = 17.35
  label('A49', '  - Redução de frota:')
  label('B50', '      Sáb.')
  value('C50', `D${MAX}-F${MAX}`, '0.0%')
  label('D50', '   Dom.')
  value('E50', `D${MAX}-H${MAX}`, '0.0%')
  label('A52', '  - Percentual de substituto para cobrir folgas:')
  value('E52', `${byRegime(r => r.daysOff)}-C50-E50`, '0.0%')
  label('A54', '  - Percentual para cobrir repouso semanal remunerado:')
  value('F54', `IF(E52>0,E52/${byRegime(r => r.workDays)},0)`)
  label('A56', '  - Percentual para cobrir repouso em feriados:')
  value('F56', `(12/365)*H${MAX}`)
  label('A58', '  - Percentual necessário para cobrir folgas ( FO ):')
  value('F58', 'F56+F54')
  label('A60', '  - Percentual para cobrir férias ( FE ):')
  value('F60', '(1/12)/(1-(1/12))')
  label('A62', '  - Percentual para cobrir faltas :')
  label('D62', 'Atestados Médicos')
  value('F62', '(15/365)*0.12')
  label('D63', 'Faltas ')
  value('F63', '5/365')
  label('A65', '  - Percentual de pessoal-reserva ( RE ) :')
  value('F65', 'F63+F62')
  label('A67', '  - Percentual de Folgas, Férias e Reserva (FO+FE+RE):')
  value('F67', 'F65+F60+F58')

  // the rows anchored: ExcelJS only anchors the columns, and a relative row is ignored on opening
  Object.assign(ws.pageSetup, { paperSize: 9, orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 1, printArea: 'A$1:H$67' })
  ws.pageSetup.margins = { left: 0.47, right: 0.32, top: 0.28, bottom: 0.2, header: 0.5, footer: 0.5 }
  return ws
}

// Extended, the vehicles depend on the shift, so both counts are kept beside the print area
function renderExtendedCounts(ws: ExcelJS.Worksheet, fleet: Record<FuRegime, FuFleet>) {
  put(ws, 'J4:O4', 'Frota prolongada em cada regime', { border: BOX })
  for (const { group, label, extended } of GROUPS) {
    put(ws, `${extended['5x2']}5:${extended['6x1']}5`, label, { border: BOX })
    for (const regime of Object.keys(extended) as FuRegime[]) {
      put(ws, `${extended[regime]}6`, regime, { border: BOX })
      fleet[regime][group].forEach((n, h) => put(ws, `${extended[regime]}${FIRST + h}`, n, { bold: false, border: BOX }))
    }
  }
}

function renderData(wb: ExcelJS.Workbook, { companies, extension }: FuWorkbookData) {
  const ws = wb.addWorksheet('DADOS', { views: [{ state: 'frozen', ySplit: 1 }] })
  const head = ['Empresa', 'Fonte', 'Tipo de dia', 'Carro', 'Linha', 'Tabela', 'Início', 'Fim', ...(extension ? ['Fim prolongado 5x2', 'Fim prolongado 6x1'] : [])]
  const widths = [16, 19, 12, 8, 18, 18, 9, 9, 20, 20]
  const cols = 'ABCDEFGHIJ'
  head.forEach((h, i) => {
    put(ws, `${cols[i]}1`, h, { fill: GREY, border: BOX })
    ws.getColumn(i + 1).width = widths[i]
    ws.getColumn(i + 1).alignment = { horizontal: 'center' }
    if (i >= 6) ws.getColumn(i + 1).numFmt = '[hh]:mm'   // past 24:00 on the next day's small hours
  })
  const dayLabel = new Map(GROUPS.map(g => [g.group, g.label]))
  for (const c of companies) for (const r of c.rows) {
    ws.addRow([
      c.name, SOURCES[c.source], dayLabel.get(r.group), r.car, r.lines.join(' / '), r.table, r.start / 1440, r.end / 1440,
      ...(r.extendedEnd ? [r.extendedEnd['5x2'] / 1440, r.extendedEnd['6x1'] / 1440] : []),
    ])
  }
  Object.assign(ws.pageSetup, { paperSize: 9, orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: '1:1' })
  ws.autoFilter = `A1:${cols[head.length - 1]}${ws.rowCount}`
}

export function renderFuGeipot(data: FuWorkbookData): ExcelJS.Workbook {
  const { month, extension, companies } = data
  const wb = new ExcelJS.Workbook()
  // the formulas carry no value: whoever opens it calculates them
  wb.calcProperties.fullCalcOnLoad = true

  for (const { company, source, basis, fleet } of companies) {
    const ws = renderTab(wb, {
      month, extension, name: TABS[company].tab, title: TABS[company].title,
      regime: f(`${SYSTEM}!${REGIME}`),
      cars: (g, r) => extension
        ? f(`IF(${REGIME}="6x1",${g.extended['6x1']}${r},${g.extended['5x2']}${r})`)
        : fleet['5x2'][g.group][r - FIRST],
      notes: [`Fonte: ${SOURCES[source]}`, ...GROUPS.map(g => `${g.label}: ${basis[g.group] ?? 'sem dados'}`)],
    })
    if (extension) renderExtendedCounts(ws, fleet)
  }

  const all    = companies.length === Object.keys(TABS).length
  const system = renderTab(wb, {
    month, extension, name: SYSTEM, regime: '5x2',
    title: all ? 'SISTEMA CUIABÁ' : companies.map(c => TABS[c.company].title).join(' + '),
    cars:  (g, r) => f(companies.map(c => `${TABS[c.company].tab}!${g.car}${r}`).join('+')),
    notes: companies.map(c => `${c.name}: ${SOURCES[c.source]}`),
  })
  const regime = system.getCell('H3')
  regime.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: INPUT } }
  regime.dataValidation = { type: 'list', allowBlank: false, formulae: ['"5x2,6x1"'], showErrorMessage: true, error: 'Escolha 5x2 ou 6x1' }

  renderData(wb, data)
  return wb
}
