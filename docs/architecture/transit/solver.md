# Vehicle Plan Solver

> Architecture reference for the vehicle scheduling optimizer.
> Source: `apps/api/src/modules/transit/timetabling/vehicle-solver/`

---

## Overview

The solver distributes **every trip of a `VehiclePlan`** (all its lines) into vehicle blocks and decides, for each block, its **operator** (`branchId`), **depot** and **vehicle type**. It mirrors the crew solver (`crew-solver/`):

- runs in **worker threads**, streams progress over **SSE**;
- **two starting points** (`start`): the plan's current blocks (**current**, the default — refine them) or a construction by line (**scratch** — after a settings change, or to get away from the current structure; it can stop after any of its stages, `stopAfter`); from there a continuous improvement (simulated annealing) runs until stopped, out of time or without improvement. "Melhorias" count from the starting point;
- **the fleet comes first**: no criterion pays for a vehicle — a line change, an operator share or a preferred type only decide among proposals of the same fleet;
- **several searches side by side**: a generation runs `max(1, min(general.solverMaxSearches, cpus − 1))` workers from different seeds, all from the same starting point, and keeps the best proposal of them all;
- **the generation belongs to the plan**, not to the screen: it keeps running when the modal closes, the plan screen picks it up again, and the topbar lists it (background generations);
- **the solver optimizes what the screen shows**: proposals are scored by the same `PlanScoreState` that `VehiclePlanService.recalculate()` uses, over blocks materialized exactly as they will be persisted — the score of a proposal is the score the plan gets once applied.

Only a **DRAFT** plan can be optimized (to change an active plan, duplicate it and optimize the copy), and only by a user with access to **every operator of the plan's Scope** (or an admin).

---

## Files

```
vehicle-solver/
  vehicle-solver.types.ts            params, proposal, summary, worker messages
  vehicle-solver.input.ts            Prisma → pure input (+ the plan as it is, summarized)
  vehicle-solver.calc.ts             model: hard rules, materialization, capacity, construction, summaries
  vehicle-solver.cover.ts            the construction's chains by stage — minimum-cost cover
  vehicle-solver.improve.ts          VehicleImprover — simulated annealing over PlanScoreState
  vehicle-solver.worker.ts           construction + improvement in 50 ms slices, emits proposals/progress
  vehicle-solver.service.ts          jobs (one per plan), stream, apply
  vehicle-solver.controller.ts       transit/vehicle-plan/:id/solver/*
  vehicle-solver-jobs.controller.ts  transit/vehicle-solver/jobs (topbar)
vehicle-plan/scoring/
  block-aggregate.ts                 BlockAggregate from persisted-shaped rows
  plan-scoring.calc.ts               PlanScoreState (incremental), scoreFromAggregates
```

