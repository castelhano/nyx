# Goal Planning

> Architecture reference for "Planejar por meta": generating a plan's supply from a fleet or km goal.
> Source: `packages/schemas/transit/goal/` (pure), `apps/api/src/modules/transit/timetabling/vehicle-plan/goal/`,
> `apps/web/src/app/transit/vehicle-plan/[id]/goal/page.tsx`

---

## Overview

The planner states a goal for a plan, and the routine suggests where to change the supply, then regenerates those lines in the plan. The suggestion favours the lines and bands where the change hurts passengers least.

| Goal | Meaning |
|---|---|
| `FLEET_REDUCE` X | No half hour of the day above (peak − X) vehicles |
| `FLEET_INCREASE` X | Up to X more vehicles, only at the peak and only where the supply is short |
| `KM_REDUCE` Y% | Y% less productive km, only in the km window, without raising the peak |
| `KM_INCREASE` Y% | Y% more productive km, only in the km window, without raising the peak |

The goal is **fleet or km, never both**. It is measured on the whole plan, or only on the selected **empresas** (branches).

The km window is one of:
- `ALL`: the whole day.
- `OFF_PEAK`: outside 05:30–08:00 and 15:30–18:00.
- `RANGE`: between two half hours.

It is a supply-generation routine, separate from the per-line generator (whose logic it reuses) and from the solver.

- **Draft only.** It writes into the plan itself, which must be a **DRAFT**, and never duplicates it. To change an active plan, duplicate it first.
- **Lines diverge from the OSO.** Every regenerated line becomes `isDrifted`. A regenerated line is a **new OSO**: only its first and last trips are kept (see Generation). Pending issues in the result are acceptable; the planner reviews them.
- **Blocks are not optimized.** Combining lines in a block is solver work. The screen has "Otimizar após a geração" (off by default), which starts the vehicle solver on the generated plan (`start: 'current'`, fleet direction).

Three steps on one screen:

1. **Goal:** the form.
2. **Suggestion:** levers per line and band. The planner can edit, drop, add or complete them, and confirm the trunks to interleave.
3. **Generation:** a job with progress.

---

## Files

```
packages/schemas/transit/
  vehicle-plan-goal.schema.ts          goal + generate body (levers, interleave)
  goal/goal-analysis.ts                context, fleet curve, km, cost, suggestion, evaluation
  goal/goal-generation.ts              generation windows, first/last trips, other-end cars,
                                       empresa/depot per block, diff adds, fragment repair
  goal/goal-trunk.ts                   trunks from registered stops, roles, interleaving, shares
  line-generator/line-generator.ts     generateRounds, assignRoundsToBlocks (shared with the modal)
  line-generator/cycle-window.ts       cycle windows per band
  settings-planning.schema.ts          vehicleCapacity per vehicle type
apps/api/.../vehicle-plan/goal/
  goal-context.loader.ts               GoalContextLoader: the plan → GoalContext (shared with the adherence)
  vehicle-plan-goal.service.ts         options, analyze, generate (loads Prisma → pure functions)
  vehicle-plan-goal-jobs.service.ts    generation job + SSE stream (in memory, one per plan)
  vehicle-plan-goal.controller.ts      transit/vehicle-plan/:id/goal/*
  *.spec.ts                            analysis, generation, trunks
```

The analysis and the generation are pure and shared: the API builds the context from the plan, and the screen re-evaluates every lever edit with the same `evaluateGoal` and `suggestGoalLevers`.

---

## Endpoints

| Endpoint | |
|---|---|
| `GET :id/goal/options` | The plan's lines (with the empresas running them) and the scope's empresas |
| `POST :id/goal/analyze` | `{ goal }` → `{ goal, context, levers[], evaluation, trunks[] }`. Writes nothing |
| `POST :id/goal/generate/start` | `{ jobId, goal, levers[], interleave[] }`. Draft only; one running job per plan |
| `SSE :id/goal/generate/stream?jobId&token` | `stage` · `line` (generated or skipped) · `write` (applyDiff progress) · `done { result }` · `error` |

The stream replays the job's events to a late subscriber. A finished job is kept for 10 minutes.

The page also opens prefilled from the adherence (`adherence.md`, "To the goal"): its cuts or reinforcements become the levers of the first analysis, and the goal becomes what they reach.

---

## Analysis

### Fleet of a line: by frequency

