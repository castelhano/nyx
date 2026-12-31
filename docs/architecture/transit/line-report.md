# Line report (PDF)

A line's plan as the system's own document, not tied to the managing body's OSO. Downloaded with the
**PDF** button of the plan's line summary. `GET /transit/vehicle-plan/:id/lines/:lineId/report`
(`?compare=1` adds the comparison); code in
`apps/api/src/modules/transit/timetabling/vehicle-plan/line-report/`, over the shared PDF building
blocks ([ARCHITECTURE.md §4.21](../ARCHITECTURE.md)).

It reads the **saved** plan, so the button is blocked while there are unsaved edits.

## Pages

| Page | Content |
|---|---|
| Summary (portrait) | fleet, trips, km; operators and vehicle types; figures per direction; operation bands |
| Supply x demand (landscape, one per line) | places and passengers per hour and direction, occupancy, renewal index applied |
| Trips (portrait) | each direction's departures, with the frequency and trip time; a letter marks the trips with a marking, another stop pattern or, when the direction has several routes, which one |
| Comparison (portrait, optional) | against the plan in force: indicators, bands side by side, places per hour |

- **Family:** a line and its variants (308 + 308B) go in the same file, each with its own sections, whichever of them was picked. They share vehicles, so their fleets don't add up to the total.
- **Shared line:** every company's vehicles count, uncontrolled ones included — the frequency is the one the passenger sees.
- **Supply x demand** comes from `VehiclePlanService.getLineHourlySeries`, the same as the summary's tab. Trips count in the hour they leave, so a 16:56 departure leaves 17h without supply.
- **Frequency** (trips page) is the minutes since the previous departure from the same terminal. In the code it is `interval`.

## Operation bands

Stretches of the day the line runs the same way, inferred from the trips (`line-bands.ts`), so a plan
edited by hand has them too.

- Departures are first grouped by rotation — the line's departures between two of the same car — and not by the gap before each one: bunched cars (19' and 38' alternating) stay in one band.
- Neighbouring groups whose average frequency differs by up to 3 min or 20%, whichever is larger, are then joined, even with a different number of cars. A larger difference is another band.
- A lone longer gap (up to 1.5×, a meal break) doesn't split a band.
- The cycle is ida + volta with layovers; a round with more than 30 min idle doesn't count towards it. A one-way service (308B) is read per direction, its cycle being the trip and the empty return.
- A line with no regular pattern (F01) is read more loosely to aim for 8 bands, and may still have more.

## Comparison

Only for a **draft**, against the ACTIVE plan of the same scope and day type; left out when the line
doesn't run there. Both sides are loaded the same way. A line that stays the same only says so, and
one with the same places every hour skips the charts. The score is left out of the report on purpose.

To look at the output without the web: `pnpm line-report:render` (`apps/api`).
