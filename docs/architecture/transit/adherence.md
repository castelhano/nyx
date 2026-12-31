# Adherence (Aderência)

> Architecture reference for "Aderência": supply × demand per line of the plan in focus, and the cuts
> or reinforcements it suggests.
> Source: `packages/schemas/transit/goal/adherence-analysis.ts` (pure),
> `apps/api/src/modules/transit/timetabling/vehicle-plan/adherence/`,
> `apps/web/src/app/transit/vehicle-plan/[id]/adherence/`

---

## Overview

For one plan (one day type), the screen lists the lines whose supply is above the demand (**Excesso**)
or below it (**Falta**), most first. It measures; it doesn't change the plan. **Ajustar** takes the
selected lines' proposals to goal planning (`goal-planning.md`), which applies and generates them.

- **Opens on any status.** Ajustar works only on a **DRAFT**.
- **Built on the goal's context.** `GoalContextLoader` (in `goal/`) builds the same `GoalContext` the
  goal uses: lines, bands, cycles, demand and alerts.
- **Nothing is stored.** It's computed on each request. The peaks are kept in the browser (see Peaks).

---

## Measurement

Per band of a line (the goal's bands, cut also at the peak limits):

| | |
|---|---|
| Supply | The plan's **real frequency** in vehicles: cycle × departures ÷ minutes (`bandRealFleet`), fractional. It's the measure the goal's hourly summary uses, not the rounded `band.fleet` |
| Demand | The busiest hour of the band, in the busiest direction of that hour |
| Seats | Real frequency × vehicle capacity × (1 + `metrics.renewalIndex.overall` / 100) |
| Need | The continuous fleet that brings that hour to the **reference occupancy** |
| Slack | `real − max(need, service floor)` × hours, in vehicle-hours |
| Shortage | `need − real` × hours |

- **Service floor.** Each line keeps one car and a headway within `maxGap.idealMax` (60′). Supply down
  to that floor is service, not slack. A one-car line has no slack.
- **Demand.** Read from `metrics.demand` for the plan's day type. A line without demand of its own on
  that day type reads the base day type's (vacation → weekday), flagged as borrowed. The goal is
  narrower: it reads the base only when the line has no data at all on the day type.

### Intensity and peaks

| Intensity | Peak | Off-peak | Most a cut may take per band |
|---|---|---|---|
| Leve | 80% | 60% | ⅓ of the real frequency |
| Moderada (default) | 85% | 70% | half |
| Intensa | 90% | 80% | no limit |

The peaks default to 05–08 and 15–19 (`ADHERENCE_PEAK_HOURS`). The **Picos** topbar button edits them
per day type; a Saturday, for instance, has only a morning peak. They are kept in the browser
(`localStorage`, `nyx:adherence-peaks:<dayTypeCode>`), not on the server, and sent as `?peaks=5-12`.

---

## Proposals

Proposals are in **whole vehicles**. They start from the goal's fleet (`band.fleet`, the real
frequency rounded to the nearest car), because a goal lever is a whole-car change on it and can't land in between.

- **Excess.** A car at a time comes off the line running the most (the base line first). A cut is
  allowed while:
  - the occupancy stays within the reference;
  - the headway stays within the ideal;
  - each line keeps one car;
  - the cut stays within the intensity's share.

  Since the goal's fleet is rounded to the nearest car, the first car off always takes at least half
  a car off the real frequency.
- **Shortage.** Cars go onto the line running the most until the occupancy is back within the reference,
  with no per-band limit. A shortage the rounding already covers gets no reinforcement (the goal
  can't express it).

### Base line and variants

With the option on (default), a base line and its variants (`parentLineId`) are one unit:
- supplies are added;
- demand is added per hour **and direction**;
- the bands are cut at every member's limits.

A variant without demand, or without a band its cycle measures (`NO_CYCLE`), stays out of the family.
Added to it, it would bring supply without passengers, or passengers without buses. There is no trunk
inference from shared stops: the demand of a shared stretch can't be split reliably.

### Confidence and order

Confidence is the worst of two factors:

| | Alta | Média | Baixa |
|---|---|---|---|
| Size (peak frequency, rounded) | ≥ 3 | 2 | ≤ 1 |
| Data | no issue | 1 of `ASYMMETRIC`, `DRIFTED`, `NO_CYCLE`, borrowed demand | 2 or more, or `LOCKED`, `BUNDLED`, `ONE_WAY` |

- **Without a cut.** A line with slack (or shortage) that no proposal can act on is Baixa.
- **No confidence.** A line without demand or without the mode's measure has none, and sits at the end
  of the list or in the folded group.
- **What it doesn't count.**
  - The usage (gain ÷ slack) is shown but not weighed: it's the cost of whole cars.
  - `IRREGULAR` is a badge only: it's about how the goal rebuilds the line, not about the data.
- **Order.** The mode's measure × confidence weight (Alta 1.0, Média 0.7, Baixa 0.4). Baixa and
  measure-less lines are in a folded group.

---

## To the goal

**Ajustar** puts the cuts in `sessionStorage` (`adherenceCutsStorageKey`, too long for the URL) and opens:

```
/transit/vehicle-plan/:id/goal?cuts=adherence&lines=…&branches=…&maxHeadway=…&splits=…
```

- `splits` is the adherence's band limits (`adherenceSplits`). The goal cuts its bands there too
  (`vehiclePlanGoalSchema.splits`), so both screens have the **same bands**.
- The goal page analyzes on arrival and replaces its own suggestion with the cuts
  (`mapAdherenceCuts`). A reinforcement is a negative cut. Each cut carries its target fleet, and the
  goal band lands on it: the goal measures a line's fleet on its own, finer bands (a 15:30–16:00 band
  of 5 under the adherence's 15:00–16:00 of 6), so the count of cars would cut too deep. A goal band
  takes the smallest change of the adherence bands inside it.
- The goal becomes what the levers reach:
  - `FLEET_REDUCE` or `FLEET_INCREASE` when the plan's peak moves;
  - otherwise `KM_REDUCE` or `KM_INCREASE`, the share rounded down to the form's 0.5 step.
- The generation's log keeps which lines came from here (`adherenceLineIds` → `fromAdherence`), and the
  plan summary's **Detalhes** shows "Sugestão da Aderência" as their origin. Logs from before the flag are
  told by the goal's `splits`.
- A banner says the levers came from the adherence. Analyzing again goes back to the goal's own
  suggestion.

---

## Endpoint

`GET transit/vehicle-plan/:id/adherence`, with VehiclePlan read permission. Every parameter is
optional (`adherenceQuerySchema`):

| Parameter | |
|---|---|
| `mode` | `EXCESS` (default) or `SHORTAGE` |
| `intensity` | `LIGHT`, `MODERATE` (default) or `INTENSE` |
| `peaks` | `5-8,15-19` style. Missing: the default; empty: no peak |
| `branches` | Empresa ids. A line counts when it has trips of one of them |
| `families` | `false` measures every line alone |

The response carries:
- the goal's `options` (plan, lines, empresas);
- the references applied (peaks, occupancies, cut share, max headway);
- the `units`;
- `dayTypeNames`, the names of the day types a demand was borrowed from.

---

## Known limits

- The confidence doesn't know the demand's age. `metrics.demand` keeps no measurement date yet
  (`TODO.md`).
- The goal's hourly summary adds the whole plan in whole vehicles. A line losing half a car of frequency
  may not change it, even though the levers match.
