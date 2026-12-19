# Cycle Map — Architecture Reference

The cycle map is the cycle-time review: it turns trips actually run (GPS data) into per-direction cycle-time windows stored on each transit line record, scoped to the day type (`DayType.code`, e.g. `U`/`S`/`D`) selected when importing, and shows them against the windows the line has today so the user decides what to save.

Trip sources, picked on the start panel:

| Source | How | Status |
|---|---|---|
| Cittati BI | The user picks the operator and a period (up to 31 days; suggested: the two weeks up to yesterday, the BI having no trips of today); the API reads the trips from the Cittati Power BI (`GET /transit/transit-line/cittati/trips`) | Main source |
| CSV file | Sonda export, parsed in the browser (`csv-parser.ts`) | Kept; a Cittati file layout is for later |

Every source ends in the same `CsvData` (`groupTrips()` in `trip-data.ts`); from there the flow is the same.

---

## Flow Overview

```
Cittati BI query                 CSV upload
    │  cittatiData()  ← trip-data.ts │  parseCsv()  ← csv-parser.ts
    └──────────────┬─────────────────┘
                   ▼  RawTrip[] per line + direction (groupTrips)
                   ▼
buildHourClusters() ← cycle-utils.ts
    │  groups trips by departure hour → clusters by cycle duration (±3 min tolerance)
    │  marks outliers via IQR on each hour's cluster set
    ▼
suggestCuts()       ← cycle-utils.ts
    │  detects hour boundaries where avg cycle time shifts ≥ 5 min or 12%, whichever is larger
    ▼
[user selects day type, reviews canvas against the saved windows,
 adjusts cuts/clusters/interval, types a cycle over a window's calculated one]
    ▼
computeWindows()    ← cycle-utils.ts
    │  collapses hour clusters into time windows (from→to) using the cut boundaries
    │  each window: { from, to, minutes (weighted avg), intervalMinutes }
    ▼
POST /transit/transit-line/windows/apply
    └─ body: { dayTypeCode, updates: [{ lineId, windows: { OUTBOUND: [...], INBOUND: [...] } }] }
```

---

## Data Model Output

Windows are stored in the `metrics` JSON field of the `TransitLine` record, keyed by `dayTypeCode` first — same convention as `metrics.demand` (see `LineService.applyDemand`):

```ts
metrics: {
  windows: {
    U: { // dayTypeCode
      OUTBOUND: Array<{ from: number; to: number; minutes: number; intervalMinutes: number }>
      INBOUND:  Array<{ from: number; to: number; minutes: number; intervalMinutes: number }>
      CIRCULAR: Array<{ from: number; to: number; minutes: number; intervalMinutes: number }>
    }
    S: { ... }, D: { ... }
  }
}
```

Consumers that resolve a cycle window (schedule generator, block editor, vehicle solver) read them by the plan's day type chain (`cycleWindowsFor()` / `resolveCycleWindow()` in `packages/schemas/transit/line-generator/cycle-window.ts`): the plan's own day type, then — on a special plan (Férias/Especial) — its base day type, then `windows['U']` (dia útil), taking the first that has cycle data imported. Demand (imported by the line demand review, `line-demand.md`) follows the same chain (`lineDemandFor()`): the generator's fleet suggestion, the plan and line summaries and the line score use the base day type's demand for a line without one of its own, and the screens flag it with a badge.

`from` and `to` are hour integers (e.g. `6`–`11`). `minutes` is the weighted average cycle time across all active clusters in that window. `intervalMinutes` is a uniform headway value set by the user and applied equally to all windows of a direction. Custom intervals per window can be defined by the user in the line settings, but they will be overwritten during the next sync call.

---

## Clustering Algorithm

**Step 1 — Group by departure hour**
Each trip belongs to the hour of its `Actual Departure` timestamp.

**Step 2 — Cluster by cycle duration**
Within each hour, trips are sorted by `cycleMinutes` and merged into clusters whenever consecutive values fall within ±`CLUSTER_TOLERANCE` (3 min). The cluster center is the most frequent value in the group.

