// Cycle windows of a line (TransitLine.metrics.windows) and their lookup by departure time —
// shared by the plan editor, the per-line schedule generator and the goal planning analysis.

export interface CycleWindow {
  from:            number
  to:              number
  minutes:         number
  intervalMinutes: number
  isDerived?:      boolean
}

export interface LineMetrics {
  extensionKm?: Record<string, number>
  // keyed by dayTypeCode first (see LineService.applyWindows / cycle-map) — then by direction
  windows?:     Record<string, Record<string, CycleWindow[]>>
}

/** The day type codes a plan reads its lines' metrics (cycle windows, demand) by, in order:
 *  its own day type, then — on a special plan (Férias/Especial) — the base day type it derives
 *  from. A single code works too. */
export type DayTypeCodes = string | readonly (string | null | undefined)[]

export function dayTypeChain(codes: DayTypeCodes | null | undefined): string[] {
  if (!codes) return []
  return (typeof codes === 'string' ? [codes] : codes).filter((c): c is string => !!c)
}

/** A line's cycle windows for a day type chain: the first day type with windows, then 'U'
 *  (dia útil) when none has cycle data imported yet. */
export function cycleWindowsFor(
  metrics:  { windows?: Record<string, unknown> } | null | undefined,
  dayTypes: DayTypeCodes,
) {
  const code = cycleWindowsCode(metrics, dayTypes)
  return code ? metrics?.windows?.[code] : undefined
}

/** The day type code whose cycle windows cycleWindowsFor reads (null: none imported). */
export function cycleWindowsCode(
  metrics:  { windows?: Record<string, unknown> } | null | undefined,
  dayTypes: DayTypeCodes,
): string | null {
  return [...dayTypeChain(dayTypes), 'U'].find(code => !!metrics?.windows?.[code]) ?? null
}

/** Returns the full cycle window for a trip given the line metrics, day type(s),
 *  direction, and departure time. Falls back along the day type chain, then to 'U'
 *  (dia útil), when the day type has no cycle data imported yet (cycleWindowsFor), then
 *  to OUTBOUND when direction has no windows. `to` marks the last half-hour slot included (whole hour → +0.5,
 *  truncated by a 30min sub-cut → bare hour), so departure time is compared at
 *  the same half-hour resolution rather than truncated to the hour. */
export function resolveCycleWindow(
  metrics:          LineMetrics | null | undefined,
  dayTypeCode:      DayTypeCodes,
  direction:        string,
  departureMinutes: number,
): CycleWindow | null {
  const forDayType = cycleWindowsFor(metrics, dayTypeCode) as Record<string, CycleWindow[]> | undefined
  if (!forDayType) return null
  const windows = forDayType[direction] ?? forDayType['OUTBOUND'] ?? []
  const slot    = Math.floor(departureMinutes / 30) / 2 % 24
  return windows.find(w => slot >= w.from && slot <= w.to) ?? null
}

export function resolveCycleMinutes(
  metrics:          LineMetrics | null | undefined,
  dayTypeCode:      DayTypeCodes,
  direction:        string,
  departureMinutes: number,
): number | null {
  return resolveCycleWindow(metrics, dayTypeCode, direction, departureMinutes)?.minutes ?? null
}