A line's fleet in a band is `cycle ÷ headway`, rounded to the nearest whole car (at least 1). Interlining and block count are not part of it: the line is measured in isolation, as operations see it ("7 cars at the morning peak").
- **Rounded to the nearest, not up.** Rounding up counted a car the band doesn't run (8.2 cars at 15′ on a 123′ cycle read as 9 cars at 14′). The first cut of that phantom car only made the real headway whole (15′ → 16′), and the band read as losing one car more than it did. The headway with the plan's own fleet is the real one, service minutes ÷ departures (`bandHeadway`). A changed band runs whole vehicles (`wholeFleetHeadway`).

- **Bands.** `goalSeedWindows` builds them from the line's registered cycle windows (`metrics.windows`). Cycle windows within 3′ of each other merge and the fleet follows the demand hour by hour (`seedLineWindowsByCycle`) — fixed, so the goal doesn't move with the line generator's tolerance switch, which smooths the fleet instead (`FLEET_DENSITY`). They are always split at the peak limits (`GOAL_PEAK_HOURS`), plus the km `RANGE` limits and the goal's own `splits` (`goalBandSplits`; the adherence sends its band limits there). So the plan's peak measures the same for every goal, and a band is never half inside the km window. The generation rebuilds the bands with the same splits, so a band index means the same in both.
- **Departures by rate (`bandDepartures`).** Each outbound departure counts 1, spread evenly from half the gap before it to half the gap after it. A band gets the share that falls inside it.
  - Counting the departures inside the band breaks on low-frequency lines. A 100-min headway puts 1 or 2 departures in a 3 h band depending on where the edges fall, and a half-hour band holds 1 or none. Those read back as 180 or 30 min headways (line 105).
- **Service span (`serviceFrom` / `serviceTo`).** The band clipped to the line's service span (`serviceSpan`). Rates are per minute of service, so a 19–24 h band isn't diluted after the last departure.
- **Fleet curve.** Per half hour, a line's vehicles on the road are the round trips started within the last cycle: Σ band rate × overlap minutes. In a band longer than the cycle this equals `cycle ÷ headway`. At a peak shorter than the cycle it counts the vehicles still out from the lower frequency before it.
  - Summing `cycle ÷ headway` per band overestimated the weekday plan at 215 vs 184 blocks. The window model gave 181.
  - The plan curve is the sum over lines. A line without a registered cycle uses its in-service vehicles.
  - **The goal is measured on the fractional curve.** The reference peak, the ceiling (peak ∓ amount) and the peak after are fractional, with a 0.1-car tolerance (`FLEET_TOLERANCE`, `goalPeakReached`). Rounding the peak before and after let a goal of 4 be met with 3.15 cars off (44.58 → 41.43 read as 45 → 41), or ask for almost 5. An increase never passes its ceiling and is reached within half a car of it, since cars come whole. The screen shows the peaks with one decimal; the hourly table stays in whole cars and highlights the half hours above the ceiling.
- **Empresas.** A band's fleet is split among empresas in proportion to their trips (`splitBandFleet`, largest remainder). With an empresa filter, the curve, the reference and the km count only those empresas. A shared line is always changed as a whole, with an alert about the other empresas. A line shared with an uncontrolled company (solver.md › Uncontrolled companies) is regenerated with its trips too and its part follows the same proportion, so it may get more or fewer cars: the line's card says it's shared and to check the split on the Gantt afterwards. Without a filter that company counts in the goal.
- **Km.** A band's km is its round trips × the line's round-trip km. The round-trip km is `metrics.extensionKm` per direction, else the matrix distance of the primary route. The reference km is the plan's actual productive km.

### Levers

A lever is `{ lineId, bandIndex, cut }`: `cut > 0` takes cars out of the band, `cut < 0` adds them. A changed band runs `fleet − cut` whole vehicles at an **integer headway**: `integerHeadwayCycle` moves the cycle up to the next whole headway when that costs ≤ 5 min, else down when it fits in 3 min, else up anyway. The difference goes to the terminal stands; travel times don't change. The analysis uses the same adjusted cycle (curve, headway, occupancy), so what it predicts is what the generation produces.

### Cost of a band state (`cutCost`)

The cost is the weighted mean of three components:

