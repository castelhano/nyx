# Line Demand Review — Architecture Reference

The line demand review turns the day's boardings recorded by the fare system (Prodata) into each line's demand per direction and hour (`TransitLine.metrics.demand[dayTypeCode][direction][hour]`). Each boarding is matched to the GPS trip (Cittati) its vehicle was running; what can't be matched automatically goes to a review by blocks per vehicle; confirmed days are averaged into a day type.

Screen: lines list → overflow **Revisar Demanda** (`/transit/transit-line/demand-review`). Sources: `docs/integrations/prodata/` and `docs/integrations/cittati/`.

---

## The rule

A Prodata boarding gets the **vehicle** and the **time** right. The **line and direction** are what the driver left set on the validator, and are often wrong. A vehicle runs one trip at a time, so a boarding that falls in a Cittati trip of its vehicle takes **that trip's line and direction** ("GPS wins"), even when Prodata says another line — a variant included: a 308B trip keeps its 308B passengers. The boarding's **hour is never changed**.

Before nyx this ran in two outside tools: the Python extractor (`prodata_extractor/`) and `flow/pax_consolidar`, whose stages and weights are the starting point here.

---

## Flow

```
Conciliar (per operator, per day D)
    │  Prodata: boardings D 00:00 → D+1 04:00        ProdataValidationsSource
    │  Cittati: every trip of D-1, D, D+1             CittatiTripsSource.demandTrips()
    ▼
reconcile()        ← demand-review.calc.ts (pure)
    │  stage A, stage B, lines without GPS, swapped vehicle, stage C, blocks
    ▼
DemandReview (DRAFT) — result JSON: automatic counts, the day's trips, the blocks
    ▼
[review: a decision per block]  → DemandReviewDecision
    ▼
Confirmar dia: applyDecisions() → LineDemandDaily (line × direction × hour)   CONFIRMED
    ▼
Aplicar ao tipo de dia: average of the chosen confirmed days → LineService.applyDemand()
```

**Reconcile a day after it settles.** Operators fix trips in Cittati over the following days (a missed trip becomes done, a `motivo` is set): Vpar's missed trips of 17/12 dropped from 413 to 202 between the evening of the 18th and the next refresh. Read too early, a day has more leftovers and a confirmed day goes stale. Wait two or three days, or rerun and confirm again. Trip ids are stable across refreshes (checked 2026-12-19), so the decisions survive the rerun.

Only **Conciliar** reads the sources (a few seconds per day: ~2 s Cittati, ~1–4 s Prodata). The review, the confirmation and the application work on what is stored.

---

## Sources

**Operators** — `demand-operators.ts`, a fixed table (not the nyx branch): `RAPIDO` = Prodata `TP_ID 22` = Cittati "Rápido Cuiabá Transporte Urbano"; `VPAR` = 23 = "VPAR Transportes e Serviços SPE". A review stores the key. `INTEGRACAO` (19, "Integração Transporte") isn't ours: it shares the 409, so its entry has `lines: ['409']`. All its trips and boardings are read and matched, then only those lines stay in the result, the review and `LineDemandDaily`.

**Prodata** (`modules/integrations/prodata/`): valid passenger uses (`CUT_ID = 1`, `BS_ID` normal / integration / passe social) with id (`CUVP_ID`), time, vehicle, line code and the validator's direction. Dates travel as text so the server's time zone never touches them. The query and the tables: `docs/integrations/prodata/`.

**Cittati** (`CittatiTripsSource.demandTrips()`): every trip of the timetable, done or missed (omissão), with planned and actual times in minutes of its operational day, vehicle, slot (`posicao`), route name, end point and `motivo`. The BI can answer a trip twice (two `motivo`): rows are kept one per `idResumoViagem`, reasons joined.

**Trip window** (what a boarding is matched against):

| Trip | Window |
|---|---|
| Done, both actual times | actual start → actual end |
| One actual time | that side + the planned duration |
| Missed, no actual time | planned start → planned end |

**Cut trip**: per day, line, direction and route, the most frequent end point is the route's; a done trip ending at another end point used by at most 25 % of the route's trips was cut short. It still gets its boardings; the count of boardings in cut trips is shown.

