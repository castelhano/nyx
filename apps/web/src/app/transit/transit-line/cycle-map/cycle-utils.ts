import type { RawTrip, DotCluster } from './types'

const CLUSTER_TOLERANCE = 3

export function clusterTrips(trips: RawTrip[]): DotCluster[] {
  if (trips.length === 0) return []
  const sorted = [...trips].sort((a, b) => a.cycleMinutes - b.cycleMinutes)

  const groups: RawTrip[][] = []
  let current: RawTrip[] = [sorted[0]]
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].cycleMinutes - current[0].cycleMinutes <= CLUSTER_TOLERANCE) {
      current.push(sorted[i])
    } else {
      groups.push(current)
      current = [sorted[i]]
    }
  }
  groups.push(current)

  return groups.map(g => {
    const freq = new Map<number, number>()
    for (const t of g) freq.set(t.cycleMinutes, (freq.get(t.cycleMinutes) ?? 0) + 1)
    const center = [...freq.entries()].sort((a, b) => b[1] - a[1])[0][0]
    return {
      minutes:    center,
      count:      g.length,
      trips:      g,
      isOutlier:  false,
      isDisabled: false,
      hasEdited:  g.some(t => t.edited),
    }
  })
}

function quantile(sorted: number[], q: number): number {
  const pos = (sorted.length - 1) * q
  const lo  = Math.floor(pos)
  const hi  = Math.ceil(pos)
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo)
}

export function markOutliers(clusters: DotCluster[]): DotCluster[] {
  // collect individual trip values from active clusters for robust IQR
  const active   = clusters.filter(c => !c.isDisabled)
  const allVals  = active.flatMap(c => c.trips.map(t => t.cycleMinutes)).sort((a, b) => a - b)

  if (allVals.length < 4) {
    return clusters.map(c => ({ ...c, isOutlier: false }))
  }

  const q1  = quantile(allVals, 0.25)
  const q3  = quantile(allVals, 0.75)
  const iqr = q3 - q1
  const lo  = q1 - 1.5 * iqr
  const hi  = q3 + 1.5 * iqr

  const result = clusters.map(c => ({
    ...c,
    isOutlier: !c.isDisabled && (c.minutes < lo || c.minutes > hi),
  }))

  return result
}

export function buildHourClusters(
  trips: RawTrip[],
  includeEdited: boolean,
): Map<number, DotCluster[]> {
  const filtered = includeEdited ? trips : trips.filter(t => !t.edited)

  const byHour = new Map<number, RawTrip[]>()
  for (const t of filtered) {
    if (!byHour.has(t.departureHour)) byHour.set(t.departureHour, [])
    byHour.get(t.departureHour)!.push(t)
  }

  const result = new Map<number, DotCluster[]>()
  for (const [h, ts] of byHour) {
    result.set(h, markOutliers(clusterTrips(ts)))
  }
  return result
}

/** A cycle change worth a window of its own: at least 5 min or 12% of the
 *  reference, whichever is larger — same rule for suggested cuts and for
 *  flagging a window that moved away from the saved one. */
export function isRelevantChange(reference: number, value: number): boolean {
  return Math.abs(value - reference) >= Math.max(5, reference * 0.12)
}

export function suggestCuts(trips: RawTrip[]): number[] {
  const byHour = new Map<number, number[]>()
  for (const t of trips) {
    if (!byHour.has(t.departureHour)) byHour.set(t.departureHour, [])
    byHour.get(t.departureHour)!.push(t.cycleMinutes)
  }

  const hours = Array.from(byHour.keys()).sort((a, b) => a - b)
  if (hours.length < 2) return []

  const avg = (vals: number[]) => vals.reduce((s, v) => s + v, 0) / vals.length
  const cuts: number[] = []

  // anchor = average of the hour that opened the window currently being
  // accumulated. Each following hour is compared against the anchor, not
  // just the hour right before it, so a gradual drift spread over several
  // hours (each individual step under the threshold) still crosses it
  // instead of hiding inside small hour-to-hour steps. The anchor resets to
  // the new hour whenever a cut fires, so it never compares against a window
  // that's already been split off.
  let anchor = avg(byHour.get(hours[0])!)

  for (let i = 1; i < hours.length; i++) {
    const curr = avg(byHour.get(hours[i])!)
    if (anchor > 0 && isRelevantChange(anchor, curr)) {
      cuts.push(hours[i - 1])
      anchor = curr
    }
  }
  return cuts
}

export type Methodology = 'linear' | 'longer' | 'shorter'

