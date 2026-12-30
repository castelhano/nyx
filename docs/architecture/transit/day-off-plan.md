# Day-off plan (Planejar folgas)

> The weekly ODS used to give drivers their days off: who is owed how many in the period, who fits each group of the week, and a summary per company. Built from Globus every time, never stored.
> Code: `apps/api/src/modules/transit/crew/day-off-plan/` (rules, workbook), `apps/api/src/modules/integrations/globus/globus-day-off.source.ts` (reading), `apps/web/src/app/transit/crew-member/DayOffPlanModal.tsx`.
> Where the data comes from: [days-off.md](../../integrations/globus/days-off.md).

---

## Flow

Crew list → Importar's menu → **Planejar folgas** → week, period (default: the month of the week's Monday) and companies → ODS. `POST /transit/crew-member/day-off-plan`, needs `CrewMember` read on the branches asked.

The user marks the days on the workbook and enters them **in Globus**. The next workbook starts from scratch and reads them back; what wasn't entered shows up as pending again. nyx writes nothing.

The API writes an `.xlsx` with ExcelJS and LibreOffice converts it (`core/xlsx-convert.util.ts`), so the server needs `soffice`. The conversion drops each sheet's frozen panes and hidden grid lines; `core/ods-views.util.ts` writes them back.

---

## Rules (user, 2026-12-28)

| Rule | Detail |
|---|---|
| Quota | Days × 2 ÷ 7, rounded up. January: 31 → 9 |
| Absences | Vacation, leave and off-roster days leave the count: 12 days of vacation in January → (31 − 12) × 2 ÷ 7 → 6 |
| Few days | Fewer than 7 effective days in the period: flagged ⚑, the quota is still worked out |
| Holidays | From nyx's `Holiday` (all branches + the branch's own). Since 2026-12-30, whoever is off on a holiday has it counted as any other day off, the holiday's own extra day (`H`) included. "Folga em feriado conta?" = NÃO on Parâmetros goes back to the first rule: only a **weekly** day off that falls on a holiday counts. The suggestions are always made with holidays counting |
| Groups | SEG+TER+QUA go to who is off on the Sunday before the week, QUI+SEX to who is off on the week's Saturday. The workbook only tells the two ("Folga DOM", "Folga SÁB"), the user filters on them. Who alternates has both one week and none the next |
| Certificate on a day off | A roster day off with a medical certificate in the attendance is HR's mistake: the day off stands and keeps counting. Shown in red on Resumo, in Alertas and on a tab of its own for HR to fix. Not looked at on absence days |
| Attendance | Off by default (roster only). On: a worked day off is taken away, and one given only in the attendance is added |

---

## Suggestions (user, 2026-12-29)

The user generates and closes the week's rosters in Globus first. Then `day-off-plan.suggest.ts` takes who is **left over** on each day (no service, day off nor absence: [daily-roster.md](../../integrations/globus/daily-roster.md)) and suggests days off with them, per company:

| Rule | Detail |
|---|---|
| Blocks | SEG+TER+QUA whole to who was off on the Sunday before; QUI+SEX whole to who is off on the week's Saturday |
| Order | Most days owed first. Who is left over goes ahead of someone owed just one more, as nobody has to cover |
| Swap | Otherwise the left-over driver covers the services of who gets the day off; the same one for the whole block when possible, the least owed first |
| Shift | Same shift only. A 3P also covers a 1P, with a note |
| Broken block | Only after the whole ones, with a note: fewer days owed than the block, or not enough people left over |
| Weekend | What is left over on Saturday and Sunday goes one day each to who got nothing in the week |
| Limits | One turn per driver in the week, never more than owed, never out of the period |

Not looked at: line qualification, rest between days, services with no driver (some are left open on purpose). A block with a day that has no roster yet gets no suggestion, and the workbook says so.

---

## Workbook

| Tab | Content |
|---|---|
| Resumo | Per company: quota, given, pending, drivers by situation, weekly progress against the expected, drivers off per day, pending in both scenarios. Prints on one page |
| Planejamento | A row per driver, by company and then who is owed the most (as generated; it doesn't re-sort while typing). The suggestions come filled in, in green. The user types `F` on the week's yellow days, Monday to Sunday; days out of the period are grey and don't count. Filters on Sunday/Saturday off, `Seq` (Globus's `COD_SEQ_FOLGA`), situation, shift… |
| Atestado na folga | Only when there is one: each day off with a certificate over it, on all the days read (from the Monday before the planned week, or the start of the period) |
| Ajustes | A row per suggestion: who is off, their services, who covers. Consecutive days share a row (`04 a 06 • seg-qua`) while the services and the cover are the same. `Conferência` says "Folga removida" when the `F`s are erased on Planejamento, or which days were (`Removida: 05`); the swap isn't worked out again |
| Sobra | Left over per day, company and shift, and what each was used for. Free ones are for the user to decide |
| Mapa | A letter per driver and day, and the counts every other tab uses |
| Parâmetros | Yellow cells can be changed: quota, holidays, limits, scenario. Also the legend |

Situation, up to the end of the planned week: `Concluída`, `Excedente`, `No ritmo`, `Em atraso` (below the expected share of the quota by more than the tolerance, 1), `Pendente` (still owed when the week closes the period), `Sem cota` (away the whole period).

**How it's wired**

- Everything after the Globus data is a formula; no macros.
- Mapa's seven planned days read Planejamento, and all counting is done on Mapa. An absence stays on Mapa whatever is typed over it, and so does a roster day off (`E`, `H`, `T`, `X`) when `F` is typed on it: it isn't a new one.
- The two tabs find each other's rows by matrícula, so both can be sorted. Planejamento's hidden columns (what Globus had on the week) are inside the filter range for that reason.
- "Dias seguidos" is the longest run of work reaching the planned week, counted from the Monday before it.

**Limits**

- Medical certificates that are only in the attendance (short ones) don't reduce the quota: only `FLP_AFASTADOS` and `T_ESC_AFASTAMENTO` do.
- A week across two months counts only the days inside the period.
- Attendance arrives days late; Parâmetros shows up to which day it is in.

---

## Checks (2026-12-28, real data)

- Period 16 to 31/12: 145 (RC) and 261 (VP) pending, the same as a separate calculation outside the workbook.
- On the generated ODS, through LibreOffice: typing days, adding a holiday, changing the quota, switching the scenario and sorting all recalculated as expected.