**Day boundary**: a boarding belongs to the day of the trip it falls in (a boarding at 00:30 on a trip of D counts in D, hour bucket 0 — consumers read `hour % 24`). A boarding with no trip belongs to D from 03:00 of D to 03:00 of D+1. Boardings that fall in trips of D-1 or D+1 are counted as "other day" and left out.

---

## Reconciliation (`reconcile()`)

Times are minutes from midnight of D. Parameters are constants at the top of `demand-review.calc.ts`.

| Stage | Rule | Result |
|---|---|---|
| **A** | Boarding inside a **done** trip of its vehicle (overlapping windows: the trip started last) | Automatic. Different Prodata line → counted as *linha divergente* |
| **A, turning point** | In A, in the last stretch of an **outbound** trip (10 % of its duration, 1 to 5 min), when the vehicle's next trip is the same line's inbound leaving within 20 min; not on a cut trip | Counts on that inbound trip: Cittati often ends the outbound only as the inbound leaves, so the return's passengers fall inside the outbound |
| **B** | Not in A; within 20 min before / after a done trip of its vehicle; the trip whose **start** is closest wins (a terminal boarding goes to the trip leaving, not the one arriving) | Automatic |
| **Sem GPS** | Not in A/B; the boarding's line has no Cittati trip at all (F01, 032, 033, 034) | Automatic: Prodata line + validator direction, flagged `noGps` |
| **Carro trocado** | See below | Suggestion, pre-marked |
| **C** | Anything left: best candidate trip within 30 min, scored vehicle 45, line 20, direction 10, within 15 min 20 / within 30 min 15; minimum 50 | Suggestion; pre-marked at ≥ 70, or a missed trip with `motivo` `#01`–`#04` boarded on its own vehicle |

Missed trips get boardings only through suggestions: a trip that started and broke down mid-route still has real demand, and the review accepts it.

### Carro trocado (swapped vehicle)

A vehicle with boardings and no trip to explain them often ran another vehicle's trips, which Cittati keeps as missed under the planned vehicle (17/12: the 2152 ran slot 02 of the 721 planned for 2136, with no trip of its own in Cittati). `swappedVehicles()`:

- A **slot** is line + `posicao` (one per shift: `02A`, `02C`…). Its missed trips are candidates when the planned vehicle boarded nobody **on that line** during them — boarding on another line, it was elsewhere.
- Greedy over every vehicle × slot pair: the pair with most leftover boardings inside the slot's missed trips (±15 min) wins, if they are at least **5** and at least **60 %** of the vehicle's leftovers on that line during the slot's hours.
- A slot goes to one vehicle. A vehicle can take several slots (morning and afternoon), never two at the same time nor one over a trip it really did.
- The suggestion is pre-marked and carries the planned vehicle (`swapFor`): the screen shows "troca do 2136".

### Blocks

Leftovers (suggested or not) are grouped per vehicle into **blocks**: consecutive boardings no more than 10 min apart and pointing at the same suggested trip, so each block is one decision. A block carries its time span, its boardings (`[id, minute]`), the most frequent Prodata line/direction and the suggestion (its weakest confidence; pre-marked only if all its boardings are).

### Real day (2026-12-17)

| | Rápido | Vpar |
|---|---|---|
| Boardings | 34,070 | 40,897 |
| Automatic (A + B + no GPS) | 64 % | 79 % |
| + pre-marked blocks | 95 % | 98 % |
| Swapped vehicle | 7,606 boardings, 28 vehicles | 4,086 boardings, 21 vehicles |
| Blocks not pre-marked | 112 (1,603 boardings) | 61 (716 boardings) |

---

## Decisions and confirmation

A decision covers a set of boardings (by Prodata id) and is one of:

| Action | Effect |
|---|---|
| `TRIP` | The trip's line and direction. Stored with the trip id **and** its natural key (vehicle + line + direction + planned start) |
| `LINE` | A line code and direction, no trip |
| `DISCARD` | Left out of the demand |

`applyDecisions()` adds the decided boardings to the automatic counts; the later decision over a boarding wins. A `TRIP` decision finds its trip by id, then by the natural key; when neither finds it, the decision is *stale* and its boardings are pending again (the screen says how many) — nothing is lost silently.

