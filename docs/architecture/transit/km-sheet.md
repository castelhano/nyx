# Planilha Km Atual (DOP)

The managing body's monthly workbook, exported from DOP (**DOP AMTU**, under the arrow beside **CSV**) as .xlsx: one tab
per company (`RC`, `CB`, `IT`, `VPAR`), `DIA A DIA` and `SISTEMA KM`. The layout is theirs — change it
as little as possible. `GET /transit/dop/km-sheet?scopeId&month=YYYY-MM`; code in
`apps/api/src/modules/transit/timetabling/dop/km-sheet/`.

## Translation

The sheet computes km = viagens × extensão + frota × extensão ociosa, a viagem being ida + volta.
Our km doesn't come from that product, so the cells are derived to make it close (`kmSheetCells`):

| Cell | Value |
|---|---|
| Viagem | one-way trips ÷ 2 |
| Frota | the line's vehicles at the plan's peak, as on DOP |
| Km útil | productive km ÷ viagens |
| Km ociosa | idle km ÷ frota |
| Horas trabalhadas | trips + layover up to the vehicle's next trip on the line; no layover when it pauses or goes to the depot in between (`lineWorkMinutes`) |

These are not the registered extensions, and are written unrounded. A line with no vehicle at the
peak has no frota to multiply: its idle km is spread over the company's other lines, except on a
`SPECIAL` line (F01), whose km is typed straight into the total.

## Columns and days

- DU, SAB and DOM always; a special day type (Férias) gets its own columns only in a month that has it.
- One column per day type, even with several plans in the month: it shows the plans most of its days
  ran. So the tab's month total may differ from DOP; `DIA A DIA` has each day's real figures and
  closes — the rows under it, outside the print area, compare it with DOP.
- The calendar is the scope's: a holiday only counts as Sunday with a calendar exception registered.

## Companies

The tab comes from `ScopeOperator.abbr` (`TAB_BY_ABBR`); an abbreviation with no tab is an error.
Companies we don't control, or not in the scope, get the tab blank with its formulas and always the
three base columns, so the previous month's cells can be pasted; `DIA A DIA` reads them by formula,
Férias days as DU, and
shows blank while they are empty.

The contract's figures on `SISTEMA KM` (índice, the contract's fleet, the fleet before the pandemic,
edital) and the consortium's logo are fixed in the code (`SYSTEM_ORDER`, `km-sheet.logo.ts`).