| Component | Weight | Measure |
|---|---|---|
| Occupancy | `demandMatch.modifier` | Busiest hour's demand ÷ supply (capacity × (1 + renewal)) |
| Headway | `maxGap.modifier` | `cycle ÷ fleet` |
| Frequency | 35 | Share of the plan's frequency lost, `1 − headway before ÷ headway after` |

Each criterion grows slowly up to its `idealMax` and 4× faster past it (`criterionCost`).

The occupancy and headway components measure the state the band is left in against absolute criteria. Alone, they let a frequent line be cut far: 15′ → 31′ still reads as a good headway against a 60′ `idealMax`, so the greedy kept cutting it before a line already at 28′. The frequency component measures the change instead. It counts the loss from the plan's headway, not from the step before, so each further cut of the same band costs more the further the band already is from the plan, and the cuts spread across lines. It is negative for a car added. The weight 35 was calibrated on a real plan: 20 still took a 15′ band to 25′, while 35 kept every band within ~1.4× its headway. Vehicle capacity comes from `settings.vehicleCapacity` (planning settings, per vehicle type: the line's preferred type, else `STANDARD`). It is the single source for this routine, the line generator and the line score.

**Trunks.** Two lines whose routes pass the same registered stops share a stretch. On the share of the trip run in a trunk (`trunkShares`), the headway and frequency components count the partner's buses, with the partner's own cuts at that step (`trunkPartners`). So a cut the partner covers costs less, and cutting both lines of a trunk costs more.
- Occupancy stays the line's own: demand isn't split by stretch.
- The maximum headway is checked on the line's own headway.

**Tiers** (`GoalLeverTier`):
- 1: has demand.
- 2: no demand. Lines without demand are a last resort, used only after the ones with demand run out, always with an alert.
- 3: occupancy above the `demandMatch` ceiling.

In reductions, a cut that leaves the band short (occupancy or headway past `idealMax`) ranks at tier 1.5. It only enters after the cuts that keep slack run out.

**Hard rules:** at least 1 vehicle per band, the maximum headway (goal field, default `maxGap.ceiling`), the maximum cut per band, and locked lines.

### Selection (`suggestGoalLevers` → `greedyCuts`)

Greedy, one car at a time, recalculated after each pick, tier by tier:

| Goal | Candidates | Score |
|---|---|---|
| `FLEET_REDUCE` | One car of a line over a run of half hours above the ceiling: the line running N cars there runs N − 1, from a cycle before the run to its end | Cost (bands weighted by hours) ÷ excess relieved |
| `KM_REDUCE` | Bands in the km window | Cost ÷ km per hour of the band |
| `FLEET_INCREASE` | Short bands (occupancy past `idealMax`, else headway past `maxGap.idealMax`) that raise the curve where the plan is at its peak; no half hour past peak + X | Most cost relieved |
| `KM_INCREASE` | Bands in the km window, short ones first; the peak can't grow | Most cost relieved per km per hour |