**Rerunning a day** (e.g. after the operator set a `motivo` in Cittati) reads the sources again, replaces the result, keeps every decision and takes the day back to draft; a boarding the automatic stages now place simply stops being in a block. Saving decisions after confirming also goes back to draft.

**Confirmar dia** writes `LineDemandDaily` (one row per line × direction × hour × noGps) from the automatic counts + decisions. Boardings with no decision are left out and counted in the message. Line codes with no nyx line (E02, E03 in December 2026) are left out and listed.

---

## Applying to a day type

The person picks confirmed days and a day type (suggested from the days' weekday pattern, `suggestDayTypeCode()`). Per line, direction and hour: the sum of the chosen days' boardings **divided by the days the line ran** among them (not by the days that hour had boardings — the old import's average inflated weak hours). Written through `LineService.applyDemand()`, which replaces `metrics.demand[dayTypeCode]` of each line and keeps every other key.

The lines are those with boardings in the operator's confirmed days. On a **line shared** by both operators (A07), the other operator's confirmed boardings of the same days are added, so applying one operator never drops the other's part. A day confirmed for fewer companies than the line has registered (`LineOperator`) is averaged all the same and comes back in `incomplete`: the screen warns that the line's demand is low. A line with no boardings on the chosen days keeps its previous demand for that day type.

---

## Persistence

| Model | Holds |
|---|---|
| `DemandReview` | One per operator and day: status (`DRAFT` / `CONFIRMED`), `result` (JSON, ~600 KB: automatic counts, the day's trips, the blocks with their boardings), run and confirmation times |
| `DemandReviewDecision` | The manual decisions, by Prodata ids |
| `LineDemandDaily` | Confirmed boardings per line, day, direction and hour — the history day-type demand is averaged from |

No boarding of the automatic stages is stored one by one; they come from the sources on every run.

---

## API

`/api/transit/demand-review` — `DemandReviewController`. Reading needs line read (`Transit-line`); everything that writes needs line update.

| Endpoint | Does |
|---|---|
| `GET operators` | The operators table (`lines`: the only ones reviewed, or null) |
| `GET ?operator&from&to` | Reviews of the period (≤ 31 days): status, summary, decided / discarded / pending |
| `POST run` `{ operator, days[] }` | Reconciles the days (the screen sends one day per call to show progress) |
| `GET :id` | Result, decisions (with `stale`), decided counts |
| `PUT :id/decisions` `{ decisions[] }` | Replaces the day's decisions |
| `POST :id/confirm` | Writes `LineDemandDaily` |
| `POST apply` `{ operator, dayTypeCode, days[] }` | Average → `applyDemand` |

---

## Screen

`apps/web/src/app/transit/transit-line/demand-review/`.

- **Days** (`page.tsx`): operator, period, one row per day with status, boardings, automatic share, *linha divergente*, boardings without decision and a **Conciliado** bar (automatic + decided). **Conciliar** (`alt+g`) runs the ticked days one by one with a progress bar. **Aplicar ao tipo de dia** below.
- **Day review** (`DayReview.tsx`): per vehicle, its Cittati trips (legend: done, missed ✕, cut, extra) and its blocks. Per block: accept the suggestion, another trip of the vehicle or of the line, a line + direction, or discard; split at the widest gap. Batch: accept pre-marked, accept suggestions above a confidence. `alt+g` save, **Confirmar dia**, `alt+v` back, `alt+l` reload (both ask before dropping unsaved decisions). A block split before saving is split again on load wherever its boardings carry different decisions.

The old JSON import (`DemandImportModal`, files from `pax_consolidar`) is still in the overflow as **Importar demanda (arquivo)**; remove it once it is no longer needed.

---

## Open items

- **Swapped vehicle automatic?** If the "troca do …" suggestions keep proving right, the rule can move to the automatic stages.
- **Missed trips completed from a similar day** (same day type, line, direction and time): demand feeds planning, and a missed trip without boardings leaves a hole. The day result already counts missed and cut trips per line.
- **Cut trips checked against a similar day**: they get their boardings but may be low.
- **Blocks cut at demand valleys** (gaps large for the vehicle's own boarding rhythm) instead of a fixed 10 min.
- **Lines without GPS** take the validator's direction. The active vehicle plan (or the daily schedule, once in use) could give it from the timetable instead.