**Step 3 — Outlier detection**
IQR is computed over all individual trip values in active (non-disabled) clusters. Clusters whose center falls outside `[Q1 − 1.5×IQR, Q3 + 1.5×IQR]` are flagged as outliers and excluded from window averages. Hours with fewer than 4 trips skip outlier detection.

---

## Window Computation

`suggestCuts()` walks the hours in order against a rolling `anchor` — the raw average of the hour that opened the current candidate window. It proposes a cut between hour `h` and `h+1` when:

```
|avg(h+1) - anchor| >= max(5, anchor × 0.12)      ← isRelevantChange()
```

and resets `anchor` to `avg(h+1)` whenever that fires. The rule is the one used in the manual cycle review of 2026-12-15 (a new window only for a change of at least 5 min or 12%, whichever is larger), and the same `isRelevantChange()` flags a window that moved away from the saved cycle (see Comparison). Comparing against the anchor instead of just the previous hour means gradual drift spread over several hours (each individual step under the threshold) still trips it once the cumulative change from the window's start crosses it, instead of hiding inside small hour-to-hour steps.

Cuts divide the active hour range into windows. Each window's `minutes` value is the weighted average of all non-outlier, non-disabled cluster centers within that window, weighted by trip count (or tilted by percentile rank — see Methodology selector below).

---

## Default Intervals

When no previously saved data exists for a direction, the interval defaults are defined at the top of `page.tsx`:

```ts
const DEFAULT_INTERVAL: Record<Direction, number> = {
  OUTBOUND: 1,
  INBOUND:  10,
  CIRCULAR: 5,
}
```

On reload, if the line already has saved windows for the selected day type, the interval from `windows[dayTypeCode][dir][0].intervalMinutes` is restored instead of the default (all windows for a direction always share the same interval value). Switching the day type selector reloads this default for the newly selected day type.

---

## Interactive Canvas

`CycleMapCanvas.tsx` renders an HTML canvas (engine: `cycle-engine.ts`) showing one dot per cluster per hour. The x-axis is the hour of day; the y-axis is the cycle duration in minutes. Dots are coloured by state:

| State | Colour |
|-------|--------|
| Normal | Blue |
| Outlier | Red |
| Disabled | Gray |
| Has edited trips | Orange ring |

Users can click a dot to toggle outlier/disabled state. Vertical cut lines are draggable. Changes feed back into `dirStates` in the page via `onCutsChange` / `onHourClustersChange` callbacks.

### Comparison with the saved windows

