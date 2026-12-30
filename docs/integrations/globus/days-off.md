# Globus — days off and vacations

> Where Globus keeps each employee's days off (folgas), vacations and absences, and how to get the real day-off list of a period. Read-only research, 2026-12-28; nothing is synced.
> Queries: [queries/days-off.sql](queries/days-off.sql) (roster), [queries/attendance.sql](queries/attendance.sql) (attendance).

---

## How a day off is made

No table holds the final list. It's worked out from four:

```
T_ESC_SEQUENCIAFOLGAFUNC   which sequence the employee follows, from a date on
        └─ T_ESC_CALENDARIOFOLGA   the dates of that sequence (weekend day + holidays)
  −  T_ESC_SUBSTFOLGA.DAT_SUBST      days given up in a swap
  −  T_ESC_RETIRAFOLGA               days removed
  +  T_ESC_SUBSTFOLGA.DAT_NOVAFOLGA  days entered one by one, and the new day of a swap
```

| Table | Role |
|---|---|
| [T_ESC_SEQUENCIAFOLGAFUNC](schema/tables/GLOBUS45.T_ESC_SEQUENCIAFOLGAFUNC.md) | Sequence in force: valid until the day before the employee's next row |
| [T_ESC_CALENDARIOFOLGA](schema/tables/GLOBUS45.T_ESC_CALENDARIOFOLGA.md) | Dates of each sequence |
| [T_ESC_SUBSTFOLGA](schema/tables/GLOBUS45.T_ESC_SUBSTFOLGA.md) | Days off entered per employee, and swaps |
| [T_ESC_RETIRAFOLGA](schema/tables/GLOBUS45.T_ESC_RETIRAFOLGA.md) | Calendar days off removed for an employee |

`VW_FOLGAS` (`COD_FUNC`, `DATA`, `SEQ_FOLGA`, `CODOCORR`, `FOLGACOMPENS`) applies this rule and works for our user. It's enough for a plain list; the query keeps the origin of each day and the absence covering it.

**The calendar alone is not the roster.** For the codes in use by drivers it only has the weekend day and the holidays. The second day off of the 5x2 is in `T_ESC_SUBSTFOLGA`, entered per person, so a future period is complete only after the scheduling team has entered it (on 2026-12-28, January had 23 rows; December had 1,011).

**Weekly day off or holiday?** On the calendar, type `3` is the extra day off of a holiday, and null is the weekly one, even when it falls on a holiday. A swapped day keeps the kind of the day given up: Christmas swapped for New Year is still a holiday's day off.

nyx uses all this in the weekly day-off workbook: [day-off-plan.md](../../architecture/transit/day-off-plan.md).

---

## Vacations and absences

The day-off tables ignore absences: someone on vacation or leave still has calendar days off. Cross them with:

| Kind | Table | Period (both ends inclusive) | Valid rows |
|---|---|---|---|
| Vacation | [FLP_FERIAS](schema/tables/GLOBUS45.FLP_FERIAS.md) | `GOZOINIFER` … `GOZOFINFER` | `STATUSFERIAS = 'N'` |
| Leave (HR) | [FLP_AFASTADOS](schema/tables/GLOBUS45.FLP_AFASTADOS.md) | `DTAFAST` … `DTRETAFAST` (null = open) | all |
| Off the roster (scheduling) | [T_ESC_AFASTAMENTO](schema/tables/GLOBUS45.T_ESC_AFASTAMENTO.md) | `DAT_INICIO` … `DAT_FIM` | all |

`SITUACAOFUNC` doesn't show any of this reliably: people on vacation, off the roster, or on a leave that already has an end date are all `A`.

---

## Days off that were worked

The roster doesn't show when someone is called in on a day off: the day stays in the day-off tables. It shows in the attendance, [FRQ_DIGITACAOMOVIMENTO](schema/tables/GLOBUS45.FRQ_DIGITACAOMOVIMENTO.md), where each day has a planned (`P`) and a recorded (`F`) side:

| Case | `P`, valid | `F`, cancelled | `F`, valid |
|---|---|---|---|
| Day off taken | `28` FOLGA (or `27`, `65`, `31`) | — | same code |
| **Day off worked** | `28` FOLGA (or `27`, `65`, `31`) | usually the day off | **`40` NORMAL** (or `33`), with times and line |
| Day off given later | `40` NORMAL | — | `28` FOLGA, typed by hand (`DG`) |

Drivers of companies 7 and 9, December 2026, read on the 28th:

- **93 roster days off were worked** (69 people), out of 1,808 up to the 21st: about 5%. None recorded after the 21st yet.
- 42 days planned as work became a day off. In 35 of them the person had also worked a day off in the month, which suggests compensation `?`; nothing found links the two days.
- The attendance query also finds 19 worked days on the holiday of 12-08, planned as `27` FERIADO but absent from the day-off tables.

**Certificate over a day off.** HR enters a medical certificate (`F`, code `21`, `GERADORDIGIT = 'RH'`) for a run of days, and it also takes the roster's days off among them: the planned side still says `28`, `27` or `65`, and the day-off tables don't change. Drivers of companies 7 and 9, outside any leave: 15 days in October, 30 in November, 38 in December 2026 (read on the 30th). The user's rule: the day off has to be kept, so each one is a mistake to fix in HR. Code `37` (death certificate) does the same, 4 days in November.

**Limits**

- **It arrives late.** Worked days off were entered 1 to 6 days after the day (one took 9). On the 28th, worked days were nearly complete up to the 23rd and mostly missing from the 24th on. Use it to correct the past; for the future there is only the roster.
- No worked entry on a recent day means "not known yet", not "was off".
- `P` can lag behind the roster: 16 days off on 12-18 in company 7 still had `P` = `40` NORMAL and no `F` row.

---

## Check against the Globus report

Compared with "Listagem de folgas por qtdade e função" (drivers, 2026-12-16 to 31, companies 7 and 9, issued 2026-12-28): 359 employees, 1,585 days off.

| Compared | Equal |
|---|---|
| Day-off rule alone (= `VW_FOLGAS`) | 357 / 359 |
| Same, minus days inside a leave or off the roster | **359 / 359** |

What the report does with absences, as observed:

- Days inside a leave (`Afast:`, from either table) are left out.
- Days inside a **vacation are still printed** (`Fer:`): 5 employees on vacation from the 19th show days off up to the 27th. Don't count those as days off.
- 53 of the 412 non-terminated drivers are **not listed**, all with a vacation or absence in the period. 51 have no day off outside it; the other 2 came back from leave during the period (last day of leave on the 20th and 21st) and still have a day off on the 26th, so the report is not a full list `?`.
- Someone with no day off at all is listed with `00`.