/** Weighted mean of {minutes, count} entries. 'linear' weighs each entry by
 *  its trip count alone (today's behavior). 'longer'/'shorter' additionally
 *  tilt that weight by the entry's percentile rank within the set (by
 *  cumulative trip-count share, midpoint rule), so the skew tracks how much
 *  of the traffic is slow/fast rather than a single entry's raw value — an
 *  isolated, low-volume entry near the tail still can't dominate on its own,
 *  since its weight is still capped by its own trip count. */
function weightedAverage(entries: { minutes: number; count: number }[], methodology: Methodology): { total: number; count: number } {
  const active = entries.filter(e => e.count > 0)
  if (active.length === 0) return { total: 0, count: 0 }
  if (methodology === 'linear') {
    return {
      total: active.reduce((s, e) => s + e.minutes * e.count, 0),
      count: active.reduce((s, e) => s + e.count, 0),
    }
  }

  const sorted = [...active].sort((a, b) => a.minutes - b.minutes)
  const totalTrips = sorted.reduce((s, e) => s + e.count, 0)

  let cum = 0, total = 0, weightSum = 0
  for (const e of sorted) {
    const percentile = (cum + e.count / 2) / totalTrips
    const tilt   = methodology === 'longer' ? percentile : 1 - percentile
    total     += e.minutes * e.count * tilt
    weightSum += e.count * tilt
    cum += e.count
  }
  return { total, count: weightSum }
}

export function calcWindowAverage(clusters: DotCluster[], methodology: Methodology = 'linear'): number {
  const active = clusters.filter(c => !c.isOutlier && !c.isDisabled)
  const { total, count } = weightedAverage(active.map(c => ({ minutes: c.minutes, count: c.count })), methodology)
  return count > 0 ? Math.round(total / count) : 0
}

function minuteOfTrip(t: RawTrip): number {
  return parseInt(t.departureTime.split(':')[1] ?? '0', 10) || 0
}

function clusterWeightedSum(clusters: DotCluster[], methodology: Methodology): { total: number; count: number } {
  const active = clusters.filter(c => !c.isOutlier && !c.isDisabled)
  return weightedAverage(active.map(c => ({ minutes: c.minutes, count: c.count })), methodology)
}

function halfWeightedSum(clusters: DotCluster[], wantSecondHalf: boolean, methodology: Methodology): { total: number; count: number } {
  const active = clusters.filter(c => !c.isOutlier && !c.isDisabled)
  const entries = active.map(c => ({
    minutes: c.minutes,
    count:   c.trips.filter(t => (minuteOfTrip(t) >= 30) === wantSecondHalf).length,
  }))
  return weightedAverage(entries, methodology)
}

/** Split an hour's active trips at the 30min mark and average each half
 *  separately (same cluster-center weighting as calcWindowAverage). Used by
 *  the canvas to preview what a 30min sub-cut would look like. */
export function calcHalfWindowAverages(clusters: DotCluster[], methodology: Methodology = 'linear'): { first: number; second: number } {
  const first  = halfWeightedSum(clusters, false, methodology)
  const second = halfWeightedSum(clusters, true, methodology)
  return {
    first:  first.count  > 0 ? Math.round(first.total  / first.count)  : 0,
    second: second.count > 0 ? Math.round(second.total / second.count) : 0,
  }
}

export type Window = {
  from:            number
  to:              number
  minutes:         number
  intervalMinutes: number
  isDerived?:      boolean
}

export type Candidate = { from: number; to: number; minutes: number }

/** Builds the raw (pre-fill) window candidates from hour clusters, full cuts
 *  and 30min sub-cuts. `to` always marks the last half-hour slot included:
 *  a whole, un-split hour extends `to` by 0.5 (e.g. hour 7 fully included →
 *  to=7.5); a sub-cut truncates it at the bare hour instead (to=6 means "up
 *  to but not including 6:30"), and the other half starts a new candidate at
 *  from=6.5. This is shared by computeWindows() (persisted) and the canvas
 *  live preview so both always agree. */