With **Mostrar atual** on (default), the line's saved windows for the reference day type (`dayTypeCodes[0]`; dia útil's when it has none, as plans fall back too) are drawn behind the proposal as a gray dotted line, each with its minutes at its start. They keep their own bounds, so a moved cut is visible as well as a changed cycle. Each proposed window's pill shows its cycle and the difference to the saved cycle over the same hours (`savedMinutesFor()`: the saved windows it overlaps, weighted by overlap), e.g. `52' +4`; the difference turns orange when it passes `isRelevantChange()`.

### Typed cycle per window

Clicking a pill opens an editor with the calculated value, the saved one and a field to type the cycle to use. A typed value replaces the calculated one in the drawing and in what is saved (`computeWindows(..., overrides)`), and its pill gets an amber frame; **Voltar ao calculado** drops it. Typed values live in `DirState.overrides`, keyed by the window's bounds (`windowKey()`): moving a cut or a 30min sub-cut drops the values of windows that no longer exist (`keepLiveOverrides()`), clearing the cuts (`alt+x`) or reloading the line (`alt+l`) drops all of them. *Salvar todos* recomputes the other lines headlessly, so only the line on screen carries typed values.

---

## Page Mechanics

- **Day type selector**: a `MultiSelect` (`components/ui/multi-select.tsx`) fed from `/transit/day-type`, defaults to `[firstDayType]` on mount. `dayTypeCodes[0]` is the "reference" day type — changing the selection reloads the current line's `dirStates` against *that* day type's previously saved windows (if any) and compares against them; the rest of the selected codes are only extra save targets, they don't affect what gets loaded into the canvas. On new data, `suggestDayTypeCode()` (`cycle-utils.ts`) matches every day of the data against each day type's own `pattern.days` and picks the type most days fall under, collapsing the selection back down to that single guess (new data always narrows back to one reference day type; it doesn't inherit whatever N-day selection was active before). The day filter then keeps only that type's days; holidays can be unticked there. Day types with no `pattern` (e.g. "Especial"/"Férias") can never be suggested this way; the selection falls back to whatever was selected before when no day matches. Save actions are disabled while `dayTypeCodes` is empty.
- **Methodology selector** ("Media" / "Media alta" / "Media baixa" — `Methodology` values `linear`/`longer`/`shorter`): chooses how active cluster centers are averaged into a window's `minutes`. `linear` ("Media") is the plain trip-count-weighted mean; `longer`/`shorter` ("Media alta"/"Media baixa") additionally tilt each cluster's weight by its percentile rank within the window's minutes distribution, by cumulative trip-count share — see `weightedAverage()` in `cycle-utils.ts`. Defaults to `longer`. Behaves like `includeEdited`: a page-level toggle, not part of `DirState`, not persisted per line/day type, and applied uniformly to every line in `handleSaveAll`'s headless recompute branch.
- **Single save** (`handleSave`): computes windows once from current `dirStates`, then POSTs to `windows/apply` once per selected `dayTypeCodes[i]` (same computed windows, applied to every selected day type) before advancing to the next line. Any single request failing aborts the save with a toast naming the offending day type; earlier requests in the loop have already landed.
- **Save all** (`handleSaveAll`): iterates every line in the CSV. The currently displayed line uses `dirStates` directly. All other lines are reprocessed headlessly (cluster → suggest cuts → compute windows) without user interaction, using their previously saved interval (read from `dayTypeCodes[0]`'s saved windows) or `DEFAULT_INTERVAL` as fallback. Per line, one `windows/apply` request fires per selected day type; the line only counts as "saved" in the result modal if every one of those requests succeeded, otherwise its error row lists which day type(s) failed.
- **Day filter** (`DayFilter.tsx`): the data's days as month calendars, colored by day type. A click toggles a day, a weekday header toggles that weekday across the period; only the ticked days feed the canvas. Picking day types re-ticks their days, dropping manual changes.
- **Unmatched lines** (`LineMatchModal.tsx`, `line-match.ts`): source line codes are matched to nyx lines as-is, then with leading zeros stripped on both sides. Codes still unmatched open a modal starting on the closest guess; each can point to any line or be cleared, which skips it in this review.
- **Include edited toggle**: rebuilds `hourClusters` for the current line with or without trips flagged as edited in the source system.
- **Encoding**: CSV is read as `latin1` to handle accented characters from Brazilian operations exports.
- **Nova consulta** (topbar overflow): back to the start panel, to pick another source, operator or period.
- **Shortcuts**: `alt+g` save the line and go to the next one, `alt+j` next line, `alt+;` drop the line from this review, `alt+x` clear its cuts, `alt+l` reload it as freshly opened (hidden), `alt+v` back to the lines.

### Partial metrics update

The save payload sends only `{ dayTypeCode, updates: [{ lineId, windows }] }` to the dedicated `windows/apply` endpoint — not a generic PATCH to `metrics`. The backend (`LineService.applyWindows`) reads the current record and merges the incoming windows into `metrics.windows[dayTypeCode]` only, leaving every other key inside `metrics` (`extensionKm`, `demand`, `renewalIndex`, and windows for every other day type) untouched, regardless of how stale the frontend's cached line data is. This mirrors `LineService.applyDemand`.

---

## Cittati BI source

**API:** `CittatiTripsSource` (`apps/api/src/modules/integrations/cittati/`), over `CittatiBiService`, the client of the report's query endpoint (access, query format and data quirks: `docs/integrations/cittati/README.md`). Credentials stay in `apps/api/.env` (`CITTATI_BI_*`); the BI has no CORS, so the browser never calls it.

| Endpoint | Returns |
|---|---|
| `GET /transit/transit-line/cittati/companies` | Operator names in the BI (`nomeEmpresa`) |
| `GET /transit/transit-line/cittati/trips?company&from&to` | Trips done, `from`–`to` (YYYY-MM-DD, both included, up to 31 days), one query paged by the BI's restart token |

Read from `FT_ViagensBI`, filtered on `nomeEmpresa` and `viagemRealizada = 'Sim'`, by `Data` (the operational day):

| Field | From |
|---|---|
| `day` | `Data_Sem_Hora` (operational day: trips after midnight belong to the day before) |
| `line` | `numeroLinha`, as is (nyx keeps the same codes: `031`, `A06`, `206B`) |
| `direction` | `Sentido`: `IDA` → OUTBOUND, `VOLTA` → INBOUND |
| `departure` | `realizadoTP`, read as local time (wall clock written as UTC) |
| `minutes` | `realizadoTS − realizadoTP`, rounded; trips without both, or with `problemaHardware = 1`, are left out |
| `vehicle` / `driver` | `prefixo` / `matriculaMotorista` (registration number, not the name) |
| `startPoint` / `endPoint` / `reason` | `nomePontoTP` / `nomePontoTS` / `motivo` |

**Which trips count** (`cittatiData()` in `trip-data.ts`, in the browser so a Cittati file layout can reuse it): only the line's usual itinerary, by line and direction. Per (day, line, direction) the most frequent start point and the most frequent end point are the pattern; a trip with any other is left out:

- a trip the operator cut short: in Cittati the only edit is moving its start/end point (e.g. to the last stop served), and it then carries a much shorter cycle;
- on a line with several routes (today only A02, which will become three lines), every route but the most common one. Averaging the routes would give a cycle that fits none of them; this way at least the main route comes out right.

Grouping by day, not only by line and direction, absorbs a terminal renamed in Cittati mid-period (A07 in 2026-11). A tie for the most frequent point (few trips that day) leaves that end unchecked. Trips with a `motivo` are left out too. The page shows how many trips were left out and why. There is no minimum cycle: short feeder lines have real cycles of 7–14 min.

**Not covered yet**

- **Circular lines.** Cittati has only `IDA`/`VOLTA` and nyx has no circular line today. If one appears, decide how its trips map (e.g. outbound + return as one cycle) before reviewing it with this source.
- **Data before 2026-12.** November was the tracking roll-out; the period is the user's choice, the start panel doesn't block it.

---

## CSV Layouts

The parser is intentionally kept as a single function in `csv-parser.ts`. Adding support for a new source system means either:

1. **Extending the same file** with a layout-detection heuristic (inspect headers, pick a parser variant), or
2. **Adding a new `parse<System>Csv()` function** in the same file and selecting it at call-site based on user selection or auto-detection.

### Supported Layouts

#### Sonda (m2m-frota)

**File:** `apps/web/src/app/transit/transit-line/cycle-map/csv-parser.ts`

| Column | Field mapped |
|--------|-------------|
| `Data` | `date` |
| `Trajeto` | line code + direction |
| `Veiculo Real` | `vehicle` |
| `Motorista` | `driver` |
| `Partida Real` | `departureTime` / `departureHour` |
| `Tempo Viagem` | `cycleMinutes` (HH:MM[:SS], rounds up at ≥30 s) |
| `Status da Viagem` | filter — only `"1"` (completed) trips are imported |
| `Viagem Editada` | `edited` — `"Sim"` flags the trip as manually adjusted |

**Direction mapping** (from `Trajeto` field):

| Trajeto contains | Direction |
|-----------------|-----------|
| `IDA` | `OUTBOUND` |
| `VOLTA` | `INBOUND` |
| `UNICO` / `ÚNICO` / `CIRCULAR` | `CIRCULAR` |

**Line code** is extracted as the prefix before the first ` - ` in the `Trajeto` value (e.g. `"001 - IDA"` → `"001"`).

**Delimiter** is auto-detected: whichever of `;` or `,` appears more often in the first row wins.
