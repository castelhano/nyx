import ExcelJS from 'exceljs'
import type { BaseGroup, ConsortiumCompany } from '../month-plans'
import type { KmSheetCell } from './km-sheet.calc'
import { LOGO_BASE64, LOGO_SIZE } from './km-sheet.logo'

// The managing body's monthly "Km Atual" workbook: one tab per company, DIA A DIA and SISTEMA KM,
// laid out as theirs (docs/architecture/transit/km-sheet.md). The companies we plan come filled;
// the others keep the tab's columns and formulas, to be typed or pasted in.

// label: the group's heading (DU); short: over each column (Úteis); base: the group of a company
// without this one on those days
export interface KmSheetGroup { key: string; base: BaseGroup; label: string; short: string; days: number }

export interface KmSheetCompanyData {
  lines: { code: string; cells: Record<string, KmSheetCell | undefined> }[]   // by group key
  days:  { fleet: number; trips: number; km: number }[]                       // one per day of the month
  // the period's km on DOP, to check DIA A DIA against
  dopKm: number
}

export interface KmSheetData {
  month:   string                                  // YYYY-MM
  groups:  KmSheetGroup[]
  // key: its group; base: DU, SAB or DOM, what a company without the group's column runs that day
  days:    { key: string; base: BaseGroup }[]
  companies: Partial<Record<KmSheetTab, KmSheetCompanyData>>
}

export type KmSheetTab = ConsortiumCompany

export const BASE_GROUPS: { key: BaseGroup; label: string; short: string }[] = [
  { key: 'DU', label: 'DU', short: 'Úteis' }, { key: 'SAB', label: 'SAB', short: 'Sáb' }, { key: 'DOM', label: 'DOM', short: 'Dom' },
]

// tabs in the workbook's order; blankRows: the line rows of an unfilled tab, as the original's
const TABS: { tab: KmSheetTab; title: string; abbr: string; blankRows: number }[] = [
  { tab: 'RC',   title: 'RÁPIDO CUIABÁ', abbr: 'RÁPIDO',     blankRows: 29 },
  { tab: 'CB',   title: 'CARIBUS',       abbr: 'CARIBUS',    blankRows: 24 },
  { tab: 'IT',   title: 'INTEGRAÇÃO',    abbr: 'INTEGRAÇÃO', blankRows: 29 },
  { tab: 'VPAR', title: 'VPAR',          abbr: 'VPAR',       blankRows: 38 },
]
const titleOf = (tab: KmSheetTab) => TABS.find(t => t.tab === tab)!

const MONTHS = ['JANEIRO', 'FEVEREIRO', 'MARÇO', 'ABRIL', 'MAIO', 'JUNHO', 'JULHO', 'AGOSTO', 'SETEMBRO', 'OUTUBRO', 'NOVEMBRO', 'DEZEMBRO']

const BLUE = 'FF00B0F0', GREY = 'FFA6A6A6', SALMON = 'FFFDE9D9', KM_FONT = 'FF1F497D'
const FMT1 = '_-* #,##0.0_-;-* #,##0.0_-;_-* "-"??_-;_-@_-'
const FMT2 = '_-* #,##0.00_-;-* #,##0.00_-;_-* "-"??_-;_-@_-'
const HOURS = '[h]:mm:ss'
const THIN = { style: 'thin' as const }
const BOX  = { top: THIN, left: THIN, bottom: THIN, right: THIN }

interface Style { size?: number; bold?: boolean; color?: string; fill?: string; fmt?: string; box?: boolean; align?: 'left' | 'right' }

const col = (n: number): string => (n > 26 ? col(Math.floor((n - 1) / 26)) : '') + String.fromCharCode(65 + (n - 1) % 26)
const f   = (formula: string): ExcelJS.CellFormulaValue => ({ formula })
// A1 to the cell; ExcelJS only anchors the columns, and a relative row is ignored on opening
const printArea = (lastCol: number, lastRow: number) => `A$1:${col(lastCol)}$${lastRow}`
const sumOf = (cells: string[]) => cells.join('+')

