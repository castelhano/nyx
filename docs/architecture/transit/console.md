# Console (Painel de Escala)

> Architecture reference for the Painel de Escala.
> Source: `apps/api/src/modules/transit/console/`, `apps/web/src/app/transit/console/`,
> types in `packages/schemas/transit/console.schema.ts` and `console-actions.schema.ts`.

---

## Overview

The Painel answers one question — **is my roster balanced?** Do I have crew for every shift and
line, and is what's left over (vacations aside) well spread over the shifts?

- It works on the **planned** side: the **effective** logical plans (per scope × day type, the
  non-draft `VehiclePlan` with no `validTo`, even when it starts later) against the **planned
  crew** (each crew member's open shift link — an adjustment scheduled for later already counts).
- It **never rosters anyone**. Allocation stays with the generator and the Escala screen; the
  Painel adjusts crew records (shift, rest group, pattern, line access / priority, new profiles)
  so the generator works on balanced ground.
- It never reads generated days — the Escala screen is where they are checked.
- Context: **scope + empresa + role** (an empresa operating more than one scope is a
  configuration alert — the crew isn't split per scope).

---

## Files

```
console/
  console.input.ts     Prisma → ConsoleInput (plans, duties, crew, window, records)
  console.calc.ts      ConsoleInput → ConsoleSnapshot (pure): staffing, coverage, shifts, groups,
                       lines, crew records, alerts, menu status
  console.actions.ts   the adjustments (pure): suggestions per kind, crew after the moves, impact
  console.service.ts   snapshot, suggest / preview / apply, adjustments log, selection rule
  console.controller.ts GET /transit/console, actions, adjustments, rule — CASL subject `Console`
  *.spec.ts            the calculation and the actions on synthetic crews
```

---

## The calculation

**Reference window.** 35 days from today (5 weeks: cycles of 7, 14 and 28 days and a month's
start/end inside). Each date gets its day type from the day types' patterns
(`DayTypeService.patternResolver`) — line calendar exceptions and holidays are left out, they're
one-off. The window is technical, never shown as a horizon.

**Demand.** The empresa's duties of the role in each effective crew plan (`Duty.branchId` = the
empresa, or null in a scope it operates alone — null in a shared scope is the `BRANCH_NONE` duty
issue and `DUTY_NO_BRANCH` alert, out of the demand), plus the reserve targets of the day type
as plantões, in the shift their hours fit (`bestShift`). Each duty keeps its shift (`Duty.shiftId`),
lines (trip minutes) and vehicle types.

**Supply.** Crew members of the role, active employee, `isRosterable`, with a shift link, not away.
**Vacations never take anyone out** — the balance is the crew's, vacations aside. Only an approved
absence that isn't vacation and runs at least `transit.roster.awayMinDays` (default 15) from today
does. A crew member works on a date by his rest pattern (his own, else his shift's) and group.

**Per shift × day type.** `worst` = crew of the shift working on the worst date of the type,
`balance = worst − demand` (the average shows as detail) — the daily reading, not the sizing.

**Coverable.** Shift labels are approximate — the generator's eligibility is by fitting the window.
So each day type also gets the most duties the crew can cover on its worst date: the roster
generator's own model (`RosterModel` over the window, `pairRule` for the fixed rules) matched per
day by `WindowCover` — the Painel never says "ok" to a crew the generator can't roster. A duty
outside the crew member's shift (`shiftWindow` WARN) must also keep the interjornada to his own
shift's latest end the day before and earliest start the day after, on the days he works — the
per-day matching can't see the days around otherwise.

**Sizing** (`sizing`, `ConsoleSizing` — the "Falta / Sobra no quadro" card, the Quadro column, the
`CREW_SHORT` alert). Required = operational + vacation; balance = current − required. The hour
bank's crew comes apart (with the share considered), never in the balance.
- *Operational:* the fewest crew members covering every duty of every day of the window. From the
  current coverage, virtual crew members — one per shift × group of the shift's pattern, the shift's
  window, no personal restriction — are added while one covers more (the most days first; ties: the
  shift of lowest priority, then the smaller group); then current ones nothing needs are taken out,
  one at a time from the group with the most left (so the groups stay even). Each try is one
  augmenting path on the kept matching. Greedy: under `shiftWindow` WARN it may keep crew of one
  shift holding another's duties where fewer would do, so the strict run (BLOCK) wins when it needs
  fewer without leaving more duties uncovered. Where it differs from the current crew shows per
  shift and group ("Manhã A +3"); duties nobody can take are `unfit` (`DUTY_UNFIT`), not crew.
- *Vacation:* `ceil(operational × 30/365)` — 30 days a year, even through the year; split among the
  shifts by the largest remainder. Booked vacations and sold days don't count.
- *Hour bank:* per shift, the plan's overtime a month (per day type × 21 / 4 / 5 by its main
  weekday) × the banked share (`BANKED_SHARE`, the hour bank's) × `transit.roster.hourBankCompPct`,
  as days off of the shift's average journey (contract). The operational crew working idle (from the
  matching) absorbs them first: an idle crew member on a day takes the days off of a shift whose
  duties he may take that day, the neediest first — by his own shift it'd be arbitrary, overlapping
  windows leave the matching free to pick who stays idle. What's left ÷ days worked a month by the
  shift's regime, rounded on the total. Planned only — the bank's real balance doesn't count.

**Shifts.** Sign-on histogram per day type over the shifts' windows, duties fitting no shift,
duties fitting two shifts (decided by priority only), shifts idle on a day type, shifts with duties
and no crew. Changing a shift window is a suggestion with a link — it changes the shift of duties in
every plan.

**Rest groups.** Per shift and pattern: the crew per group and the spread the demand asks for
(`idealGroupCounts` — one at a time to the group that leaves the worst day best; ties: the group
whose days off have the most to spare, then the one he's already in, then the emptier). Weekday
chart of supply × demand, longest run of days worked in the cycle.

**Lines per shift** (`lineAnalysis`, the "Linhas" section — never the whole day: spare crew in the
morning don't cover the afternoon). The plantão is one more line (`STANDBY_LINE`). A duty counts for
every line it runs — a child line (`parentLineId`) as its parent, the only one listed (`lineFamilyRoot`,
rostering.md › CrewMemberLine) —, and who may take it needs all of them plus a vehicle type he doesn't block —
as the generator. Day by day over the window: the enabled **working** (rest pattern and group)
against the line's duties of the day, so enabled crew all in one group show short on its day off.
The day's duties (and the margin) never count above the shift's crew working that day: a day the
shift lacks people — a Domingo Fixo shift with Sunday duties — is the headcount's (Demanda × quadro,
the shift suggestion), not something enabling a line can fix.
`gap` = the fewest working − duties (< 0: `LINE_SHORT`, error); `marginGap` = against the duties +
`transit.roster.lineMarginPct` (< 0: `LINE_MARGIN`, info); the worst day is the one of the margin.
Preferences: per rank (1st, 2nd…) and priority lines against the `seats` (busiest day × cycle
factor): **CONTESTED** when more choose it first than its seats, **SHORT** when preferred (any rank) +
priority fall below them, **BALANCED** otherwise. `conflicts`: preferred / priority lines he can't
operate or with no duty in his shift, the plantão preferred but blocked — the generator ignores them.

**Alerts** (`CONSOLE_ALERT_CODES`) are pure functions over the blocks, each with severity and the
menu section it opens; the menu status is the worst severity per section.

---

## Adjustments

Every action: **suggestion** (server, by the selection rule) → **editable list** (swap, group,
pattern) → **impact** (recalculated on the server: balance and coverable before → after, warnings)
→ **apply** (one transaction, revalidated: anyone changed since the suggestion → 409) →
**RosterAdjustment** record (who, when, kind, effective date, rule, each crew member before →
after), listed in "Ajustes". No undo — reverting is a new adjustment the other way.

| Kind | Changes | Date |
|---|---|---|
| `shifts` | `CrewMemberShift` from the date (`startShift`, replacing a link scheduled later) + group | yes |
| `groups` | `CrewMember.restOffset` (and `restPatternId` when the row switches pattern) | no — next generation |
| `lines` | `CrewMemberLine.access` by the empresa's mode — one line × shift, or all of them | no |
| `priority` | `CrewMemberLine.priority` | no |
| `profiles` | new `CrewMember` + its first `CrewMemberShift` | yes |

**Selection rule** (`transit.roster.rebalanceRules`, edited only in the Painel): fixed filters —
his bounds fit the destination window, he operates most of its duties (lines, vehicle types) —
then tie-breaks in order: **most recent in the shift** (`CrewMemberShift.validFrom`), **most recent
hire** (`Employee.hireDate`), matrícula last. A third criterion, **distribute lines across the
groups** (`lineSpread`, default first), weighs only in the rest groups suggestion: who leaves an
overfull group is first who has his lines (priority or preferred, with duties in the shift)
concentrated there above their fair share (∝ the group's ideal size), and he goes to the open group
where they are least represented. Rules saved before a criterion existed get it active, at its
default place (`withAllCriteria`).

**Day types balanced.** Only those with an effective crew plan (`planned`) — on the others the only
demand left is the plantões. None at all: every suggestion is refused (`CONSOLE_NO_PLAN`), except new
profiles, whose shift is then picked by hand ("Aplicar aos selecionados" sets shift, pattern and
group for every selected row). Some only: the suggestion notes the day types left out.

**Lines** (`suggestLines` — "Equilibrar linhas", or "Habilitar" on one row). Per line × shift below the
margin on any day, the shift's crew who'd take its duties with that line enabled (who'd need
another line too is excluded, with the reason), one at a time: who lifts the most days below the
margin; ties: who prefers it (1st first), then the selection rule. For all lines, a joint pass
follows: per-line counts take crew enabled in several lines once in each, so on the duties the
crew can't cover together (`WindowCover`), an idle crew member fit but for the lines gets them.
Never disables anyone; the plantão is left out (unblocking it is the crew member's setting).

**Priority lines** (`suggestPriority`, rows SHORT). Up to the seats, among who may already take its
duties and doesn't have it: who has no preference first, then whose 1st choice is contested, then
the selection rule.

**Profiles.** One employee at a time: where he lowers the shortage the most (ties: the worst day);
with no shortage left, the shift with the thinnest crew for its duties (crew ÷ duties over the
window) — a shift without duties gets no one. His group: the one lowering the shortage, then the
best worst day, then the emptiest (no stacking when the groups tie). Shift, pattern ("do turno" =
none of his own) and group are editable per row.

**Shifts.** Short shifts by worst balance; donors are the shifts not short, never left short. A
donor at 0 still gives when the move leaves its worst day as it is: with rest groups the worst day
is the smallest group, so one of a bigger group is spare (Sáb-Dom revezado: each weekend day only
one group works). Requiring a positive worst day stopped the suggestion halfway, and each new ask
gave a bit more.
A move is kept when it lowers the destination's shortage (Σ duties missing crew over the window —
one person rarely lifts the worst day, as he's off on one of them); his group in the destination is
the one that lowers it most. Moves are dropped from the end while the crew would cover fewer duties
than before. **The queue first**: for each short shift, the `QUEUED` requests for it, oldest first,
before the selection rule — still only from a shift with crew to spare and only when he fits; his
group there is the one he queued for in its pattern, else where it needs one most. **Group refill**:
the rest groups the moves unbalanced (per shift × pattern touched, one move per crew member who left
or came, at most — older imbalances stay for the groups action) go in the same suggestion as
group-only rows (`from` = `to`, no new shift link on apply): out of an overfull group into the
emptiest, the oldest queued for that group first; the movers stay put. Dropped if coverage would
fall.

**Groups.** Before the selection rule, whoever queued for an open group (and sits in an overfull
one) goes there, oldest first.

---

## Change requests

The crew's `CrewChangeRequest`s (crew portal — rostering.md › Crew portal) in the "Pedidos de troca"
section, oldest first, each rated by the suggestions' own rule (`changeRequestRows`): **SHIFT** — the
shift asked short (worst balance < 0), his own with a surplus, and he fits it (`blockedFrom`);
**REST_GROUP** — the group asked below the demand's count (`idealGroupCounts`) and his own above it.
Otherwise it shows why it waits ("Tarde sem vaga", "Manhã sem sobra", "Grupo B completo").

- **Aprovar agora / Atender agora** — the adjust modal with his move alone (`suggest` with
  `requestId` → `suggestRequest`): shifts with the date as usual; his group in the new shift is the
  one he asked for when he has a group request open in that pattern, else where the destination needs
  one most (he is moving anyway). Always confirmed — never applied by itself.
- **Troca casada** (`pairSwaps`): two `QUEUED` requests that mirror each other, paired oldest first —
  SHIFT: each in the shift the other asks for, each fitting it; REST_GROUP: same shift and pattern,
  each asking for the other's group. Ready with no place needed ("Troca casada com …"); "Trocar com …"
  opens both moves (`suggest` with `requestId` + `pairId`). In a shift swap each takes the other's
  group (same pattern), so neither shift's groups change. Never applied by itself.
- **Aprovar na fila** (`REQUESTED` → `QUEUED`) / **Recusar** (with a note shown in the portal) —
  `POST /transit/console/requests/:id/review`.
- **Fulfilled**: any open request whose shift / group the crew member now has — after an `apply`
  (`adjustmentId` kept), or by any other path, found when the Painel or the portal loads
  (`settleChangeRequests`, `crew/crew-member/crew-change-request.ts`). Each step tells him in the
  portal.
- **Priority**: only `QUEUED` requests weigh in the shifts and groups suggestions (Adjustments ›
  Shifts / Groups); one `REQUESTED` waits for review.
- Alerts: `CHANGE_REQUESTED` (waiting for review), `CHANGE_READY` (queued and grantable now).

---

## Generated days keep what they were generated with

Rest groups and patterns have no history: changing them changes every date. So each generated day
stores the rest cycle each crew member was generated with — `DailyOperation.crewContext`
(`{ [role]: { [crewMemberId]: { restPatternId, restOffset } } }`), written for every day an
accepted generation writes. The day-off checks (the `CREW_ON_DAY_OFF` issue, the Escala grid's
"folga do regime" mark and the day panel) read it (`daily/crew-context.ts`); without it, the current
settings. Applying an adjustment to a generated day = generating it again.

---

## Priority lines

`CrewMemberLine.priority`: lines the empresa sets for a crew member, beyond his own preferences, with
no limit; the crew portal shows them but can't change them. The roster generator weighs them through
the `priorityLine` criterion (`transit.roster.range`, default weight 30, above `driverPrefLine`'s 20)
— the same share calculation as the preferences, over the priority lines.