**A car of the line over a period.** The planner's steps: find the half hours above the ceiling, pick the line, and run it with one car less in its own terms ("the 313 runs 8 cars at the peak, now 7").
- **Where.** A vehicle is on the road for a whole cycle, so a half hour has one car of the line less only when its frequency drops over the cycle before it. A step of `FLEET_REDUCE` aims at a run of half hours above the ceiling (`excessRuns`). It covers the line's bands from a cycle before the run to its end (`lineSpans`: the window, and the core bands overlapping the run itself). The excess is measured again after each step, so the next steps aim at what is left.
- **How much (`capStep`).** It is a cap, not one car off every band. The line runs N cars in the core (its most there), so it runs N − 1: every band of the window above N − 1 comes down to it, and the bands already at or below stay. A shoulder band with more cars than the peak (308 at 5h30: 8 cars, demand 34) comes down to the cap too; it doesn't set N.
- **Profile follows the demand.** A quieter neighbor (demand at most the band's) left with more cars than the cap comes down too, so 0–5h doesn't keep 7 cars while 5h30–8h, busier, runs 6. In a km goal this only reaches bands inside the km window.
- **History.**
  - Cutting bands one by one bought a fraction of a car per band shorter than the cycle (313: 60-min bands, 123-min cycle), so the greedy cut the cheapest band deeper. The 313 ended 7 → 5 → 6 cars at 5h30 → 6h → 7h with the demand rising (134 → 177 → 204).
  - Spans of one cycle each left seams over a long excess.
  - Taking one car off every band of the span cut bands that already ran fewer, and left 7 cars at 0–5h30 against 6 at the peak.
- A plan with a long plateau needs cuts off the morning peak too. With the cap, the lines already lower off-peak keep their midday service.

The km scores are per **hour** of the band. The cost is a state the band keeps for all its hours, so a long band (08–11) isn't cheaper per km just because a car there runs more km.

**Strategy** (counts lines, not bands, since a line is regenerated whole anyway):
- `FEWEST_LINES` (default): a cut on a line already taken goes first while it stays within ideal. "Within ideal" means occupancy ≤ `idealMax` and headway ≤ 1.5× the band's original. After a reduction reaches the goal, `consolidateLines` tries to drop the lines with the fewest cars cut, covering them with within-ideal cuts on the lines already taken.
- `LEAST_IMPACT`: the plain greedy, which spreads shallow cuts.

The screen can drop a line (its cuts stop counting) and "Completar meta" (`suggestGoalLevers` with fixed levers and the dropped lines locked). Each line card shows per band:
- cars to remove or add;
- fleet before → after;
- headway, plus the trunk headway when the line has a trunk;
- occupancy;
- km;
- the split per empresa;
- cost;
- alerts.

### Line alerts

| Alert | Meaning |
|---|---|
| `NO_DEMAND` | No demand data |
| `NO_KM` | No km. Left out of km goals |
| `NO_CYCLE` | Departures in a band without a registered cycle. Not generated |
| `ONE_WAY` | 3+ hours in a row with departures in one direction only (e.g. 308B: outbound mornings, inbound afternoons, the car going back empty). Paired round trips can't rebuild it: left out of the suggestion and the generation |
| `ASYMMETRIC` | Daily outbound and inbound counts > 15% apart |
| `IRREGULAR` | Fleet by frequency differs by > 1 from the in-service vehicles |
| `LOCKED` / `BUNDLED` / `DRIFTED` | Trips in locked blocks, in groups, or already off the OSO. Generating replaces them |

---

## Generation (`VehiclePlanGoalService.generate`)

Per line with levers, skipping the lines with `NO_CYCLE`, `ONE_WAY`, no outbound and inbound route, or no trips:

1. **Windows (`goalGenerationWindows`).** An unchanged band keeps the plan's own fractional rate (`cycle × departures ÷ service minutes`). A changed band runs `fleet − cut` vehicles on the integer-headway cycle.
2. **First and last trips (`goalLineEnds`).** The new OSO keeps, at their exact minute:
   - the day's first trip, in its direction, and the day's last trip;
   - the other end's first trip, only when a car **starts** there (the line's first trip in its block), not when it is the return of a car that ran the first leg;
   - the other end's last trip, only when a car **ends** there.

   Generation runs from the first trip to the last in their own directions. These trips are exact-time anchors (±0.4 min, so the block assignment's shift never rounds to another minute). Marcos (`LineServiceRequirement`) are anchors as well.
3. **Rounds.** `generateRounds` is the rate accumulator plus the anchors pass. `trimRoundsToService` then drops legs before the first trip or after the last: a reinforcement placed for a car starting at the other end becomes its lone leg there.
4. **Cars at the other end (`fillOtherEnds`).** The other direction's legs come from the cycle, half a cycle behind, so right after the other end opens they still carry the lower frequency from before. Within a cycle of that opening, gaps longer than 1.5 headways get lone legs at the band's headway: cars pulling out there. The day's end gets the mirror (cars that recolhe there).
5. **Interleaving (`interleaveRounds`).** For each confirmed trunk, the aligner shifts its round trips so that, at the stretch's first shared stop, its passages spread evenly over the base's gaps (alternating when the frequencies match).
   - A round moves whole when none of its legs is held (first/last trip, marco). When only its first leg is held, the second can only be delayed (a longer stand), never advanced.
   - A move is at most half the gap to the next passage.
   - Past the base's first and last passages, only the nearest passage moves.
6. **Blocks.** `assignRoundsToBlocks` puts a round only on a vehicle at the end it leaves from. A round's first leg must be the opposite direction of the block's last leg, so a lone leg at the other end opens a block.
7. **Empresa and depot per block.** `assignBlockBranches` gives each block, longest first, to the empresa with room in every band it runs, following the analysis' split. `distributeDepots` spreads the blocks over the depots each empresa's blocks of the line used before.
8. **Diff (`buildGoalLineAdds`).**
   - Access and return go on each block's first and last trip.
   - Between trips: the vehicle stands where it may (stand rule, default interval type). Elsewhere it returns and leaves again, at the block's depot when the round trip fits, else at the route's home depot or the nearest one that fits.
9. **Other lines' blocks (`repairFragment`).** A block that ran a regenerated line together with others keeps the others' trips. The deadruns and intervals anchored to removed trips go. The first and last pieces left get their access and return; between pieces, the vehicle returns and leaves again when it fits, else moves in a deadrun.
10. **Write.** One `VehiclePlanService.applyDiff`:
    - trips are removed in one batch (`applyTripRemovals`), and each line's OSO drift is recomputed once at the end;
    - the adds carry access/return, deadruns, intervals, and empresa/depot per new block;
    - the plan is recalculated in the same transaction;
    - the per-line generation log records the goal.
11. **Verification.** The generated plan is measured as the analysis measures it: peak, km, and goal reached. When it falls short, the screen pre-fills what's left of the goal for a new analysis.

Trips departing at or after midnight are kept as they were (the bands end at 24 h).

### Progress

`VehiclePlanGoalJobsService` runs the generation in the background, in memory, the same `start` + `stream` pattern as the roster generator. Stages are: load, lines, fragments, write, verify.

On the weekday test plan, 29 lines take about 0.1 s and the write takes about 11 s, so `applyDiff` takes an optional progress callback (remove, add every 50 entries, recalculate).

---

## Trunks (`goal-trunk.ts`)

- **From registered stops, never the map.** The stop order gives the flow's direction; map geometry can't tell an avenue's two lanes apart. Two routes, in whatever direction labels, form a trunk when they pass at least 2 registered stops in the same order (longest common subsequence). Only routes with a stop registered between origin and destination take part: the lines the planner registered.
- **Roles (`trunkRoles`).** A regenerated line fits into a line that isn't regenerated, using its current times. When both are regenerated, the one with fewer departures fits into the other, which is generated first.
- **Planner confirmation.** The analysis returns the trunks. The screen lists those touching a regenerated line ("308 se encaixa no 308B — Term Cpa 3 → Est Alencastro"). They come unchecked: only a checked one is interleaved and counted in the cost.

---

## Calibration notes (weekday test plan)

These are the cases behind the rules above, so a later change can be checked against them:

- **Peak versus blocks.** Measured peak 175 vs 184 blocks. The gap is interlining, which is out of scope.
- **Within-ideal rule.** A fixed entry cost for a new line put −5 cars all on line 410 (occupancy 123–147%, headway 8 → 23 min). The within-ideal rule replaced it.
- **Fleet increases at the peak only.** The first version spread `FLEET_INCREASE` over 28 lines off-peak (+13% km).
- **Km scored per hour of band.** −15% off-peak for one empresa cut a 3 h band from 8 to 3 cars (125% occupancy) while short bands kept their slack. Scoring per hour of band plus the short-band tier gave the same km with no band above 90% or 60′.
- **Batch trip removal.** A whole-plan generation (2,556 trips removed) passed the 30 s transaction timeout while trips were removed one by one. Batched removal made it 12 s.
- **Rate-based departures.** Counting departures inside bands opened a 175′ gap on line 105, and the analysis suggested cutting a line that had no slack.
- **Interleaving.** 308 regenerated next to 308B: without interleaving it ran 3′ behind 308B at 05:27, 05:48 and 06:06; with it, the two alternate every 9′, as in the original plan.

### Known limits

- **Km goals land a little under target.** −15% off-peak generates about −14%: the kept first/last trips and the other-end cars add trips the analysis doesn't predict. The verification reports "não atingida", and the screen pre-fills the rest of the goal.
- **Trunk cost depends on registered stops.** Its effect follows the registered shares (today 3–30%), so it rarely changes the suggestion. Variants sharing almost the whole route (206 / 206B) need their stops registered.
- **Calibration data.** Calibrated on the weekday test plan only: not yet run on Saturday/Sunday plans or production data.
- **Out of scope:**
  - combined goals (fleet and km together);
  - block optimization (the solver);
  - keeping the current OSO's times ("desbaste": dropped, since a new generation is a new OSO).