function put(ws: ExcelJS.Worksheet, from: string, value: ExcelJS.CellValue, s: Style = {}, to?: string) {
  if (to && to !== from) ws.mergeCells(`${from}:${to}`)
  const cell = ws.getCell(from)
  if (value !== null) cell.value = value
  cell.font      = { name: 'Cambria', size: s.size ?? 10, bold: s.bold, ...(s.color ? { color: { argb: s.color } } : {}) }
  cell.alignment = { horizontal: s.align ?? 'center', vertical: 'middle', wrapText: !s.align }
  if (s.fmt)  cell.numFmt = s.fmt
  if (s.fill) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: s.fill } }
  if (s.box !== false) cell.border = BOX
}

// where the other tabs read a company's totals; dayCells: its days of the month, by group
interface TabRefs { groups: KmSheetGroup[]; main: number; dayCells: Map<string, string>; hours: string; fleet: (g: number) => string; trips: (g: number) => string; km: (g: number) => string }

// sourceDays: the cells holding the month's days; null on the tab they are typed in
function renderCompany(wb: ExcelJS.Workbook, tab: KmSheetTab, data: KmSheetCompanyData | undefined, groups: KmSheetGroup[], sourceDays: Map<string, string> | null): TabRefs {
  const { title, blankRows } = titleOf(tab)
  const ws = wb.addWorksheet(tab, { views: [{ state: 'frozen', xSplit: 1, ySplit: 4, showGridLines: false }] })
  const n  = groups.length
  // the working day's group, behind the operational fleet and the PMM: Férias on a month with no DU
  const main = Math.max(0, groups.findIndex(g => g.base === 'DU' && g.days > 0))
  // first column of each section
  const FLEET = 2, TRIPS = FLEET + n, HOUR = TRIPS + n, EXT = HOUR + n, KM = EXT + 2 * n, SUM = KM + 2 * n
  const GENERAL = SUM + 2, PMM = SUM + 3
  const at = (c: number, r: number) => `${col(c)}${r}`

  const widths = [8.5, ...Array(n).fill(5.5), ...Array(n).fill(7.7), ...Array(n).fill(9.5), ...Array(2 * n).fill(7.6), ...Array(2 * n).fill(8.6), 9, 8, 9, 8]
  widths.forEach((w, i) => { ws.getColumn(i + 1).width = w })

  // ── header ──
  put(ws, 'A1', title, { bold: true, align: 'left', box: false }, 'E1')
  put(ws, 'A2', 'LINHA', { size: 9 }, 'A4')
  const heading = { bold: true }
  put(ws, at(FLEET, 2), 'FROTA', heading, at(TRIPS - 1, 3))
  put(ws, at(TRIPS, 2), 'VIAGEM', heading, at(HOUR - 1, 3))
  put(ws, at(HOUR, 2), 'HORAS TRABALHADAS', heading, at(EXT - 1, 3))
  put(ws, at(EXT, 2), 'KM', heading, at(KM - 1, 2))
  put(ws, at(KM, 2), 'KM TOTAL', heading, at(GENERAL, 2))
  put(ws, at(PMM, 2), 'PMM', heading, at(PMM, 4))
  put(ws, at(SUM, 3), 'Por Linha', heading, at(SUM + 1, 3))
  put(ws, at(GENERAL, 3), 'GERAL', heading, at(GENERAL, 4))
  put(ws, at(SUM, 4), 'Produtiva', { size: 9 })
  put(ws, at(SUM + 1, 4), 'Ociosa', { size: 9 })
  groups.forEach((g, i) => {
    for (const start of [FLEET, TRIPS, HOUR]) put(ws, at(start + i, 4), g.short, { size: 9 })
    for (const start of [EXT, KM]) {
      put(ws, at(start + 2 * i, 3), g.label, heading, at(start + 2 * i + 1, 3))
      put(ws, at(start + 2 * i, 4), 'Útil', { size: 9 })
      put(ws, at(start + 2 * i + 1, 4), 'Ociosa', { size: 9 })
    }
  })

  // ── lines (a couple of spare rows on a filled tab) ──
  const lines = data?.lines ?? []
  const first = 5
  const total = first + (data ? lines.length + 2 : blankRows)
  // summary blocks under the table: title, headings, days, then the figures
  const head  = total + 2, days = total + 5, sums = total + 6
  const KMBLOCK = 2 * n + 2 * n + 5                     // VIAGENS 2n cols, HORAS 2n + 4
  const dayCell = (i: number) => `$${col(KMBLOCK + 2 + 2 * i)}$${days}`

  for (let r = first; r < total; r++) {
    const line = lines[r - first]
    const fill = line && Object.values(line.cells).some(c => c?.direct) ? SALMON : undefined
    put(ws, `A${r}`, line?.code ?? null, { fill })
    groups.forEach((g, i) => {
      const c = line?.cells[g.key]
      const ext = { fmt: FMT2, color: KM_FONT, fill }
      put(ws, at(FLEET + i, r), c ? c.fleet || (c.direct ? 0 : null) : null, { fill })
      put(ws, at(TRIPS + i, r), c?.trips || null, { fill })
      put(ws, at(HOUR + i, r), c?.minutes ? c.minutes / 1440 : null, { fmt: HOURS, fill })
      put(ws, at(EXT + 2 * i, r), c?.extProdutiva ?? null, ext)
      put(ws, at(EXT + 2 * i + 1, r), c?.extOciosa ?? null, ext)
      put(ws, at(KM + 2 * i, r), c?.direct?.kmProdutiva ?? f(`${at(TRIPS + i, r)}*${at(EXT + 2 * i, r)}`), { fmt: FMT1, fill })
      put(ws, at(KM + 2 * i + 1, r), c?.direct?.kmOciosa ?? f(`${at(FLEET + i, r)}*${at(EXT + 2 * i + 1, r)}`), { fmt: FMT1, fill })
    })
    const month = (offset: number) => f(sumOf(groups.map((_, i) => `(${at(KM + 2 * i + offset, r)}*${dayCell(i)})`)))
    put(ws, at(SUM, r), month(0), { fmt: '#,##0', fill })
    put(ws, at(SUM + 1, r), month(1), { fmt: '#,##0', fill })
    put(ws, at(GENERAL, r), f(`${at(SUM, r)}+${at(SUM + 1, r)}`), { fmt: '#,##0', fill })
    put(ws, at(PMM, r), f(`IFERROR(${at(GENERAL, r)}/${at(FLEET + main, r)},"")`), { fmt: '#,##0', fill })
  }
  // empty cells read grey, as on the original
  const topLeft = at(FLEET, first)
  ws.addConditionalFormatting({
    ref:   `${topLeft}:${at(KM - 1, total - 1)}`,
    rules: [{ type: 'expression', priority: 1, formulae: [`LEN(TRIM(${topLeft}))=0`], style: { fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: GREY } } } }],
  })

  // ── totals ──
  put(ws, `A${total}`, 'TT', { bold: true })
  for (let c = FLEET; c < PMM; c++) {
    const fmt = c < TRIPS ? '#,##0' : c < HOUR ? FMT2 : c < EXT ? HOURS : '#,##0'
    put(ws, at(c, total), f(`SUM(${at(c, first)}:${at(c, total - 1)})`), { bold: c < SUM, size: c >= HOUR && c < EXT ? 8 : 9, fmt })
  }
  put(ws, at(PMM, total), f(`IFERROR(${at(GENERAL, total)}/${at(FLEET + main, total)},"")`), { size: 9, fmt: '#,##0' })
  groups.forEach((_, i) =>
    put(ws, at(KM + 2 * i, total + 1), f(`${at(KM + 2 * i, total)}+${at(KM + 2 * i + 1, total)}`), { size: 9, fmt: '#,##0', box: false }))

  // ── VIAGENS / HORAS TRABALHADAS / KM PROGRAMADO over the month ──
  const HBLOCK = 2 * n + 1
  const strong = { bold: true, size: 11 }
  put(ws, at(1, head), 'VIAGENS', strong, at(2 * n, head))
  put(ws, at(HBLOCK, head), 'HORAS TRABALHADAS', strong, at(KMBLOCK - 1, head))
  put(ws, at(KMBLOCK, head), 'KM PROGRAMADO', strong, at(KMBLOCK + 2 * n + 3, head))
  const lastRow = sums + 2
  put(ws, at(HBLOCK, days - 1), 'Dias', { bold: true }, at(HBLOCK + 1, days))
  put(ws, at(HBLOCK, sums), 'Horas', { bold: true }, at(HBLOCK + 1, lastRow))
  put(ws, at(KMBLOCK, days - 1), 'Dias', { bold: true }, at(KMBLOCK + 1, days))
  ;['Útil', 'Ociosa', 'Totais'].forEach((label, i) => put(ws, at(KMBLOCK, sums + i), label, { bold: true }, at(KMBLOCK + 1, sums + i)))
  groups.forEach((g, i) => {
    const v = 1 + 2 * i, h = HBLOCK + 2 + 2 * i, k = KMBLOCK + 2 + 2 * i
    const day = dayCell(i)
    put(ws, at(v, days - 1), g.label, { bold: true }, at(v + 1, days))
    put(ws, at(v, sums), f(`${at(TRIPS + i, total)}*${day}`), { bold: true, fmt: '#,##0.0' }, at(v + 1, sums))
    put(ws, at(h, days - 1), g.label, {}, at(h + 1, days - 1))
    put(ws, at(h, days), f(day), { bold: true }, at(h + 1, days))
    put(ws, at(h, sums), f(`${at(HOUR + i, total)}*${day}*24`), { fmt: FMT2 }, at(h + 1, lastRow))
    put(ws, at(k, days - 1), g.label, {}, at(k + 1, days - 1))
    put(ws, at(k, days), sourceDays ? f(sourceDays.get(g.key)!) : g.days, { bold: true }, at(k + 1, days))
    put(ws, at(k, sums), f(`${at(KM + 2 * i, total)}*${day}`), { fmt: FMT2 }, at(k + 1, sums))
    put(ws, at(k, sums + 1), f(`${at(KM + 2 * i + 1, total)}*${day}`), { fmt: FMT2 }, at(k + 1, sums + 1))
    put(ws, at(k, sums + 2), f(`SUM(${at(k, sums)}:${at(k, sums + 1)})`), { bold: true, fmt: FMT2 }, at(k + 1, sums + 2))
  })
  put(ws, at(1, sums + 1), 'T. Geral', { bold: true }, at(2, sums + 2))
  put(ws, at(3, sums + 1), f(`SUM(${at(1, sums)}:${at(2 * n, sums)})`), { bold: true, fmt: '#,##0.0' }, at(2 * n, sums + 2))
  const ht = KMBLOCK - 2, kt = KMBLOCK + 2 + 2 * n
  const acrossH = (r: number) => `SUM(${at(HBLOCK + 2, r)}:${at(ht - 1, r)})`
  const acrossK = (r: number) => `SUM(${at(KMBLOCK + 2, r)}:${at(kt - 1, r)})`
  put(ws, at(ht, days - 1), 'Total Geral', { bold: true }, at(ht + 1, days - 1))
  put(ws, at(ht, days), f(acrossH(days)), { bold: true }, at(ht + 1, days))
  put(ws, at(ht, sums), f(acrossH(sums)), { bold: true, fmt: FMT2 }, at(ht + 1, lastRow))
  put(ws, at(kt, days - 1), 'Total Geral', { bold: true }, at(kt + 1, days - 1))
  put(ws, at(kt, days), f(acrossK(days)), { bold: true }, at(kt + 1, days))
  for (let i = 0; i < 3; i++) put(ws, at(kt, sums + i), f(acrossK(sums + i)), { bold: true, fmt: FMT2 }, at(kt + 1, sums + i))

  Object.assign(ws.pageSetup, { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 1, printArea: printArea(PMM, lastRow) })
  ws.pageSetup.margins = { left: 0.2, right: 0.25, top: 0.28, bottom: 0.17, header: 0.5, footer: 0.5 }

  return {
    groups, main, dayCells: new Map(groups.map((g, i) => [g.key, `${tab}!${dayCell(i)}`])), hours: `${tab}!${at(ht, sums)}`,
    fleet: g => `${tab}!${at(FLEET + g, total)}`,
    trips: g => `${tab}!${at(TRIPS + g, total)}`,
    km:    g => `${tab}!${at(KM + 2 * g, total)}+${tab}!${at(KM + 2 * g + 1, total)}`,
  }
}