export function buildRawWindowCandidates(
  hourClusters: Map<number, DotCluster[]>,
  cuts:         number[],
  subCuts:      number[],
  methodology:  Methodology,
): Candidate[] {
  const hours = Array.from(hourClusters.keys()).sort((a, b) => a - b)
  if (hours.length === 0) return []

  const minH      = hours[0]
  const maxH      = hours[hours.length - 1]
  const sortedCuts = [...cuts].filter(c => c >= minH && c < maxH).sort((a, b) => a - b)
  const groupBounds = [minH, ...sortedCuts.map(c => c + 1), maxH + 1]
  const subCutSet  = new Set(subCuts.filter(h => h >= minH && h <= maxH))

  const candidates: Candidate[] = []

  for (let i = 0; i < groupBounds.length - 1; i++) {
    const groupFrom = groupBounds[i]
    const groupTo   = groupBounds[i + 1] - 1

    let runFrom: number | null = null
    let runTotal = 0
    let runCount = 0
    let runEnd   = groupFrom

    const flush = () => {
      if (runFrom === null) return
      candidates.push({ from: runFrom, to: runEnd, minutes: runCount > 0 ? Math.round(runTotal / runCount) : 0 })
      runFrom = null
      runTotal = 0
      runCount = 0
    }

    for (let h = groupFrom; h <= groupTo; h++) {
      // an hour with zero trips has no column on the canvas at all — it must
      // never become a run boundary (from/to), or the pill ends up pointing
      // at an hour that doesn't exist and gets mispositioned; skip it as if
      // it simply weren't part of the range
      if (!hourClusters.has(h)) continue
      const cs = hourClusters.get(h)!

      if (subCutSet.has(h)) {
        // first half extends whatever run was already in progress, then hard-breaks
        if (runFrom === null) runFrom = h
        const firstSum = halfWeightedSum(cs, false, methodology)
        runTotal += firstSum.total
        runCount += firstSum.count
        runEnd    = h
        flush()

        // second half always starts a fresh run
        const secondSum = halfWeightedSum(cs, true, methodology)
        runFrom  = h + 0.5
        runTotal = secondSum.total
        runCount = secondSum.count
        runEnd   = h + 0.5
      } else {
        if (runFrom === null) runFrom = h
        const { total, count } = clusterWeightedSum(cs, methodology)
        runTotal += total
        runCount += count
        runEnd    = h + 0.5
      }
    }
    flush()
  }

  return candidates
}

// ── user-set cycle per window ────────────────────────────────────────────────

/** Cycle minutes the user typed over a window's calculated value, keyed by the
 *  window's bounds (windowKey). A window whose bounds change is a different
 *  window: its old value no longer applies. */
export type WindowOverrides = Record<string, number>

export const windowKey = (w: { from: number; to: number }) => `${w.from}-${w.to}`

/** Candidates with the user's value in place of the calculated one; `calculated`
 *  keeps the original for display. */
export function applyOverrides(candidates: Candidate[], overrides: WindowOverrides): Array<Candidate & { calculated: number; overridden: boolean }> {
  return candidates.map(c => {
    const o = overrides[windowKey(c)]
    return o != null && c.minutes > 0
      ? { ...c, minutes: o, calculated: c.minutes, overridden: true }
      : { ...c, calculated: c.minutes, overridden: false }
  })
}

/** Only the overrides whose window still exists under the given cuts. */
export function keepLiveOverrides(
  overrides:    WindowOverrides,
  hourClusters: Map<number, DotCluster[]>,
  cuts:         number[],
  subCuts:      number[],
): WindowOverrides {
  const live = new Set(buildRawWindowCandidates(hourClusters, cuts, subCuts, 'linear').map(windowKey))
  return Object.fromEntries(Object.entries(overrides).filter(([k]) => live.has(k)))
}

// ── comparison with the saved windows ────────────────────────────────────────

/** The saved cycle over [from, to] (same half-hour slot convention as the
 *  candidates): the saved windows it overlaps, weighted by overlap. null when
 *  nothing saved covers it. */
export function savedMinutesFor(from: number, to: number, saved: Window[] | undefined): number | null {
  if (!saved?.length) return null
  const a = from, b = to + 0.5
  let total = 0, span = 0
  for (const w of saved) {
    const o = Math.min(b, w.to + 0.5) - Math.max(a, w.from)
    if (o <= 0) continue
    total += w.minutes * o
    span  += o
  }
  return span > 0 ? Math.round(total / span) : null
}