Bench (nothing is written): `pnpm vehicle:solver-bench <vehiclePlanId> [seconds] [seed] [--scratch] (start from the construction) [--stop-after=line|family|terminal|complete] [--trace] [--cycle=s] [--settings=json] [--same-km=km] [--json]` — prints each construction stage (vehicles, line transfers), then the plan, the starting point and the improved proposal side by side (each criterion's loss, line transfers, single-line vehicles, fleet ÷ PVR, short displacements) and checks the proposal (every trip once, hard rules, capacity, no modeling issues); `--json` ends with one machine-readable line to compare runs.

---

## Settings

Planning settings (`transit.planning`) are per **transit Scope**, falling back to global. A plan may carry its own **full copy** in `VehiclePlan.settings` (validated by `planningSettingsSchema`):

```
VehiclePlan.settings ?? Settings(transit.planning, Scope) ?? global
```

| Endpoint | Effect |
|---|---|
| `GET :id/settings` | `{ settings, isCustom, inherited }` |
| `POST :id/settings/customize` | copies the effective settings into the plan, recalculates |
| `PUT :id/settings` | saves the plan's copy, recalculates |
| `DELETE :id/settings` | back to inheriting, recalculates |

---

## Data the solver reads

| Data | Where | Use |
|---|---|---|
| Operators and shares | `ScopeOperator.share` (sum ≤ 100) | `operatorShareFleet` / `operatorShareKm` criteria |
| Depot operators and capacity | `TransitLocality.depot` — `{ operators: branchId[], capacity: [{ vehicleType \| null, max }] }` | which operators may use a depot; physical limits (total and per type), counting locked blocks |
| Line vehicle types | `TransitLine.vehicleTypes` — `{ allowed: VehicleType[], preferred }` | `allowed` is a hard rule (empty = any); `preferred` scores |
| Trip required type | `TransitTrip.requiredVehicleType` | hard rule, overrides the line |
| Stand points | `RouteLocality.allowsVehicleStand` ("Permite parada (carro)" on the route's point, default off) | where a vehicle may wait longer than `maxNoStandWaitMinutes`, its crew with it |
| Leave points | `RouteLocality.allowsMealBreak` ("Refeição / deixar carro") on a stand point, and every depot | where the crew may leave the vehicle — the only places an interval goes |
| Default interval type | general `defaultIntervalTypeId` | its `minMinutes` (else 120): a wait this long or longer is an interval where the vehicle may be left, else it goes back to the depot |
| Matrix | `TravelTimeMatrix` (minutes = round(base × speedRatio), as the plan editor) | deadruns, reachability |
| Same place | general `sameLocalityMaxKm` (default 0.3; 0 turns it off) | two localities this close by the matrix are one place — e.g. two platforms of a terminal |
| Line cycle | `TransitLine.metrics.windows` (day type, else U; the trip's direction) | the turnaround after a trip, when shorter than `minLayoverMinutes` |
| Line family | `TransitLine.parentLineId` | the construction's `family` stage (a line, its children, siblings) |
| Line change | `RouteLocality.allowsLineChange` at the arriving trip's destination | a vehicle goes on as another line from that same place only through the depot |
| Trip groups | `bundleId` on `TransitTrip`, `BlockDeadrun`, `BlockInterval` | members sharing it are one fixed unit (see Trip groups) |

`TransitRoute.homeDepot` is not used by the solver (only by the schedule generator).

---

## Model

A block = its trips + operator + depot + vehicle type, always held **materialized**: the deadruns and intervals it would be persisted with.

### Hard rules

| Rule | Description |
|---|---|
| Chaining | same locality: `cur.dep − prev.arr ≥ layover` — or ≥ 0 when the plan already has those two trips back to back (start current); another locality of the same place (within `sameLocalityMaxKm`): `cur.dep − prev.arr ≥ max(layover, matrix minutes)`, no displacement; elsewhere: `cur.dep ≥ prev.arr + 2 + matrix(prev.dest → cur.origin)` — the displacement leaves a minute after the arrival and gets there a minute before the departure (`DEADRUN_GAP` at each end). `layover` = `minLayoverMinutes`, or the turnaround the line's cycle registers after the trip when shorter (`turnaround`: its cycle window's interval, the trip's own direction only — e.g. 1 min downtown where the timetable turns the vehicle right around; a line without a cycle keeps `minLayoverMinutes`), and at least the line's own turnaround when the OSO load or Redistribuir keep it (`layoverAfter`). Measured on plan 0565dec1: the cycle's turnaround as the layover both ways (10 min at the terminal) took 193 vehicles and ~900 line transfers against 179 — so it only ever lowers the minimum |
| Line change | going on as another line where the arriving route doesn't allow it (`allowsLineChange` off) only through the depot when the next trip starts at the same place (the same locality, or another within `sameLocalityMaxKm` — still a line change); when it starts elsewhere the vehicle leaves empty through a DISPLACEMENT anyway and the line change goes through — e.g. a retorno reservado trip ending downtown and the vehicle going on as another line from a terminal |
| Depot reach | depot → first trip and last trip → depot exist in the matrix |
| Vehicle type | one type accepted by every trip (required type, else the line's allowed) |
| Depot × operator | the block's operator is in the depot's `operators` (or the list is empty) |
| Capacity | blocks per depot, total and per type ≤ `max` |
| Span | a block never spans beyond `maxBlockDurationMinutes` (planning setting, optional — off by default: the crew's limits are the crew settings'; on, for a depot window or a vehicle's range) — the construction cuts its chains there, and every improvement move is checked on its new blocks (`VehicleImprover.stage`) |
| Stand | a wait longer than `maxNoStandWaitMinutes` (planning setting, default 10; never below the link's own layover — `minLayoverMinutes` or the line's turnaround) stays only where the vehicle may stand — the arriving trip's destination point or the next trip's origin point; elsewhere it goes back to the block's depot and out again, and with no time for that round trip the trips can't follow each other |
| Leave | a wait of the default interval type's min or more stays as an interval only where the crew may leave the vehicle (leave points, at either end); on any other stand point it goes back to the depot and out again — with no time for that round trip it stays, its crew with it, without an interval |
| Locked | `VehicleBlock.constraints.locked` blocks always stay as they are |
| Uncontrolled company | blocks of an operator with `ScopeOperator.isControlled` off always stay as they are and, unlike locked ones, are not in the input at all: no trip, fleet, km, score or depot occupation, and no block is given to that operator (see Uncontrolled companies) |
| Trip group | a group's members stay together, back to back, in one block — nothing between them (see Trip groups) |

The plan screen's issues (`validateBlock`, packages/schemas/transit/block-validation.ts) flag three of these rules on the persisted blocks, so what the solver would break shows before optimizing: **DEADRUN_TOO_SHORT** — a deadrun faster than the matrix (rounded as the plan editor builds deadruns, `Math.round` — the solver's own matrix minutes too) — and **STAND_NOT_ALLOWED** — a wait longer than `maxNoStandWaitMinutes` (never below `minLayoverMinutes`) where no route lets the vehicle stand — and **STAND_UNATTENDED** — a wait (an interval over it or not) that should have gone to the depot by the Leave rule and had time to. The line schedule generator, the goal generation and "Finalizar Plano" (q+w+g) decide by the same function (`standDecision`). The minimum layover is not flagged: same-place links below it are often on purpose (a trip running on as another line), and starting from the current plan keeps them. **LOCATION_JUMP** takes the same-place rule (`samePlace`): going on from one platform to the other of the same place needs no deadrun — the plan's recalculation and the daily operation check it alike.

### Materialization

Same conventions as the import's normalization (1 min between a trip and its deadrun):

```
ACCESS        depot → first.origin      arrives first.dep − 1
between trips wait > maxNoStandWaitMinutes and neither point allows standing:
              or it reaches the default interval's min, neither point allows leaving it and it fits:
                RETURN prev.dest → depot (prev.arr + 1), ACCESS depot → cur.origin (arrives cur.dep − 1)
              otherwise, when not the same place, a DISPLACEMENT — right away (waits at cur.origin), or
                at the end, right before cur, when only the arrival allows standing (waits at
                prev.dest — however short the wait) — and an interval over the stop when it reaches
                the threshold, where the vehicle may be left. Through a displacement the wait counts the minute between it and the
                trip waiting on it, as the plan's check measures it (STAND_NOT_ALLOWED)
RETURN        last.dest → depot          leaves last.arr + 1
```

The vehicle type is chosen among the accepted ones: the one most of the block's trips prefer, then `STANDARD`, then the enum order — the first that fits the depot's capacity.

### Trip groups

A trip group ("grupo de viagens", `bundleId` — a shared uuid, no table) is a set of trips, plus the deadruns and intervals grouped with them, that must run back to back on one vehicle and one driver, e.g. four F01 trips 02:00–06:00, or a whole block with its ACCESS and RETURN. Members are explicit: whatever carries the id belongs to the group, edges included. Unlike a locked block, the rest of the vehicle stays free: the solver may put other trips before and after the group, never between its members.

- **Unit** — `bundleUnits` (`vehicle-solver.input.ts`) turns each group into one `SolverTrip` from its first departure to its last arrival (`SolverTrip.bundle`); every move handles it as a single trip, so no move can split it. `expand()` gives its trips back for the aggregate, the issues check and the proposal.
- **Rows kept as they are** — the group's deadruns and intervals (plus whatever sits between its first departure and last arrival, for groups made before deadruns/intervals could be members) are copied from the block that holds the whole group (`bundle.rows`), intervals with their own type, all keeping the group id. A group not yet together gets only the displacements its trips need. Nothing else is placed inside, and the stand rule doesn't apply there — what's inside is the user's.
- **Own ACCESS / RETURN** — a group holding its ACCESS (`bundle.fromDepot`) can only start a block, and one holding its RETURN (`bundle.toDepot`) only end one (`canFollow`); the block must be at that deadrun's depot, which then replaces the ACCESS / RETURN the block would get (`materialize`).
- **Vehicle type** — the intersection of its trips' accepted types; none is an error.
- **Locked blocks** — a group partly inside a locked block is an error (lock or unlock the whole group).

Groups are created and removed on the Gantt (see `gantt-interaction.md`); `applyDiff` checks a new group once (`trip-bundle.utils.ts`): at least one trip and two members on the same vehicle with nothing else between them, within `maxBlockDurationMinutes` (when set) and the crew `maxContinuousDrivingMinutes`, with a common vehicle type. Later edits that break it only flag `BUNDLE_BROKEN` on the block. Removing any trip of a group dissolves the whole group; removing a deadrun or interval only takes it out. Moving a group's trips always takes its deadruns and intervals along; "Reduzir trocas de carro" never cuts a group nor drops one of its members at the junction. Duplicating a plan gives each group a new id.

---

## Uncontrolled companies

A company that runs part of a shared line but isn't ours (`ScopeOperator.isControlled = false`): the line is planned as a whole, then a vehicle is handed over by setting its company. `timetabling/controlled-operators.ts` is the one place that tells them apart.

- **Out**: both solvers, the crew plans (board, coverage, vehicle swaps — a piece on such a vehicle is stale) the plan's own score, fleet and km (`recalculate()`), the plan summary and comparison screens, the daily operation (`materializeDay` doesn't copy their vehicles) and both DOP views. On a shared line the summary screens take our part of the demand, by supply, and DOP our part of its trips, km and fleet.
- **In**: the Gantt, the OSO and the line's figures (`VehiclePlanLine.summary`: headway, gap, supply), since the passenger sees one service.
- **One line per vehicle**: more than one flags `UNCONTROLLED_MIXED`.
- **Line tools**: "Recriar viagens" keeps their vehicles and places only the departures they don't run; Redistribuir leaves them out.
- No share: the shares split the fleet of the controlled ones.

Goal planning regenerates a shared line whole, theirs included, and only warns about it (goal-planning.md). The schedule generator still counts them.

## Score

`PlanScoreState` (`plan-scoring.calc.ts`) — an incremental sum over block aggregates (`add` / `remove`), shared by `recalculate()` and the solver:

- **every active criterion enters once with its weight**, over the whole plan — none is a mean of per-block values (a per-block deadrun ratio, `deadrunRatio`, was dropped: at the same total km it rewarded spreading the deadruns over the vehicles; the total is `totalKm`'s);
- plan criteria: `lineTransfer` (line transfers per 100 trips over the whole plan — every transfer costs the same, however many its block already has), `preferredVehicleType` (% of preferred-type trips running in another type), `preferredDepot` (% of the trips of routes with a home depot — `TransitRoute.homeDepotId` — running in a block of another depot; construction also places a block in its routes' depot first, then the least deadrun km), `operatorShareFleet` / `operatorShareKm` (largest gap, in p.p., between an operator's part and its share normalized over the operators with a share — only with 2+ such operators; the fleet one against the closest split in whole vehicles, so a rounding gap never pays for an extra vehicle; the km one over productive km, so deadrun km can't buy a closer split), anchored `totalKm` and `fleetUsage`;
- `score = round(weighted average × 9999)`;
- the solver optimizes the **raw** average: past floor/ceiling a criterion keeps falling with its band's slope, down to −1 — getting closer to the ceiling still counts, but a criterion no solution can meet doesn't outweigh the rest. The other side of it: a plan past −1 on a criterion no longer sees it. With `lineTransfer`, a ceiling of 2 per 100 trips left a weekday construction (≈ 6) at −1 and the search ended with ~670 transfers — the ceiling must stay above what a construction reaches.

**Tiebreak** (`compareTie`) — no criterion and no setting: it only decides between solutions of the same fleet and score, so it never pays for a vehicle, a km or any criterion. Each stop at a terminal or stand point (intervals included) counts its wait past `minLayoverMinutes`; time in the depot, deadruns and the inside of a trip group don't count. Two levels:

1. **less time standing still out of the depot** (`WorkBlock.idle`, Σ of the waits) — a vehicle running a line straight through while another goes back to the depot between its pieces, rather than both waiting at the terminal (line 204 of plan 0565dec1, where no point allows standing);
2. **the waiting most gathered** (`WorkBlock.concentration`, Σ of the waits squared) — with the same minutes, one vehicle running straight through and another with one long gap beats two with medium gaps (line 105: one interval of 397' rather than 105' + 247' + 104'). Short waits barely count (10 min → 25, against 157 609 for 397').

The search walks a tie its way: a move that ties the score is taken only when it doesn't worsen the tiebreak (`VehicleImprover`). Measured on plan 0565dec1 (120 s, 3 seeds): line 105 compact in every seed and the raw score better in every one. Not shown on the screen.

The block's duration is no criterion: balancing it is a matter of the vehicles' rotation in the daily operation, not of the plan; its longest span is a hard rule when `maxBlockDurationMinutes` is set (off by default).

The **direction** param reweights the copy the search optimizes (`fleet`: `anchored.fleetUsage.weight × 2`; `km`: `anchored.totalKm.weight × 2`); proposals are always reported with the plan's own settings. Since the fleet comes first anyway, `fleet` changes no decision.

---

## Construction

1. **Chains** — `coverChains` (`vehicle-solver.cover.ts`), in stages; `stopAfter` (start scratch) stops after any of them and nothing is searched:

| Stage | What it does |
|---|---|
| `line` | each line on its own: every link within the span, covered |
| `family` | the line's chains join end to start when the lines meet in a family (`parentLineId`: parent, children, siblings) |
| `terminal` | chains of any lines join end to start at the same place (same locality or within `sameLocalityMaxKm`) |
| `complete` | every trip at once: links of the same line (the closest 30 of each trip) and line changes within 90 min (the cheapest 10); the pieces the span cuts off then join other chains end to start. Doesn't use the stages before it — the construction the search starts from |

   Each stage is a **minimum-cost cover** (`minCostCover`: successive shortest paths with potentials on the bipartite flow network): a chain more costs 1 000 000, a link its wait plus its displacement (+10 when there is one), a line change 1 500 on top — above any wait, far below a vehicle: a line change goes in only when it saves one. Links are checked two by two (`canFollow`, a common vehicle type, a common operator when `restrictToBranchLines`; a link through the depot only counts the depots of the operators that run its lines, `depotsForTrips`); the whole chain is then cut where it outgrows the span or loses its common type or operator (`fit`).

   Why `complete`: joining whole chains end to start stays far above a planner (measured on dev plans: 211 / 118 / 73 vehicles on weekday / Saturday / Sunday against 184 / 99 / 67) — a planner saves vehicles by cutting in the middle of the day, one line in the morning and another in the afternoon. The `complete` cover reaches 187 / 101 / 66 in 1.7 / 0.5 / 0.3 s (each round's Dijkstra stops as soon as it settles the sink).
2. **Placement** — most restricted chains first (fewest types), then the longest: for each operator, the best depot × type that fits the capacity; the operator furthest below its share target wins (with shares), else the least deadrun km. A chain no depot can take is split in halves; one that can't be placed at all is an error ("Nenhuma garagem atende…").

With `start: current` the first proposal is the plan's blocks instead (`seedBlocks`): each one split where a link breaks a rule — the trips the plan already runs back to back at the same place stay linked below the minimum layover (`keptLinks`, e.g. a trip that runs on as another line) —, kept in its depot when that still holds, else placed again; trips no block has (added since) are covered (`complete`) and placed as above. Each broken link costs a vehicle (the only way the fleet grows: a link that breaks a hard rule) and is reported (`start.brokenLinks`, "F01 16:20 → 309 16:44") — fix them or generate from scratch. Falls back to the construction (`start.fallback`) when the plan has no blocks to rebuild or one of them can't be placed anywhere.

**Loading an OSO into a plan** ("Recriar viagens" in the OSO modal) uses the `line` stage too: `POST vehicle-plan/:id/solver/line-blocks` (`proposeLineBlocks`) takes the line's departures not saved yet (arrivals already worked out by the screen), treats the plan's blocks without that line as fixed (the depots' occupation) and returns the blocks as the construction places them — the fewest vehicles, a one-way line going back empty (DISPLACEMENT) when that saves one, with depot, empresa, type, access / return and intervals (of the default interval type). Nothing is written: the screen stages them as pending changes (the new block's `newBlock` carries depot / empresa / type to the save; `line-blocks.ts` on the screen). Line 390 (one way per peak) on plan 0565dec1: 19 → 10 blocks.

**Redistribuir** (a line's own trips, again) goes the same way, each trip at its registered cycle (else its current duration), with two more inputs per trip: `minLayover` — the line's turnaround after it (its cycle window's interval; "Manter intervalo" off: the plan's `minLayoverMinutes` only) — and `maxShrink` — the margin of its direction, 0 for a trip covering a service requirement. A link may pull the previous trip's arrival in up to its shrink (`shrinkFor`), 100 a minute; a link through an empty return costs 2 000 more: with the same vehicles, waiting comes first, then a cycle "apertado", then going back empty. A trip has one next trip, so it's pulled in once at most (`pullIn`, after `fit`). The arrivals pulled in come back in `arrivals`. Plan 0565dec1, margin 5 min: line 203 5 → 3 blocks, 251 4 → 3 (8 empty returns replaced by shrunk cycles).

Measured on the dev plans (weekday / Saturday / Sunday, 120 s, from scratch, three seeds): 183–184 / 100 / 65 vehicles against the planner's 184 / 99 / 67, with 54–57 / 29–30 / 11 line transfers against 70 / 23 / 4 — the planner's plans run some vehicles past the block span and stand where the stand rule doesn't allow, which the solver never does.

---

## Improvement (`VehicleImprover`)

| Move | Description |
|---|---|
| relocate | a trip goes to another block (partner found by scanning for a free slot) |
| swap | two blocks exchange a trip |
| tail | two blocks exchange everything after a point in time (only the two new links checked) — the point may follow a's last trip: a just takes b's tail |
| merge | two blocks one after the other in time become one |
| depot | a block moves to another depot of its operator |
| operator | a block goes to another operator |

Each new block goes through `VehicleModel.place` (hard rules, capacity staged with the removed blocks released). **The fleet comes first**: a move that adds a vehicle is never taken, one that saves one always is, and the best blocks are the fewest vehicles, then the best score, then — on a tie of score — the **tiebreak** (there is no split move: it always adds one). Among moves that keep the fleet, a move that ties the score is taken only when it doesn't worsen the tiebreak; otherwise acceptance is simulated annealing, temperature calibrated as the **median** of the first 300 worsening moves ÷ ~20 (a typical move touches 1/n of a per-block mean and worsening moves far outnumber improving ones — any warmer and the search slides downhill), cooled within cycles of `min(stopMaxTotalMinutes, stopNoImprovementMinutes / 2)`, each cycle restarting from the best blocks at 0.7× the previous temperature. The score state is rebuilt every 20 000 accepted moves (float drift).

Stops on `stop`, `stopMaxTotalMinutes` or `stopNoImprovementMinutes` without a better proposal; a better proposal is emitted at most once a second.

---

## Jobs and protocol

One per plan (a new start replaces it), kept until applied, discarded or replaced — see Persistence.

| Endpoint | |
|---|---|
| `POST :id/solver/start` | `{ jobId, params: { start: 'current' \| 'scratch', direction: 'balanced' \| 'fleet' \| 'km', stopAfter: 'line' \| 'family' \| 'terminal' \| 'complete' \| 'optimize' } }` — `stopAfter` other than `optimize` (scratch only): one search, the construction is the proposal |
| `GET :id/solver/stream?jobId&token` | SSE: the job's state first (starting point, best proposal without blocks, last progress, its end), then live |
| `POST :id/solver/stop` | ends the run keeping the best proposal |
| `GET :id/solver/current` | `{ job }` — params, progress, end, `baseline` (the plan as it was), `start`, `affectedCrewPlans` |
| `POST :id/solver/discard` | forgets it |
| `POST :id/solver/accept` | applies the best proposal |
| `GET transit/vehicle-solver/jobs` | every plan's generation (topbar) |

Worker → host: `start { from, brokenLinks, fallback, summary }` (once), `progress { elapsed, attempts, improvements, bestScore, sinceImprovement }`, `proposal { index, summary, rank, idle, concentration, blocks }`, `done { stopReason }`, `error { message }`. The host keeps the first `start`, a proposal only when it beats the job's best (`betterProposal`): its `rank` (`rankOf`: the raw score the search optimizes − 10 × fleet, so the fewest vehicles always win), then on a tie of rank the tiebreak (`idle`, `concentration`), sums the progress, and ends the job with the last search (an error only when they all failed).

### Persistence

A generation is a `SolverRun` row (`transit_solver_runs`, shared with the crew solver — `kind`, `vehiclePlanId` / `crewPlanId` unique, cascades with the plan), written by `SolverRunStore` (`timetabling/solver-run/`):

- **start**: the plan's previous row goes and a new one is created — params, `fingerprint`, `baseline`;
- **while running**: `start` as soon as it comes, then the best proposal (whole, with its blocks) and the progress at most every 30 s (`SAVE_MS`);
- **end**: status `DONE` (stop reason) or `ERROR`, the last best and progress; then memory lets the job go — from there on the row is the generation (current, stream replay, topbar list, apply);
- **restart**: on boot the rows still `RUNNING` become `INTERRUPTED` (stop reason `interrupted`) — their workers are gone, the best proposal saved until then can still be applied;
- **apply / discard** delete the row. Nothing expires: a run left overnight is there in the morning.

Writes of one run are queued (a checkpoint in flight never lands over the end); a row deleted meanwhile (replaced) is just not written. Only the live part (workers, SSE subject) is in memory — a run still running in another API instance shows as running but streams only what was saved.

**Fingerprint** — a hash of what the proposal is built on: the plan's trips (times, route, group, required type) and its locked blocks (their trips). Applying recomputes it and refuses a plan that changed since ("O planejamento mudou desde a geração — gere novamente").

**Cooling cycle** — `min(stopMaxTotalMinutes, stopNoImprovementMinutes ÷ 2, 30 min)`: with the long windows a run left overnight uses (up to 1440 min without improvement, 4320 in total) the search still goes back to its best every 30 min.

### Applying

Checks the plan still has the trips the generation read, then in one transaction deletes the non-locked blocks (their trips, deadruns and intervals cascade; crew pieces on them lose the block → stale) and creates the proposal's blocks, trips, deadruns and intervals. Locked blocks keep their numbers; the others take the free numbers ordered by main line (the line the block runs the most trips of, codes compared numerically) and then start. Then `recalculate()`.

---

## Frontend

`vehicle-plan/[id]/components/OptimizeModal.tsx` — tabs **Config** (`PlanningSettingsEditor`, customize/save/restore), **Painel** (start, direction, "Parar após" — the construction stage to stop at, from scratch) and **Cenários** (starting point with its broken links or fallback; run stats; plan × proposal: score, fleet, km, issues, fleet per operator and per depot/type, each criterion; crew plans affected; Parar / Descartar / Aplicar — the best proposal can be applied even when it's below the plan, the analyst decides). The plan page polls `solver/current` while running (topbar button "Gerando… mm:ss"), `?optimize=1` opens Cenários (from the topbar's background generations).

---

## Out of scope / future

- **Line tied to an operator** (`VehiclePlanLine.branchId`): the engine already decides each block's operator; when it comes, it is the field plus a hard rule (the line's trips only in blocks of that operator).