// ── DIA A DIA ───────────────────────────────────────────────────────────────

const DAILY_ORDER: KmSheetTab[] = ['CB', 'RC', 'VPAR', 'IT']

function renderDaily(wb: ExcelJS.Workbook, data: KmSheetData, refs: Map<KmSheetTab, TabRefs>): { km: (tab: KmSheetTab) => string } {
  const ws = wb.addWorksheet('DIA A DIA', { views: [{ state: 'frozen', ySplit: 4, showGridLines: false }] })
  const [year, month] = data.month.split('-').map(Number)
  ;[15, 8, 10, 13, 8, 10, 13, 8, 10, 13, 8, 10, 13, 8, 10, 15].forEach((w, i) => { ws.getColumn(i + 1).width = w })
  ;[35.25, 3, 27.75, 29.25].forEach((h, i) => { ws.getRow(i + 1).height = h })

  put(ws, 'A1', null)
  addLogo(wb, ws, 40, 29, 3)
  put(ws, 'B1', `Km Frota e Viagens Planejadas – ${MONTHS[month - 1]} - ${year}`, { size: 20 }, 'P1')
  const startOf = (tab: KmSheetTab) => 2 + 3 * DAILY_ORDER.indexOf(tab)
  const SYSTEM  = 2 + 3 * DAILY_ORDER.length
  const title   = { size: 14, bold: true }
  put(ws, 'A3', titleOf('CB').title, title, 'D3')
  for (const tab of DAILY_ORDER.slice(1)) put(ws, `${col(startOf(tab))}3`, titleOf(tab).title, title, `${col(startOf(tab) + 2)}3`)
  put(ws, `${col(SYSTEM)}3`, 'SISTEMA', title, `${col(SYSTEM + 2)}3`)
  const heading = { size: 12, bold: true, fill: BLUE }
  put(ws, 'A4', 'Data', heading)
  for (let c = 2; c <= SYSTEM; c += 3) ['Frota', 'Viagens', 'KM'].forEach((h, i) => put(ws, `${col(c + i)}4`, h, heading))

  const first = 5, total = first + data.days.length
  const fmts  = ['#,##0', '#,##0.0', '#,##0.00']
  // a company still to be typed in shows blank, not zeros
  const fmtOf = (fmt: string, isBlank: boolean) => isBlank ? `${fmt};-${fmt};` : fmt
  data.days.forEach((day, d) => {
    const r    = first + d
    const base = { size: 12, fill: day.base === 'DU' ? undefined : BLUE }
    ws.getRow(r).height = 15
    put(ws, `A${r}`, d === 0 ? new Date(Date.UTC(year, month - 1, 1)) : f(`A${r - 1}+1`), { ...base, fmt: 'dd/mmm-ddd' })
    for (const tab of DAILY_ORDER) {
      const c     = startOf(tab)
      const typed = data.companies[tab]?.days[d]
      const ref   = refs.get(tab)!
      const own   = ref.groups.findIndex(x => x.key === day.key)
      const g     = own >= 0 ? own : ref.groups.findIndex(x => x.key === day.base)
      const values = typed ? [typed.fleet, typed.trips, typed.km] : [f(ref.fleet(g)), f(ref.trips(g)), f(ref.km(g))]
      values.forEach((v, i) => put(ws, `${col(c + i)}${r}`, v, { ...base, fmt: fmtOf(fmts[i], !typed) }))
    }
    for (let i = 0; i < 3; i++) put(ws, `${col(SYSTEM + i)}${r}`, f(sumOf(DAILY_ORDER.map(t => `${col(startOf(t) + i)}${r}`))), { ...base, fmt: fmts[i] })
  })

  // the fleet's share is a working day's: the month's last one
  const lastDu = first + Math.max(0, data.days.map(d => d.base).lastIndexOf('DU'))
  put(ws, `A${total}`, 'TOTAL', heading)
  put(ws, `A${total + 1}`, '%', { size: 12 })
  for (let c = 2; c <= SYSTEM; c += 3) for (let i = 0; i < 3; i++) {
    const tab     = DAILY_ORDER[(c - 2) / 3]
    const isBlank = !!tab && !data.companies[tab]
    const x = col(c + i), s = col(SYSTEM + i), r = i === 0 ? lastDu : total
    put(ws, `${x}${total}`, i === 0 ? null : f(`SUM(${x}${first}:${x}${total - 1})`), { ...heading, fmt: fmtOf(fmts[i], isBlank) })
    put(ws, `${x}${total + 1}`, f(`IFERROR(${x}${r}/$${s}$${r}*100,0)`), { size: 12, fmt: fmtOf('#,##0.00', isBlank) })
  }

  // outside the print area: the filled companies against DOP
  const check = total + 3
  put(ws, `A${check}`, 'DOP', { size: 12, box: false })
  put(ws, `A${check + 1}`, 'Diferença', { size: 12, box: false })
  for (const tab of DAILY_ORDER) {
    const company = data.companies[tab]
    if (!company) continue
    const x = col(startOf(tab) + 2)
    put(ws, `${x}${check}`, company.dopKm, { size: 12, fmt: '#,##0.00', box: false })
    put(ws, `${x}${check + 1}`, f(`ROUND(${x}${total}-${x}${check},2)`), { size: 12, fmt: '#,##0.00', box: false })
  }

  Object.assign(ws.pageSetup, { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 1, printArea: printArea(16, total + 1) })
  return { km: tab => `'DIA A DIA'!${col(startOf(tab) + 2)}${total}` }
}

