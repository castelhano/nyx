import ExcelJS from 'exceljs'
import { addDays, type Day } from '../../timetabling/plan-validity'
import { DAY_CODES, daysOf, pendingOf, type DayCode, type PlanPerson } from './day-off-plan.calc'
import type { Adjustment, Suggestions } from './day-off-plan.suggest'

// The weekly day-off workbook: Resumo, Planejamento (where the user gives the
// days), Atestado na folga (only when there is one), Ajustes and Sobra (the days suggested and who was left over), Mapa (a letter
// per driver and day, and the counting) and Parâmetros. Everything after the Globus data is a
// formula, no macros. Layout and rules: docs/architecture/transit/day-off-plan.md
//
// Planejamento and Mapa find each other's rows by matrícula, so either can be sorted.

export interface DayOffWorkbookData {
  branches:  { short: string; name: string; attendanceUntil: Day | null }[]
  people:    PlanPerson[]
  suggestions: Suggestions
  period:    { from: Day; to: Day }
  weekStart: Day
  // of the days on the Mapa; branch: null = every branch
  holidays:  { day: Day; name: string; branch: string | null }[]
  generatedAt: string
}

const NAVY = 'FF1F3A5F', BLUE = 'FF2F6DA8', PALE = 'FFEAF1F8', LINE = 'FFD5DCE4', GREY = 'FF6B7785', INPUT = 'FFFFF6D6', WHITE = 'FFFFFFFF', INK = 'FF1D2733'
const TONE = {
  green: { fill: 'FFDDF1E3', ink: 'FF1E6B3A' }, amber: { fill: 'FFFDECC8', ink: 'FF8A5A00' }, red: { fill: 'FFF9D9D6', ink: 'FFA3261B' },
  blue:  { fill: 'FFD9E8F6', ink: 'FF1F4E79' }, grey: { fill: 'FFECEFF2', ink: 'FF6B7785' }, violet: { fill: 'FFE8E0F5', ink: 'FF553C8B' },
  // days out of the period
  outside: { fill: 'FFC9D0D8', ink: 'FF4A5561' },
}
type Tone = keyof typeof TONE
const CODE_TONE: Record<DayCode, Tone> = { E: 'blue', F: 'green', H: 'amber', T: 'red', X: 'red', D: 'violet', V: 'grey', A: 'grey', N: 'grey' }
const WEEKDAY = ['DOM', 'SEG', 'TER', 'QUA', 'QUI', 'SEX', 'SÁB']
const FONT = 'Arial'

const weekday = (d: Day) => WEEKDAY[new Date(`${d}T00:00:00Z`).getUTCDay()]
const ddmm    = (d: Day) => `${d.slice(8, 10)}/${d.slice(5, 7)}`
const full    = (d: Day) => `${ddmm(d)}/${d.slice(0, 4)}`
const date    = (d: Day) => new Date(`${d}T00:00:00Z`)
const f = (formula: string): ExcelJS.CellFormulaValue => ({ formula })
function col(n: number): string {
  let s = ''
  for (; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + (n - 1) % 26) + s
  return s
}

interface Style { size?: number; bold?: boolean; italic?: boolean; color?: string; fill?: string; align?: 'left' | 'center' | 'right'; fmt?: string; wrap?: boolean; line?: boolean; indent?: number }
function put(ws: ExcelJS.Worksheet, range: string, value: ExcelJS.CellValue, s: Style = {}) {
  const [from] = range.split(':')
  if (range.includes(':')) ws.mergeCells(range)
  const cell = ws.getCell(from)
  cell.value     = value
  cell.font      = { name: FONT, size: s.size ?? 10, bold: s.bold ?? false, italic: s.italic ?? false, color: { argb: s.color ?? INK } }
  cell.alignment = { horizontal: s.align ?? 'left', vertical: 'middle', wrapText: s.wrap ?? false, indent: s.indent ?? 0 }
  if (s.fmt)  cell.numFmt = s.fmt
  if (s.fill) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: s.fill } }
  if (s.line !== false) cell.border = { bottom: { style: 'thin', color: { argb: LINE } } }
}
const HEAD: Style = { bold: true, color: WHITE, fill: NAVY, align: 'center', wrap: true, size: 9 }

function banner(ws: ExcelJS.Worksheet, lastCol: number, title: string, subtitle: ExcelJS.CellValue) {
  for (const r of [1, 2]) for (let c = 1; c <= lastCol; c++) ws.getRow(r).getCell(c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY } }
  put(ws, 'A1', title, { size: 16, bold: true, color: WHITE, fill: NAVY, line: false, indent: 1 })
  put(ws, 'A2', subtitle, { size: 10, color: 'FFC9D8E8', fill: NAVY, line: false, indent: 1 })
  ws.getRow(1).height = 30
  ws.getRow(2).height = 20
}

const toneStyle = (t: Tone): Partial<ExcelJS.Style> => ({
  fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: TONE[t].fill } }, font: { color: { argb: TONE[t].ink } },
})
function rules(ws: ExcelJS.Worksheet, ref: string, list: [string, Tone][]) {
  ws.addConditionalFormatting({ ref, rules: list.map(([formula, tone], i) => ({ type: 'expression', priority: i + 1, formulae: [formula], style: toneStyle(tone) })) })
}

// Parâmetros' cells, read by every other tab
const P = Object.fromEntries(Object.entries({
  from: 5, to: 6, days: 7, weekStart: 8, weekEnd: 9,
  perWeek: 12, weekDays: 13, computed: 14, adjusted: 15, quota: 16,
  minDays: 19, maxRun: 20, slack: 21, attendance: 24, holidayOff: 25,
}).map(([k, row]) => [k, `'Parâmetros'!$C$${row}`])) as Record<'from' | 'to' | 'days' | 'weekStart' | 'weekEnd' | 'perWeek' | 'weekDays' | 'computed' | 'adjusted' | 'quota' | 'minDays' | 'maxRun' | 'slack' | 'attendance' | 'holidayOff', string>
const HOLIDAYS = { first: 5, last: 16 }
const holidayRange = (c: string) => `'Parâmetros'!$${c}$${HOLIDAYS.first}:$${c}$${HOLIDAYS.last}`
const ON = `(${P.attendance}="SIM")`
// a day off on a holiday counts as any other
const HOL = `(${P.holidayOff}="SIM")`

const CERTS = 'Atestado na folga'
const FIRST = 9   // first driver row, on Mapa and Planejamento
const HDR   = 8