export function computeWindows(
  hourClusters: Map<number, DotCluster[]>,
  cuts: number[],
  subCuts: number[],
  intervalMinutes: number,
  methodology: Methodology,
  overrides: WindowOverrides = {},
): Window[] {
  const hours = Array.from(hourClusters.keys()).sort((a, b) => a - b)
  if (hours.length === 0) return []

  const minH = hours[0]
  const maxH = hours[hours.length - 1]

  const candidates = applyOverrides(buildRawWindowCandidates(hourClusters, cuts, subCuts, methodology), overrides)
  if (candidates.every(c => c.minutes === 0)) return []

  // measured windows keep their average; windows with no data (e.g. a cut
  // isolating an hour with zero trips) borrow the average of the nearest
  // measured neighbor and are flagged isDerived so real data is never lost
  const result: Window[] = candidates.map((c, i) => {
    if (c.minutes > 0) return { from: c.from, to: c.to, minutes: c.minutes, intervalMinutes }

    let left = i - 1
    while (left >= 0 && candidates[left].minutes === 0) left--
    let right = i + 1
    while (right < candidates.length && candidates[right].minutes === 0) right++

    const leftDist  = left  >= 0                  ? c.from - candidates[left].to   : Infinity
    const rightDist = right < candidates.length   ? candidates[right].from - c.to  : Infinity
    const source    = rightDist < leftDist ? candidates[right] : candidates[left]

    return { from: c.from, to: c.to, minutes: source.minutes, intervalMinutes, isDerived: true }
  })

  // hours outside the measured range (before the first / after the last
  // hour with data) become their own derived windows covering the full day
  if (minH > 0) {
    result.unshift({ from: 0, to: minH - 0.5, minutes: result[0].minutes, intervalMinutes, isDerived: true })
  }
  if (maxH < 23) {
    result.push({ from: maxH + 1, to: 23.5, minutes: result[result.length - 1].minutes, intervalMinutes, isDerived: true })
  }

  return result
}

// ── dayType suggestion ───────────────────────────────────────────────────────

export interface DayTypeOption {
  code:    string
  pattern: unknown
}

/** Normalizes a CSV "Data" cell (DD/MM/YYYY or YYYY-MM-DD, optionally with a
 *  time part) to YYYY-MM-DD; null when unparseable. */
export function toIsoDay(dateStr: string): string | null {
  const datePart = dateStr.trim().split(/\s+/)[0]
  const slash    = datePart.split('/')
  const dash     = datePart.split('-')

  let y: number, m: number, d: number
  if (slash.length === 3) {
    [d, m, y] = slash.map(Number)
  } else if (dash.length === 3) {
    [y, m, d] = dash.map(Number)
  } else {
    return null
  }
  if (y < 100) y += 2000
  if ([y, m, d].some(n => isNaN(n)) || m < 1 || m > 12 || d < 1 || d > 31) return null
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
}

/** The first DayType whose weekday pattern covers the date's weekday — same
 *  rule as suggestDayTypeCode. DayTypes without a weekday pattern never match. */
export function dayTypeOfDay<T extends DayTypeOption>(isoDay: string, dayTypes: T[]): T | null {
  const wd = parseIsoWeekday(isoDay)
  if (wd == null) return null
  return dayTypes.find(dt => {
    const days = (dt.pattern as { days?: unknown } | null)?.days
    return Array.isArray(days) && days.includes(wd)
  }) ?? null
}

/** The days (YYYY-MM-DD) among `days` whose weekday falls under one of the
 *  given day type codes. */
export function daysForDayTypes(days: string[], codes: string[], dayTypes: DayTypeOption[]): string[] {
  return days.filter(d => {
    const dt = dayTypeOfDay(d, dayTypes)
    return !!dt && codes.includes(dt.code)
  })
}

/** Parses a CSV "Data" cell (DD/MM/YYYY or YYYY-MM-DD, optionally with a time
 *  part) into an ISO weekday (1=Monday..7=Sunday). Returns null for anything
 *  unparseable — the caller should fall back to no suggestion rather than
 *  guess. Built as UTC to avoid the local-timezone date shift a bare
 *  `new Date("YYYY-MM-DD")` construction is prone to. */
export function parseIsoWeekday(dateStr: string): number | null {
  const iso = toIsoDay(dateStr)
  if (!iso) return null
  const date = new Date(`${iso}T00:00:00Z`)
  if (isNaN(date.getTime())) return null

  const jsDay = date.getUTCDay() // 0=Sunday..6=Saturday
  return jsDay === 0 ? 7 : jsDay
}

/** The registered DayType most of the given days (YYYY-MM-DD) fall under, by
 *  its own weekday pattern — so a period of mostly weekdays suggests the
 *  weekday type even when it starts on a Saturday. DayTypes with no pattern
 *  ("Especial"/"Férias") can't be told apart from a date alone and are never
 *  suggested. null when no day matches any pattern. */
export function suggestDayTypeCode(days: string[], dayTypes: DayTypeOption[]): string | null {
  const freq = new Map<string, number>()
  for (const d of days) {
    const dt = dayTypeOfDay(d, dayTypes)
    if (dt) freq.set(dt.code, (freq.get(dt.code) ?? 0) + 1)
  }
  let best: string | null = null, bestN = 0
  for (const [code, n] of freq) if (n > bestN) { best = code; bestN = n }
  return best
}