// ── SISTEMA KM ──────────────────────────────────────────────────────────────

// The contract's fixed figures, as on the consortium's workbook: índice (share of the contract),
// frota total (the contract's), frota before the pandemic and edital. `color`: the company's on the tab
const SYSTEM_ORDER: { tab: KmSheetTab; code: string; color: string; index: number; fleet: number; fleetBefore: number; edital: number }[] = [
  { tab: 'RC',   code: 'RC', color: 'FFB8CCE4', index: 0.245,  fleet: 91,  fleetBefore: 93,  edital: 86 },
  { tab: 'VPAR', code: 'VP', color: 'FFD8E4BC', index: 0.295,  fleet: 107, fleetBefore: 112, edital: 103 },
  { tab: 'CB',   code: 'CB', color: 'FFFCD5B4', index: 0.2422, fleet: 92,  fleetBefore: 92,  edital: 87 },
  { tab: 'IT',   code: 'IT', color: 'FFE4DFEC', index: 0.2178, fleet: 82,  fleetBefore: 81,  edital: 76 },
]

function renderSystem(wb: ExcelJS.Workbook, data: KmSheetData, refs: Map<KmSheetTab, TabRefs>, dailyKm: (tab: KmSheetTab) => string) {
  const ws = wb.addWorksheet('SISTEMA KM', { views: [{ state: 'frozen', ySplit: 4, showGridLines: false }] })
  const [year, month] = data.month.split('-').map(Number)
  ;[20.6, 0.5, 11.4, 10.1, 0.6, 11.4, 10.1, 0.6, 11.4, 10.1, 0.6, 11.4, 10.1, 0.6, 16, 8].forEach((w, i) => { ws.getColumn(i + 1).width = w })
  Object.entries({
    1: 54, 2: 4.5, 3: 15.75, 4: 37.5, 5: 62.25, 6: 2.25, 7: 63, 8: 2.25, 9: 61.5, 10: 3, 11: 63, 12: 3, 13: 60.75, 14: 3,
    15: 45.75, 16: 3.75, 17: 45.75, 18: 5.25, 19: 45.75, 20: 15, 21: 45.75, 22: 5.25, 23: 22.5,
  }).forEach(([r, h]) => { ws.getRow(Number(r)).height = h })

  const strong = { size: 12, bold: true }
  put(ws, 'A1', null, {}, 'B1')
  addLogo(wb, ws, 62, 35, 5)
  put(ws, 'C1', 'KM OPERACIONAL E FROTA (PROGRAMADA)', { size: 16, bold: true }, 'M1')
  put(ws, 'O1', `${MONTHS[month - 1]} - ${year}`, { size: 14, bold: true }, 'P1')
  put(ws, 'A3', 'DADOS', strong, 'A4')
  put(ws, 'O3', 'SISTEMA', strong, 'P4')
  const cols = SYSTEM_ORDER.map((c, i) => ({ ...c, x: col(3 + 3 * i), pct: col(4 + 3 * i) }))
  for (const { tab, code, x, pct } of cols) {
    put(ws, `${x}3`, null, { box: false })
    ws.getCell(`${x}3`).border = { top: THIN, left: THIN }
    put(ws, `${pct}3`, code, { size: 9, bold: true, align: 'right', box: false })
    ws.getCell(`${pct}3`).border = { top: THIN, right: THIN }
    put(ws, `${x}4`, titleOf(tab).abbr, strong, `${pct}4`)
  }

  const all = (r: number) => `SUM(${cols.map(c => `${c.x}${r}`).join(',')})`
  type Column = typeof cols[number]
  // value: a formula, or a fixed figure. share: the company's % beside it
  const row = (r: number, label: string, value: (c: Column) => string | number, o: { total?: string; share?: boolean; colored?: boolean } = {}) => {
    const { total = all(r), share = true, colored = false } = o
    put(ws, `A${r}`, label, strong)
    for (const c of cols) {
      const v = value(c)
      put(ws, `${c.x}${r}`, typeof v === 'number' ? v : f(v), { ...strong, fmt: '#,##0' })
      if (share) put(ws, `${c.pct}${r}`, f(`IFERROR(${c.x}${r}/$O${r},"")`), { size: 12, align: 'right', fmt: '0.00%', fill: colored ? c.color : undefined })
    }
    put(ws, `O${r}`, f(total), { ...strong, fmt: '#,##0' })
    if (share) put(ws, `P${r}`, f(`IFERROR(O${r}/$O${r},"")`), { size: 12, align: 'right', fmt: '0%' })
  }
  put(ws, 'A5', 'ÍNDICE', strong)
  for (const c of cols) put(ws, `${c.x}5`, c.index, { size: 14, bold: true, fill: c.color, fmt: '0.00%' }, `${c.pct}5`)
  put(ws, 'O5', f(all(5)), { size: 14, bold: true, fmt: '0.00%' }, 'P5')

  // against the operational fleet, once the company has one
  const left = (r: number) => (c: Column) => `IF(${c.x}9=0,"",${c.x}${r}-${c.x}9)`
  row(7, 'KM', c => dailyKm(c.tab), { colored: true })
  row(9, 'FROTA OPERACIONAL', c => refs.get(c.tab)!.fleet(refs.get(c.tab)!.main))
  row(11, 'HORAS TRABALHADAS', c => refs.get(c.tab)!.hours)
  row(13, 'PMM', c => `IFERROR(${c.x}7/${c.x}9,0)`, { total: 'IFERROR(O7/O9,0)' })
  row(15, 'FROTA TOTAL', c => c.fleet)
  row(17, 'RESERVA TÉCNICA', left(15))
  // below the printed sheet, as on the original
  row(19, 'FROTA TOTAL', c => c.fleetBefore)
  row(21, 'EDITAL (Ajustes)', c => c.edital, { share: false })
  row(23, 'Diferenças', left(21), { share: false })
  for (const c of cols) {
    put(ws, `${c.x}25`, f(`${c.x}9/${c.x}21`), { size: 12, fmt: '0%', box: false })
    put(ws, `${c.x}27`, f(`${c.x}21*70%`), { size: 12, fmt: '0', box: false })
  }
  Object.assign(ws.pageSetup, {
    paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 1, printArea: printArea(16, 17),
    horizontalCentered: true, verticalCentered: true,
  })
}