export function renderDayOffPlan(data: DayOffWorkbookData): ExcelJS.Workbook {
  const wb = new ExcelJS.Workbook()
  const landscape = { orientation: 'landscape' as const, paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0, margins: { left: 0.4, right: 0.4, top: 0.4, bottom: 0.5, header: 0.2, footer: 0.2 } }
  const sheet = (name: string, color: string, xSplit = 0, ySplit = 0) => {
    const ws = wb.addWorksheet(name, {
      views: [xSplit || ySplit ? { state: 'frozen', xSplit, ySplit, showGridLines: false } : { showGridLines: false }],
      properties: { tabColor: { argb: color } }, pageSetup: { ...landscape },
    })
    ws.headerFooter.oddFooter = '&L&8Planejamento de folgas&R&8Página &P de &N'
    return ws
  }
  const resumo = sheet('Resumo', NAVY)
  const plan   = sheet('Planejamento', 'FF2E8B57', 3, HDR)
  const certified = data.people.flatMap(p => p.certificates.map(day => ({ p, day })))
  const certs  = certified.length ? sheet(CERTS, 'FFC0392B', 0, 4) : null
  const swaps  = sheet('Ajustes', 'FF553C8B', 0, 4)
  const spare  = sheet('Sobra', 'FF553C8B', 0, 0)
  const mapa   = sheet('Mapa', BLUE, 3, HDR)
  const param  = sheet('Parâmetros', 'FFE0A800')

  const { period, weekStart, branches, people, suggestions } = data
  const weekEnd = addDays(weekStart, 6)
  const last = FIRST + Math.max(people.length, 1) - 1
  const shortOf = new Map(branches.map(b => [b.name, b.short]))
  const shorts = branches.map(b => b.short)

  // ── Mapa: columns ──
  const first = addDays(weekStart, -7) < period.from ? addDays(weekStart, -7) : period.from
  const end   = weekEnd > period.to ? weekEnd : period.to
  const days  = daysOf(first, end)
  const DAY0 = 4
  const dayCol = (d: Day) => col(DAY0 + days.indexOf(d))
  const A = col(DAY0), Z = col(DAY0 + days.length - 1)
  const calc0 = DAY0 + days.length
  const CALC = ['avail', 'quota', 'roster', 'worked', 'given', 'total', 'availUntil', 'until', 'run'] as const
  const M = Object.fromEntries(CALC.map((k, i) => [k, col(calc0 + i)])) as Record<typeof CALC[number], string>
  const RUN0 = calc0 + CALC.length
  const runDays = daysOf(addDays(weekStart, -7), weekEnd)
  // hidden header rows: 4 = in the period up to the planned week's end, 5 = in the period, 6-7 = holiday that doesn't count, per branch
  const R = { until: 4, inPeriod: 5 }
  const holidayRow = (i: number) => 6 + i

  // ── Planejamento: columns ──
  const week = daysOf(weekStart, weekEnd)
  const sunday = addDays(weekStart, -1), saturday = addDays(weekStart, 5)
  const W0 = 8                           // H..N: the days typed
  const ORIG0 = 25                       // Y..AE hidden: what Globus had on them
  const wA = col(W0), wZ = col(W0 + 6), oA = col(ORIG0), oZ = col(ORIG0 + 6)

  renderParameters()
  renderMap()
  renderPlan()
  if (certs) renderCertificates(certs)
  renderSwaps()
  renderSpare()
  renderSummary()
  return wb

  function renderParameters() {
    const ws = param
    ;[2, 38, 16, 58, 3, 14, 10, 36, 14].forEach((w, i) => { ws.getColumn(i + 1).width = w })
    banner(ws, 9, 'Parâmetros', 'Células em amarelo podem ser alteradas: a planilha recalcula. As alterações não passam para a próxima geração.')
    const section = (row: number, text: string) => put(ws, `B${row}:D${row}`, text, { bold: true, color: WHITE, fill: BLUE, indent: 1 })
    const line = (row: number, label: string, value: ExcelJS.CellValue, note = '', s: Style = {}) => {
      put(ws, `B${row}`, label, { indent: 1 })
      put(ws, `C${row}`, value, { align: 'center', bold: true, ...s })
      put(ws, `D${row}`, note, { size: 9, color: GREY, indent: 1, wrap: true })
      ws.getRow(row).height = 19
    }
    const input = { fill: INPUT }
    section(4, 'Período')
    line(5, 'Início', date(period.from), 'Definido ao gerar o arquivo', { fmt: 'dd/mm/yyyy' })
    line(6, 'Fim', date(period.to), 'Definido ao gerar o arquivo', { fmt: 'dd/mm/yyyy' })
    line(7, 'Dias no período', f('C6-C5+1'), '', { fmt: '0' })
    line(8, 'Semana planejada: início', date(weekStart), 'Segunda-feira', { fmt: 'dd/mm/yyyy' })
    line(9, 'Semana planejada: fim', date(weekEnd), 'Domingo', { fmt: 'dd/mm/yyyy' })
    section(11, 'Cota de folgas')
    line(12, 'Folgas por semana', 2, '', { ...input, fmt: '0' })
    line(13, 'Dias da semana', 7, '', { fmt: '0' })
    line(14, 'Cota calculada', f('ROUNDUP(ROUND(C7*C12/C13,6),0)'), 'Dias × folgas ÷ 7, arredondado para cima', { fmt: '0' })
    line(15, 'Cota ajustada (opcional)', null, 'Preencha só para substituir a calculada', { ...input, fmt: '0' })
    line(16, 'Cota aplicada', f('IF(C15="",C14,C15)'), 'Período cheio. Com férias ou afastamento, proporcional aos dias efetivos', { fmt: '0', fill: PALE })
    section(18, 'Alertas')
    line(19, 'Mínimo de dias efetivos', 7, 'Abaixo disso o condutor recebe a marca ⚑', { ...input, fmt: '0' })
    line(20, 'Máximo de dias seguidos de trabalho', 6, 'Acima disso aparece em Alertas', { ...input, fmt: '0' })
    line(21, 'Tolerância do ritmo (folgas)', 1, 'Quanto pode faltar em relação ao esperado até o fim da semana', { ...input, fmt: '0' })
    section(23, 'Cenário')
    line(24, 'Considerar a frequência?', 'NÃO', 'NÃO: só a escala. SIM: desconta a folga trabalhada e soma a folga dada na frequência', input)
    line(25, 'Folga em feriado conta?', 'SIM', 'SIM: conta como folga normal. NÃO: só conta a folga de escala que cai no feriado', input)
    for (const c of ['C24', 'C25']) ws.getCell(c).dataValidation = { type: 'list', allowBlank: false, formulae: ['"SIM,NÃO"'], showErrorMessage: true, errorTitle: 'Cenário', error: 'Escolha SIM ou NÃO' }
    branches.forEach((b, i) => line(26 + i, `Frequência lançada até: ${b.short}`, b.attendanceUntil ? date(b.attendanceUntil) : '—',
      'Depois desse dia, folga trabalhada ainda pode aparecer', { fmt: 'dd/mm/yyyy' }))

    put(ws, 'F4', 'Feriado', HEAD); put(ws, 'G4', 'Dia', HEAD); put(ws, 'H4', 'Nome', HEAD); put(ws, 'I4', 'Empresa', HEAD)
    for (let r = HOLIDAYS.first; r <= HOLIDAYS.last; r++) {
      const h = data.holidays[r - HOLIDAYS.first]
      put(ws, `F${r}`, h ? date(h.day) : null, { ...input, fmt: 'dd/mm/yyyy', align: 'center' })
      put(ws, `G${r}`, f(`IF(F${r}="","",CHOOSE(WEEKDAY(F${r}),${WEEKDAY.map(w => `"${w}"`).join(',')}))`), { align: 'center', color: GREY })
      put(ws, `H${r}`, h?.name ?? null, input)
      put(ws, `I${r}`, h ? (h.branch ?? 'TODAS') : null, { ...input, align: 'center' })
      ws.getCell(`I${r}`).dataValidation = { type: 'list', allowBlank: true, formulae: [`"TODAS,${shorts.join(',')}"`] }
    }
    put(ws, 'F17:I17', 'Só muda a contagem com "Folga em feriado conta?" em NÃO.', { size: 9, italic: true, color: GREY, line: false })

    put(ws, 'F19:I19', 'Legenda do Mapa', { bold: true, color: WHITE, fill: BLUE, indent: 1 })
    Object.entries(DAY_CODES).forEach(([code, text], i) => {
      const t = TONE[CODE_TONE[code as DayCode]]
      put(ws, `F${20 + i}`, code, { align: 'center', bold: true, fill: t.fill, color: t.ink })
      put(ws, `G${20 + i}:I${20 + i}`, text, { indent: 1 })
    })
    for (let r = 4; r <= 28; r++) ws.getRow(r).height = r === 24 || r === 25 ? 28 : 19
  }

  function renderMap() {
    const ws = mapa
    const lastCol = calc0 + CALC.length - 1
    banner(ws, lastCol, 'Mapa de folgas', `${full(first)} a ${full(end)} · os dias da semana planejada vêm da aba Planejamento · legenda em Parâmetros`)
    put(ws, 'A3', null, { line: false })
    ws.getColumn(1).width = 9; ws.getColumn(2).width = 11; ws.getColumn(3).width = 38
    for (const [c, t] of [['A', 'Empresa'], ['B', 'Matrícula'], ['C', 'Nome']]) put(ws, `${c}${HDR}`, t, HEAD)
    days.forEach((d, i) => {
      const c = col(DAY0 + i)
      ws.getColumn(DAY0 + i).width = 5.2
      const inWeek = d >= weekStart && d <= weekEnd, outside = d < period.from || d > period.to
      put(ws, `${c}${HDR}`, `${weekday(d)}\n${ddmm(d)}`, { ...HEAD, size: 7, fill: outside ? GREY : inWeek ? 'FF2E8B57' : NAVY })
      put(ws, `${c}3`, date(d), { fmt: 'dd/mm', size: 7 })
      put(ws, `${c}${R.inPeriod}`, f(`IF(AND(${c}$3>=${P.from},${c}$3<=${P.to}),1,0)`))
      put(ws, `${c}${R.until}`, f(`IF(${c}$3<=${P.weekEnd},${c}$${R.inPeriod},0)`))
      shorts.forEach((s, b) => put(ws, `${c}${holidayRow(b)}`,
        f(`IF(${HOL},0,IF(COUNTIFS(${holidayRange('F')},${c}$3,${holidayRange('I')},"TODAS")+COUNTIFS(${holidayRange('F')},${c}$3,${holidayRange('I')},"${s}")>0,1,0))`)))
    })
    for (const r of [3, 4, 5, 6, 7]) ws.getRow(r).hidden = true
    ws.getRow(HDR).height = 30
    const labels: Record<typeof CALC[number], string> = {
      avail: 'Dias efetivos', quota: 'Cota', roster: 'Folgas pela escala', worked: 'Folgas trabalh.', given: 'Dadas na freq.', total: 'Folgas no cenário',
      availUntil: 'Dias até a semana', until: 'Folgas até a semana', run: 'Dias seguidos',
    }
    CALC.forEach((k, i) => { ws.getColumn(calc0 + i).width = 9.5; put(ws, `${M[k]}${HDR}`, labels[k], { ...HEAD, size: 8, fill: BLUE }) })

    people.forEach((p, i) => {
      const r = FIRST + i, short = shortOf.get(p.branchName)!, hol = holidayRow(shorts.indexOf(short))
      put(ws, `A${r}`, short, { align: 'center' })
      put(ws, `B${r}`, Number(p.code), { align: 'center', fmt: '0' })
      put(ws, `C${r}`, p.fullName, { size: 9 })
      days.forEach((d, j) => {
        // an absence stays, whatever is typed over it on Planejamento, and so does the roster's own day off
        const w = week.indexOf(d), code = p.codes[d] ?? null
        const typed = `INDEX(Planejamento!$${col(W0 + w)}$${FIRST}:$${col(W0 + w)}$${last},MATCH($B${r},Planejamento!$B$${FIRST}:$B$${last},0))`
        put(ws, `${col(DAY0 + j)}${r}`, w < 0 || (code && 'VAN'.includes(code)) ? code
          : f(code && 'EHTX'.includes(code) ? `IF(${typed}="F","${code}",${typed}&"")` : `${typed}&""`), { align: 'center', size: 9 })
      })
      const x = `$${A}${r}:$${Z}${r}`, fl = (row: number) => `$${A}$${row}:$${Z}$${row}`
      const away  = `((${x}="V")+(${x}="A")+(${x}="N"))`
      const plain = `((${x}="E")+(${x}="T")+(${x}="F")*(1-${fl(hol)})+((${x}="H")+(${x}="X"))*${HOL})`
      const worked = `((${x}="T")+(${x}="X")*${HOL})`, given = `(${x}="D")*(1-${fl(hol)})`
      const n = (k: typeof CALC[number], formula: string, s: Style = {}) => put(ws, `${M[k]}${r}`, f(formula), { align: 'center', fmt: '0', fill: PALE, ...s })
      n('avail', `SUM(${fl(R.inPeriod)})-SUMPRODUCT(${away}*${fl(R.inPeriod)})`)
      n('quota', `IF(${M.avail}${r}=0,0,ROUNDUP(ROUND(${M.avail}${r}*IF(${P.adjusted}="",${P.perWeek}/${P.weekDays},${P.adjusted}/${P.days}),6),0))`, { bold: true })
      n('roster', `SUMPRODUCT(${plain}*${fl(R.inPeriod)})`)
      n('worked', `SUMPRODUCT(${worked}*${fl(R.inPeriod)})`)
      n('given', `SUMPRODUCT(${given}*${fl(R.inPeriod)})`)
      n('total', `${M.roster}${r}+IF(${ON},${M.given}${r}-${M.worked}${r},0)`, { bold: true })
      n('availUntil', `SUM(${fl(R.until)})-SUMPRODUCT(${away}*${fl(R.until)})`)
      n('until', `SUMPRODUCT(${plain}*${fl(R.until)})+IF(${ON},SUMPRODUCT((${given}-${worked})*${fl(R.until)}),0)`)
      // hidden: work days in a row up to each day, from the Monday before the planned week
      runDays.forEach((d, j) => {
        const cell = `${dayCol(d)}${r}`
        put(ws, `${col(RUN0 + j)}${r}`, f(`IF(OR(${['E', 'F', 'H', 'D', 'V', 'A', 'N'].map(k => `${cell}="${k}"`).join(',')}),0,${j ? `${col(RUN0 + j - 1)}${r}+` : ''}1)`))
      })
      n('run', `MAX(${col(RUN0 + 7)}${r}:${col(RUN0 + 13)}${r})`)
    })
    runDays.forEach((_, j) => { ws.getColumn(RUN0 + j).hidden = true })
    const grid = `${A}${FIRST}:${Z}${last}`
    rules(ws, grid, [[`${A}$${R.inPeriod}=0`, 'outside'], ...(Object.keys(DAY_CODES) as DayCode[]).map(k => [`${A}${FIRST}="${k}"`, CODE_TONE[k]] as [string, Tone])])
    ws.autoFilter = `A${HDR}:${col(lastCol)}${last}`
    ws.pageSetup.printArea = `A1:${col(lastCol)}${last}`
    ws.pageSetup.printTitlesRow = `${HDR}:${HDR}`
  }

  function renderPlan() {
    const ws = plan
    const LAST_COL = 23
    const outside = (d: Day) => d < period.from || d > period.to
    banner(ws, LAST_COL, `Planejamento de folgas · semana de ${full(weekStart)} a ${full(weekEnd)}`,
      f(`"Folgas em verde são sugestão ou digitadas; ajuste com F · cota do período cheio: "&${P.quota}&" folgas · cenário: "&IF(${ON},"considera a frequência","só a escala")${week.some(outside) ? '&" · dias em cinza: fora do período, não contam"' : ''}`))
    const widths = [9, 11, 38, 8, 7, 11, 11, 8, 8, 8, 8, 8, 8, 8, 8, 10, 8, 10, 13, 10, 34, 34, 9]
    widths.forEach((w, i) => { ws.getColumn(i + 1).width = w })

    // days given per branch, live
    shorts.forEach((s, i) => {
      put(ws, `D${3 + i}:G${3 + i}`, `Folgas no dia · ${s}`, { size: 9, bold: true, align: 'right', color: GREY })
      week.forEach((_, j) => {
        const c = col(W0 + j)
        put(ws, `${c}${3 + i}`, f(['E', 'F', 'H'].map(k => `COUNTIFS($A$${FIRST}:$A$${last},"${s}",${c}$${FIRST}:${c}$${last},"${k}")`).join('+')), { align: 'center', bold: true, fmt: '0' })
      })
    })
    // hidden row 6: the day is in the period
    week.forEach((d, j) => put(ws, `${col(W0 + j)}6`, f(`Mapa!${dayCol(d)}$${R.inPeriod}`)))
    ws.getRow(5).height = 6
    ws.getRow(6).hidden = true
    ws.getRow(7).hidden = true

    const heads: string[] = ['Empresa', 'Matrícula', 'Nome', 'Turno', 'Seq', `Folga DOM ${ddmm(sunday)}`, `Folga SÁB ${ddmm(saturday)}`,
      ...week.map(d => `${weekday(d)}\n${ddmm(d)}`), 'Cota', 'Lançadas', 'Novas', 'Pendentes', 'Situação', 'Dias seguidos', 'Alertas', 'Observação', 'Ajuste da cota']
    heads.forEach((h, i) => put(ws, `${col(i + 1)}${HDR}`, h, { ...HEAD, fill: i >= W0 - 1 && i < W0 + 6 ? (outside(week[i - W0 + 1]) ? GREY : 'FF2E8B57') : NAVY }))
    ws.getRow(HDR).height = 32

    const suggested = new Set(suggestions.adjustments.map(a => `${a.person.code} ${a.day}`))
    // by company, who is owed the most first (the suggestions counted), then by name as they come
    const periodDays = daysOf(period.from, period.to)
    const sorted = people.map(p => {
      const short = shortOf.get(p.branchName)!
      return { p, branch: shorts.indexOf(short), pending: pendingOf(p, periodDays) - suggestions.adjustments.filter(a => a.person === p).length }
    }).sort((x, y) => x.branch - y.branch || y.pending - x.pending)
    sorted.forEach(({ p }, i) => {
      const r = FIRST + i, short = shortOf.get(p.branchName)!, b = shorts.indexOf(short)
      const at = (k: string) => `INDEX(Mapa!$${k}$${FIRST}:$${k}$${last},$X${r})`
      const typed = `$${wA}${r}:$${wZ}${r}`, orig = `$${oA}${r}:$${oZ}${r}`
      const hol = `Mapa!$${dayCol(week[0])}$${holidayRow(b)}:$${dayCol(week[6])}$${holidayRow(b)}`
      const counts = `$${wA}$6:$${wZ}$6*(1-${hol})`
      const isOff = (c: string) => `IF(OR(${['E', 'F', 'H', 'T', 'X', 'D'].map(k => `${at(c)}="${k}"`).join(',')}),"Sim","—")`
      put(ws, `A${r}`, short, { align: 'center' })
      put(ws, `B${r}`, Number(p.code), { align: 'center', fmt: '0' })
      put(ws, `C${r}`, p.fullName, { size: 9 })
      put(ws, `D${r}`, p.shiftCode ?? '—', { align: 'center' })
      put(ws, `E${r}`, p.sequence ?? '—', { align: 'center', fmt: '0' })
      put(ws, `F${r}`, f(isOff(dayCol(sunday))), { align: 'center' })
      put(ws, `G${r}`, f(isOff(dayCol(saturday))), { align: 'center' })
      week.forEach((d, j) => {
        const c = `${col(W0 + j)}${r}`, code = p.codes[d] ?? null
        put(ws, c, suggested.has(`${p.code} ${d}`) ? 'F' : code, { align: 'center', bold: true, fill: INPUT })
        ws.getCell(c).border = { bottom: { style: 'thin', color: { argb: LINE } }, left: { style: 'hair', color: { argb: LINE } }, right: { style: 'hair', color: { argb: LINE } } }
        ws.getCell(c).dataValidation = { type: 'list', allowBlank: true, formulae: ['"F"'], showErrorMessage: true, errorTitle: 'Folga', error: 'Digite F para dar a folga, ou deixe em branco' }
        put(ws, `${col(ORIG0 + j)}${r}`, code)
      })
      put(ws, `X${r}`, f(`MATCH($B${r},Mapa!$B$${FIRST}:$B$${last},0)`))
      put(ws, `O${r}`, f(`IF(${at(M.avail)}=0,0,MAX(0,${at(M.quota)}+$W${r}))`), { align: 'center', fmt: '0', bold: true })
      put(ws, `P${r}`, f(`${at(M.total)}-Q${r}`), { align: 'center', fmt: '0' })
      put(ws, `Q${r}`, f(`SUMPRODUCT(((${typed}="F")-(${orig}="F"))*(1-(${orig}="E")-(${orig}="H")-(${orig}="T")-(${orig}="X")-(${orig}="V")-(${orig}="A")-(${orig}="N"))*${counts})`), { align: 'center', fmt: '0' })
      put(ws, `R${r}`, f(`O${r}-P${r}-Q${r}`), { align: 'center', fmt: '0', bold: true })
      put(ws, `S${r}`, f(`IF(${at(M.avail)}=0,"Sem cota",IF(R${r}<0,"Excedente",IF(R${r}=0,"Concluída",IF(${P.weekEnd}>=${P.to},"Pendente",IF(ROUND(${at(M.until)}-O${r}*${at(M.availUntil)}/${at(M.avail)}+${P.slack},6)<0,"Em atraso","No ritmo")))))`), { align: 'center', size: 9 })
      put(ws, `T${r}`, f(at(M.run)), { align: 'center', fmt: '0' })
      put(ws, `U${r}`, f([
        `"${p.certificates.length ? `Atestado na folga de ${p.certificates.map(ddmm).join(', ')}: corrigir no DP. ` : ''}"`,
        `IF(AND(${at(M.avail)}>0,${at(M.avail)}<${P.minDays}),"⚑ só "&${at(M.avail)}&" dia(s) efetivo(s). ","")`,
        `IF(SUMPRODUCT((${typed}="F")*((${orig}="V")+(${orig}="A")+(${orig}="N")))>0,"Folga em dia de ausência. ","")`,
        `IF(SUMPRODUCT((${typed}="F")*(1-(${orig}="E")-(${orig}="H")-(${orig}="T")-(${orig}="X"))*${hol})>0,"Folga em feriado não conta. ","")`,
        `IF(T${r}>${P.maxRun},T${r}&" dias seguidos de trabalho. ","")`,
      ].join('&')), { size: 9, color: TONE.red.ink })
      put(ws, `V${r}`, p.note || null, { size: 9, color: GREY })
      put(ws, `W${r}`, null, { align: 'center', fill: INPUT, fmt: '+0;-0;0' })
    })
    // hidden, but inside the filter: a sort has to move them along with the row
    for (let c = ORIG0 - 1; c <= ORIG0 + 6; c++) {
      put(ws, `${col(c)}${HDR}`, c < ORIG0 ? 'Linha no Mapa' : `Globus ${weekday(week[c - ORIG0])}`, HEAD)
      ws.getColumn(c).hidden = true
    }

    const area = (c: string) => `${c}${FIRST}:${c}${last}`
    rules(ws, `${wA}${FIRST}:${wZ}${last}`, [
      [`${wA}$6=0`, 'outside'],
      [`AND(${wA}${FIRST}="F",${oA}${FIRST}<>"F")`, 'green'], [`${wA}${FIRST}="F"`, 'blue'],
      ...(['E', 'H', 'T', 'X', 'D', 'V', 'A', 'N'] as DayCode[]).map(k => [`${wA}${FIRST}="${k}"`, CODE_TONE[k]] as [string, Tone]),
    ])
    rules(ws, `F${FIRST}:G${last}`, [[`F${FIRST}="Sim"`, 'blue']])
    rules(ws, area('S'), [
      [`S${FIRST}="Concluída"`, 'green'], [`S${FIRST}="No ritmo"`, 'blue'], [`S${FIRST}="Em atraso"`, 'red'], [`S${FIRST}="Pendente"`, 'red'],
      [`S${FIRST}="Excedente"`, 'violet'], [`S${FIRST}="Sem cota"`, 'grey'],
    ])
    rules(ws, area('T'), [[`T${FIRST}>${P.maxRun}`, 'red']])
    ws.autoFilter = `A${HDR}:${oZ}${last}`
    ws.pageSetup.printArea = `A1:${col(LAST_COL)}${last}`
    ws.pageSetup.printTitlesRow = `${HDR}:${HDR}`
  }

  // for HR: the certificate has to go, the day off stands
  function renderCertificates(ws: ExcelJS.Worksheet) {
    const widths = [9, 11, 38, 7, 18, 24, 22, 44]
    widths.forEach((w, i) => { ws.getColumn(i + 1).width = w })
    banner(ws, widths.length, 'Atestado lançado em dia de folga: corrigir no DP',
      `Dias de ${full(first)} a ${full(end)} com folga na escala e atestado médico na frequência. A folga tem que ser mantida, e aqui continua contando.`)
    ;['Empresa', 'Matrícula', 'Nome', 'Per', 'Data', 'Na escala', 'Na frequência', 'O que fazer'].forEach((h, i) => put(ws, `${col(i + 1)}4`, h, HEAD))
    ws.getRow(4).height = 24
    certified.sort((x, y) => shorts.indexOf(shortOf.get(x.p.branchName)!) - shorts.indexOf(shortOf.get(y.p.branchName)!) || x.p.fullName.localeCompare(y.p.fullName) || x.day.localeCompare(y.day))
      .forEach(({ p, day }, i) => {
        const r = 5 + i
        put(ws, `A${r}`, shortOf.get(p.branchName), { align: 'center' })
        put(ws, `B${r}`, Number(p.code), { align: 'center', fmt: '0' })
        put(ws, `C${r}`, p.fullName, { size: 9 })
        put(ws, `D${r}`, p.shiftCode ?? '—', { align: 'center' })
        put(ws, `E${r}`, date(day), { align: 'center', fmt: '[$-416]ddd dd/mm/yyyy' })
        put(ws, `F${r}`, DAY_CODES[p.codes[day]], { align: 'center' })
        put(ws, `G${r}`, 'Atestado médico', { align: 'center', fill: TONE.red.fill, color: TONE.red.ink })
        put(ws, `H${r}`, 'Voltar o dia para folga na frequência', { size: 9 })
      })
    const lastRow = 4 + certified.length
    ws.autoFilter = `A4:H${lastRow}`
    ws.pageSetup.printArea = `A1:H${lastRow}`
    ws.pageSetup.printTitlesRow = '4:4'
  }

  // what is typed for a driver on a day of the week, on Planejamento
  function typedOn(code: string, d: Day): string {
    const c = col(W0 + week.indexOf(d))
    return `INDEX(Planejamento!$${c}$${FIRST}:$${c}$${last},MATCH(${code},Planejamento!$B$${FIRST}:$B$${last},0))`
  }

  function missingText(): string {
    return suggestions.missing.map(m => `${shortOf.get(m.branchName)} ${m.days.map(ddmm).join(', ')}`).join(' · ')
  }

  // consecutive days of the same person go together, as long as the services and the cover are the same
  function joinDays(list: Adjustment[]): { a: Adjustment; days: Day[] }[] {
    const work = (a: Adjustment) => a.services.map(s => `${s.line} ${s.start} ${s.end}`).join('|')
    const rows: { a: Adjustment; days: Day[] }[] = []
    for (const a of [...list].sort((x, y) => x.day.localeCompare(y.day))) {
      const row = rows.find(r => r.a.person === a.person && r.a.cover === a.cover && r.a.note === a.note
        && work(r.a) === work(a) && addDays(r.days[r.days.length - 1], 1) === a.day)
      if (row) row.days.push(a.day)
      else rows.push({ a, days: [a.day] })
    }
    return rows
  }

  // "04 a 06 • seg-qua", "08 • sex"
  function spanText(days: Day[]): string {
    const ends = days.length > 1 ? [days[0], days[days.length - 1]] : days
    return `${ends.map(d => d.slice(8, 10)).join(' a ')} • ${ends.map(d => weekday(d).toLowerCase()).join('-')}`
  }

  function renderSwaps() {
    const ws = swaps
    const rows = joinDays(suggestions.adjustments)
    const widths = [9, 18, 11, 36, 7, 48, 11, 36, 7, 22, 46]
    widths.forEach((w, i) => { ws.getColumn(i + 1).width = w })
    banner(ws, widths.length, `Ajustes sugeridos · semana de ${full(weekStart)} a ${full(weekEnd)}`,
      'Quem folga (Atual) e quem assume a escala (Folguista). Sem folguista: a pessoa já estava na sobra.')
    if (suggestions.missing.length) put(ws, 'A3', `Escala não gerada no Globus: ${missingText()}. O bloco com um desses dias ficou sem sugestão.`, { bold: true, color: TONE.red.ink, line: false, indent: 1 })
    ;['Empresa', 'Data', 'Atual', 'Nome', 'Per', 'Escala', 'Folguista', 'Nome', 'Per', 'Conferência', 'Observação']
      .forEach((h, i) => put(ws, `${col(i + 1)}4`, h, HEAD))
    ws.getRow(4).height = 24
    rows.forEach(({ a, days: off }, i) => {
      const r = 5 + i
      put(ws, `A${r}`, shortOf.get(a.branchName), { align: 'center' })
      put(ws, `B${r}`, spanText(off), { align: 'center' })
      put(ws, `C${r}`, Number(a.person.code), { align: 'center', fmt: '0' })
      put(ws, `D${r}`, a.person.fullName, { size: 9 })
      put(ws, `E${r}`, a.person.shiftCode ?? '—', { align: 'center' })
      put(ws, `F${r}`, a.services.map(s => `${s.line} • ${s.start} - ${s.end}`).join(' | ') || '—', { size: 9 })
      put(ws, `G${r}`, a.cover ? Number(a.cover.code) : '—', { align: 'center', fmt: '0' })
      put(ws, `H${r}`, a.cover?.fullName ?? '—', { size: 9 })
      put(ws, `I${r}`, a.cover?.shiftCode ?? '—', { align: 'center' })
      const kept = off.map(d => `(${typedOn(`$C${r}`, d)}="F")`)
      const gone = off.map((d, j) => `IF(${kept[j]},""," ${d.slice(8, 10)}")`)
      put(ws, `J${r}`, f(`IF(${kept.join('+')}=${off.length},"OK",IF(${kept.join('+')}=0,"Folga removida","Removida:"&${gone.join('&')}))`), { align: 'center', size: 9 })
      put(ws, `K${r}`, a.note || null, { size: 9, color: GREY })
    })
    const end = 4 + Math.max(rows.length, 1)
    if (!rows.length) put(ws, 'A5', 'Nenhuma folga a sugerir', { color: GREY, italic: true, line: false, indent: 1 })
    rules(ws, `J5:J${end}`, [['J5="OK"', 'green'], ['J5="Folga removida"', 'red'], ['LEFT(J5,9)="Removida:"', 'amber']])
    ws.autoFilter = `A4:K${end}`
    ws.pageSetup.printArea = `A1:K${end}`
    ws.pageSetup.printTitlesRow = '4:4'
  }

  function renderSpare() {
    const ws = spare
    const widths = [9, 16, 11, 36, 9, 20, 36, 10, 10]
    widths.forEach((w, i) => { ws.getColumn(i + 1).width = w })
    banner(ws, widths.length, `Sobra do dia · semana de ${full(weekStart)} a ${full(weekEnd)}`,
      'Motoristas sem escala, folga nem ausência no dia. Livre: não usado na sugestão.')
    if (suggestions.missing.length) put(ws, 'A3', `Escala não gerada no Globus: ${missingText()}`, { bold: true, color: TONE.red.ink, line: false, indent: 1 })

    // per day and company: how many by shift, and how many are still free
    const rows = suggestions.leftovers
    const groups = week.flatMap(d => branches.map(b => ({ d, b }))).filter(({ d, b }) => rows.some(l => l.day === d && l.branchName === b.name))
    const list0 = 4 + groups.length + 3, end = list0 + Math.max(rows.length, 1)
    const rg = (c: string) => `$${c}$${list0 + 1}:$${c}$${end}`
    ;['Empresa', 'Data', 'Sobra', 'Por período', 'Livres'].forEach((h, i) => put(ws, `${col(i + 1)}4`, h, HEAD))
    groups.forEach(({ d, b }, i) => {
      const r = 5 + i, here = rows.filter(l => l.day === d && l.branchName === b.name)
      const shifts = [...new Set(here.map(l => l.person.shiftCode ?? '—'))].sort()
      put(ws, `A${r}`, b.short, { align: 'center' })
      put(ws, `B${r}`, date(d), { align: 'center', fmt: '[$-416]ddd dd/mm/yyyy' })
      put(ws, `C${r}`, here.length, { align: 'center', bold: true, fmt: '0' })
      put(ws, `D${r}`, shifts.map(s => `${here.filter(l => (l.person.shiftCode ?? '—') === s).length} ${s}`).join(' + '), { align: 'center' })
      put(ws, `E${r}`, f(`COUNTIFS(${rg('A')},A${r},${rg('B')},B${r},${rg('F')},"Livre")`), { align: 'center', bold: true, fmt: '0' })
    })

    ;['Empresa', 'Data', 'Matrícula', 'Nome', 'Per', 'Uso', 'Cobre', 'Folga DOM', 'Folga SÁB'].forEach((h, i) => put(ws, `${col(i + 1)}${list0}`, h, HEAD))
    ws.getRow(list0).height = 24
    const off = (p: PlanPerson, d: Day) => 'EFHTXD'.includes(p.codes[d] ?? '-') ? 'Sim' : '—'
    rows.forEach((l, i) => {
      const r = list0 + 1 + i
      put(ws, `A${r}`, shortOf.get(l.branchName), { align: 'center' })
      put(ws, `B${r}`, date(l.day), { align: 'center', fmt: '[$-416]ddd dd/mm/yyyy' })
      put(ws, `C${r}`, Number(l.person.code), { align: 'center', fmt: '0' })
      put(ws, `D${r}`, l.person.fullName, { size: 9 })
      put(ws, `E${r}`, l.person.shiftCode ?? '—', { align: 'center' })
      // follows Planejamento: the F may go, of who is left over or of who is covered
      const target = l.use === 'COVER' ? String(Number(l.covers!.code)) : `$C${r}`
      put(ws, `F${r}`, f(l.use === 'COVER'
        ? `IF(${typedOn(`$C${r}`, l.day)}="F","Folga",IF(${typedOn(target, l.day)}="F","Folguista","Livre"))`
        : `IF(${typedOn(target, l.day)}="F","Folga","Livre")`), { align: 'center', size: 9 })
      put(ws, `G${r}`, l.covers ? f(`IF(F${r}="Folguista","${l.covers.fullName.replace(/"/g, '')}","—")`) : '—', { size: 9 })
      put(ws, `H${r}`, off(l.person, sunday), { align: 'center' })
      put(ws, `I${r}`, off(l.person, saturday), { align: 'center' })
    })
    if (!rows.length) put(ws, `A${list0 + 1}`, 'Ninguém sobrando', { color: GREY, italic: true, line: false, indent: 1 })
    rules(ws, `F${list0 + 1}:F${end}`, [[`F${list0 + 1}="Livre"`, 'amber'], [`F${list0 + 1}="Folga"`, 'green'], [`F${list0 + 1}="Folguista"`, 'blue']])
    ws.autoFilter = `A${list0}:I${end}`
    ws.pageSetup.printArea = `A1:I${end}`
  }

  function renderSummary() {
    const ws = resumo
    const n = branches.length, TOTAL = 3 + n, LAST = Math.max(TOTAL + 3, 2 + 3 * n)
    ws.getColumn(1).width = 2; ws.getColumn(2).width = 44
    for (let c = 3; c <= LAST; c++) ws.getColumn(c).width = 16
    banner(ws, LAST, 'Folgas dos motoristas', null)
    put(ws, 'A2', `Período de ${full(period.from)} a ${full(period.to)} · semana planejada de ${ddmm(weekStart)} a ${ddmm(weekEnd)} · dados do Globus em ${data.generatedAt}`,
      { size: 10, color: 'FFC9D8E8', fill: NAVY, line: false, indent: 1 })
    if (certified.length) {
      put(ws, `B3:${col(LAST)}3`, `Atenção: ${certified.length} dia(s) de folga com atestado na frequência (${branches.map(b => `${b.short} ${certified.filter(c => c.p.branchName === b.name).length}`).join(' · ')}). Corrigir no DP: aba ${CERTS}.`,
        { bold: true, color: TONE.red.ink, fill: TONE.red.fill, line: false, indent: 1 })
      ws.getRow(3).height = 24
    }
    let row = 4
    const headRow = (title: string, cols: string[]) => {
      put(ws, `B${row}`, title, { ...HEAD, align: 'left', indent: 1, size: 10 })
      cols.forEach((t, i) => put(ws, `${col(3 + i)}${row}`, t, { ...HEAD, size: 10 }))
      ws.getRow(row).height = 24
      row++
    }
    const pr = (c: string) => `Planejamento!$${c}$${FIRST}:$${c}$${last}`
    const mr = (c: string) => `Mapa!$${c}$${FIRST}:$${c}$${last}`
    // one line, a column per branch plus the total
    const line = (label: string, of: (short: string) => string, s: Style & { total?: (r: number) => string } = {}) => {
      const { total, ...style } = s
      put(ws, `B${row}`, label, { indent: 1, bold: style.bold, fill: style.fill })
      shorts.forEach((x, i) => put(ws, `${col(3 + i)}${row}`, f(of(x)), { align: 'center', fmt: '#,##0', size: 11, ...style }))
      put(ws, `${col(TOTAL)}${row}`, f(total ? total(row) : `SUM(C${row}:${col(TOTAL - 1)}${row})`), { align: 'center', fmt: '#,##0', size: 11, ...style, bold: true })
      ws.getRow(row).height = 20
      return row++
    }
    const names = [...branches.map(b => b.name), 'Total']

    headRow('Situação do período', names)
    line('Motoristas no quadro', s => `COUNTIF(${pr('A')},"${s}")`)
    line('Ausentes o período (férias / afastado)', s => `COUNTIFS(${pr('A')},"${s}",${pr('S')},"Sem cota")`)
    const quota = line('Folgas devidas (cota)', s => `SUMIFS(${pr('O')},${pr('A')},"${s}")`, { bold: true })
    const had   = line('Folgas já lançadas', s => `SUMIFS(${pr('P')},${pr('A')},"${s}")`)
    const fresh = line('Novas folgas nesta planilha', s => `SUMIFS(${pr('Q')},${pr('A')},"${s}")`)
    const extra = line('Folgas acima da cota', s => `-SUMIFS(${pr('R')},${pr('A')},"${s}",${pr('R')},"<0")`)
    line('Folgas pendentes', s => `SUMIFS(${pr('R')},${pr('A')},"${s}",${pr('R')},">0")`, { bold: true, fill: PALE })
    const pct = (c: string) => `IF(${c}${quota}=0,0,(${c}${had}+${c}${fresh}-${c}${extra})/${c}${quota})`
    put(ws, `B${row}`, 'Cota atendida', { indent: 1 })
    for (let c = 3; c <= TOTAL; c++) put(ws, `${col(c)}${row}`, f(pct(col(c))), { align: 'center', fmt: '0.0%', size: 11, bold: true })
    ws.getRow(row).height = 20
    row += 2

    headRow('Condutores por situação', names)
    for (const [s, note] of [['Concluída', 'cota completa'], ['No ritmo', 'dentro do previsto'], ['Em atraso', 'abaixo do previsto'], ['Pendente', 'período encerra com falta'], ['Excedente', 'acima da cota']]) {
      line(`${s} (${note})`, x => `COUNTIFS(${pr('A')},"${x}",${pr('S')},"${s}")`)
    }
    line('Com alerta', x => `COUNTIFS(${pr('A')},"${x}",${pr('U')},"?*")`)
    row++

    // sums over the Mapa's grid: the days off of a branch on some days
    const grid = `Mapa!$${A}$${FIRST}:$${Z}$${last}`, hdr = (r: number) => `Mapa!$${A}$${r}:$${Z}$${r}`
    const offs = (s: string, flag: string, on = ON) => `SUMPRODUCT((${mr('A')}="${s}")*((${grid}="E")+(${grid}="F")*(1-${hdr(holidayRow(shorts.indexOf(s)))})+(${grid}="H")*${HOL}+((${grid}="T")+(${grid}="X")*${HOL})*(1-${on})+(${grid}="D")*(1-${hdr(holidayRow(shorts.indexOf(s)))})*${on})*${flag})`
    const avail = (s: string, flag: string) => `SUMPRODUCT((${mr('A')}="${s}")*(1-(${grid}="V")-(${grid}="A")-(${grid}="N"))*${flag})`

    headRow('Evolução semanal', [...branches.flatMap(b => [`${b.short} · folgas`, `${b.short} · acumulado`, `${b.short} · previsto`]) ])
    for (let ws0 = addDays(period.from, -((new Date(`${period.from}T00:00:00Z`).getUTCDay() + 6) % 7)); ws0 <= period.to; ws0 = addDays(ws0, 7)) {
      const a = ws0 < period.from ? period.from : ws0, b = addDays(ws0, 6) > period.to ? period.to : addDays(ws0, 6)
      const num = (d: Day) => `DATE(${Number(d.slice(0, 4))},${Number(d.slice(5, 7))},${Number(d.slice(8, 10))})`
      const current = ws0 === weekStart
      put(ws, `B${row}`, `${ddmm(a)} a ${ddmm(b)}${current ? '  ◄ semana planejada' : ''}`, { indent: 1, bold: current, fill: current ? PALE : undefined })
      shorts.forEach((s, i) => {
        const st: Style = { align: 'center', fmt: '#,##0', size: 11, fill: current ? PALE : undefined }
        const upTo = `(${hdr(3)}>=${P.from})*(${hdr(3)}<=${num(b)})`
        const c = 3 + i * 3
        put(ws, `${col(c)}${row}`, f(offs(s, `(${hdr(3)}>=${num(a)})*(${hdr(3)}<=${num(b)})`)), st)
        put(ws, `${col(c + 1)}${row}`, f(offs(s, upTo)), { ...st, bold: true })
        put(ws, `${col(c + 2)}${row}`, f(`IF(SUMIFS(${mr(M.avail)},${mr('A')},"${s}")=0,0,ROUND(${col(3 + i)}${quota}*${avail(s, upTo)}/SUMIFS(${mr(M.avail)},${mr('A')},"${s}"),0))`), { ...st, color: GREY })
      })
      ws.getRow(row).height = 20
      row++
    }
    row++

    headRow('Condutores de folga por dia da semana', [...branches.map(b => b.short), 'Total', '', '', ''])
    const firstBar = row
    for (const d of daysOf(weekStart, weekEnd)) {
      const c = `Mapa!$${dayCol(d)}$${FIRST}:$${dayCol(d)}$${last}`
      const r = line(`${weekday(d)} ${ddmm(d)}`, s => ['E', 'F', 'H', 'T', 'X', 'D'].map(k => `COUNTIFS(${mr('A')},"${s}",${c},"${k}")`).join('+'))
      put(ws, `${col(TOTAL + 1)}${r}:${col(TOTAL + 3)}${r}`, f(`REPT("█",ROUND(24*${col(TOTAL)}${r}/MAX(1,$${col(TOTAL)}$${firstBar}:$${col(TOTAL)}$${firstBar + 6}),0))`), { color: BLUE, size: 9 })
    }
    row++

    headRow('Folgas pendentes por cenário', names)
    const pendingOf = (s: string, freq: boolean) => {
      const q = `(${mr(M.quota)}-${mr(M.roster)}${freq ? `+${mr(M.worked)}-${mr(M.given)}` : ''})`
      return `SUMPRODUCT((${mr('A')}="${s}")*(${q}>0)*${q})`
    }
    line('Só pela escala', s => pendingOf(s, false))
    line('Considerando a frequência', s => pendingOf(s, true), { bold: true })
    line('Folgas trabalhadas no período', s => `SUMIFS(${mr(M.worked)},${mr('A')},"${s}")`, { fill: TONE.red.fill })
    line('Folgas dadas só na frequência', s => `SUMIFS(${mr(M.given)},${mr('A')},"${s}")`)
    put(ws, `B${row}:${col(LAST)}${row}`, `Frequência lançada até ${branches.map(b => `${b.short} ${b.attendanceUntil ? ddmm(b.attendanceUntil) : '—'}`).join(' · ')}. A comparação não inclui os ajustes de cota por condutor.`,
      { size: 9, italic: true, color: GREY, line: false, indent: 1 })
    ws.pageSetup.printArea = `A1:${col(LAST)}${row}`
    ws.pageSetup.fitToHeight = 1
    ws.pageSetup.orientation = 'portrait'
  }
}
