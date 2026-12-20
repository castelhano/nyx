# FU GEIPOT

The managing body's monthly workbook with the *fator de utilização* (drivers per vehicle of the
operating fleet) by the GEIPOT method, filled from the plans or from the
Cittati timetable. Not the FU of DOP's staffing view, which
starts from the shifts of a crew plan: the two don't match. Code in
`apps/api/src/modules/transit/timetabling/fu-geipot/`.

| Route (needs `Dop` read) | Returns |
|---|---|
| `GET /transit/fu-geipot/cittati-dates?scopeId&month` | the day of each type to read on Cittati, null when it has none |
| `POST /transit/fu-geipot` | peak, FU and warnings per company and for the system |
| `POST /transit/fu-geipot/workbook` | the .xlsx |

The two POST take `fuGeipotRequestSchema`: `scopeId`, `month`, `companies` (each with its source),
`cittatiDates` (needed with the source CITTATI) and `extension` (null: the vehicles' real use).

On the lines screen, **Calcular FU** (`transit-line/FuGeipotModal.tsx`) asks for the month, the companies
with their source, the Cittati days and the extension; it shows the figures and warnings, and only then
exports. `FU_PLANNED_COMPANIES` says which companies offer the source PLAN.

## Counting

- Always what is planned, never what was run.
- A vehicle counts in every hour it is out of the depot for any part of, minus its pauses. Past
  midnight, it counts in the first hours of the same day type.
- DU, SAB and DOM each use the plans most of the month's days of that type ran. A special day type
  (Férias) stands in only when the month has no normal day.
- Only the companies we control have the source PLAN: an uncontrolled one is on the plans just for the
  lines it shares.

## From Cittati

The timetable of one day of each type (`demandTrips`), trips run or not, extras left out. The vehicles
come from `cittati-fleet.calc.ts`:

- A vehicle is a **table**: line + number of `posicao`, without the letter (01A and 01C are the vehicle
  01). Tables run by the same `prefixo` and not overlapping are joined: a vehicle that changes line is on
  one of each. Without that VPAR peaks at 106, not 102.
- Not by `prefixo` alone: on Integração it has trips at the same time and trips without one, and undercounts.
- Depot runs aren't on the trips: 15 min at each end. A gap over 2 h between trips is the vehicle at the depot.
- Trips of a table at the same time take another vehicle, and give a warning.

Suggested day: the latest of the month's running the timetable most days of the type do, which leaves out
a weekday on a holiday's timetable. Any other date is accepted; one with another number of trips gives a
warning, and so do the plans' lines with no trip on Cittati (the night services and F01, on Rápido).
The BI starts on 2026-11-03.

## Extension

Each piece of a vehicle's work grows to whole shifts, never into the vehicle's next piece, so it takes no
other vehicle (`extendCar`). `maxGapMinutes`: up to this, the same driver waits, and the gap is not work.
`overtimeMinutes`: accepted per driver before another one is called for. Both default to 2 h.
The crew settings' split shifts are not read: the FU is theoretical, and splitting is each company's choice.

| Vehicle (8h24 shift) | Extended |
|---|---|
| 05:22–08:11 and 13:09–19:20 | 05:22–**13:09** (13:46, cut at the next piece) and 13:09–**21:33** |
| 05:20–19:56, no break | two drivers, 16h48: until **22:08** |

What passes 2 shifts per vehicle still counts at 1.5, as in the original, though extended it is already
another driver's shift: kept so the figures compare with the earlier ones.

## Workbook

Tabs `RC`, `VP`, `CR`, `IT` (the companies asked for), `SISTEMA` and `DADOS`. Different from the original:

- **Regime** is a cell on `SISTEMA` (5x2 or 6x1) every tab reads: shift of 8h24 or 7h00, days off and days
  worked. Extended, the fleet depends on the shift, so each company tab keeps both counts in columns J–O,
  outside the print area.
- Days off are covered at `1 ÷ days worked`, not `52/365`: who covers them works 5 (or 6) days a week.
- `SISTEMA` adds the same hour of every tab; the original took Caribus and Integração one row lower.
- `DADOS` lists every period of every vehicle out of the depot. *Carro* is its number on the plan
  (a sequence, from Cittati); *Tabela*, that number plus a letter per piece of work, or Cittati's own.

The figures of the route come from `fu-geipot.calc.ts` and the workbook's from its own formulas: a change
to one has to be made to the other.