// px, from the sheet's corner. Absolute offsets: ExcelJS misplaces a fraction of a wide column
function addLogo(wb: ExcelJS.Workbook, ws: ExcelJS.Worksheet, height: number, left: number, top: number) {
  const EMU = 9525
  ws.addImage(wb.addImage({ base64: LOGO_BASE64, extension: 'png' }), {
    tl:  { nativeCol: 0, nativeColOff: left * EMU, nativeRow: 0, nativeRowOff: top * EMU } as any,
    ext: { width: height * LOGO_SIZE.width / LOGO_SIZE.height, height },
  })
}

export function renderKmSheet(data: KmSheetData): ExcelJS.Workbook {
  const wb   = new ExcelJS.Workbook()
  // the formulas carry no value: whoever opens it calculates them
  wb.calcProperties.fullCalcOnLoad = true
  const base = BASE_GROUPS.map(b => ({ ...b, base: b.key, days: 0 }))

  // RC comes first and holds the month's days, the other tabs read them from it
  const refs = new Map<KmSheetTab, TabRefs>()
  for (const { tab } of TABS) {
    const company = data.companies[tab]
    const source  = refs.get('RC')?.dayCells
    const groups  = company || !source ? data.groups : base
    const days    = source && new Map(groups.map(g => [g.key, company ? source.get(g.key)!
      : sumOf(data.groups.filter(x => x.base === g.key).map(x => source.get(x.key)!))]))
    refs.set(tab, renderCompany(wb, tab, company, groups, days ?? null))
  }
  const daily = renderDaily(wb, data, refs)
  renderSystem(wb, data, refs, daily.km)
  return wb
}
