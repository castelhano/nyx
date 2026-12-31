# Passenger timetable — "Horários Corridos" (PDF)

The line's departures for the passenger: line name, times per direction and day type, and a legend.
No frequency, fleet or trip time. One page per line, all in the same file. Opened from the **⋯** menu
of the vehicle plan list; code in
`apps/api/src/modules/transit/timetabling/passenger-timetable/` over the shared PDF building blocks
([ARCHITECTURE.md §4.21](../ARCHITECTURE.md)). Nothing is stored.

| Endpoint | |
|---|---|
| `GET /transit/passenger-timetable/options?date=&scopeId=` | day types with the plan found for each, and the lines |
| `POST /transit/passenger-timetable/export` | the PDF (`passengerTimetableRequestSchema`) |

- **Plans:** the user picks a day, never a plan. Each day type prints the non-`DRAFT` plan in force on it (`inForceOn`), so a future day prints a plan already activated.
- **Day types:** the ones with a pattern come checked. A special one (Férias, Especial) comes checked only when a `LineCalendarException` of the scope, or of one of its lines, has it running on the day.
- **Special day type:** printed in the place of the plan's `baseDayTypeId`, even when both are checked — "Dias úteis (férias)", with the exception's last day. To print Útil, uncheck Férias.
- **Variants** (308B) are printed on their line's sheet, never alone, marked in the legend. They go on the side their bus is caught, the OSO's rule.
- **Letters** mark variants, the routes of a direction that has several, stop patterns and `TransitTrip.markings`; the same letter across the whole sheet.
- Buses leaving together with the same letters are printed once. Every company's trips count.
- **Footer:** "Horários válidos a partir de" is the latest `validFrom` among the plans printed.
- **One page per line:** the text size is picked from the number of rows (`SIZES` in `timetable-sheet.document.tsx`).
