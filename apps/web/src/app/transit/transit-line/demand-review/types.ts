// Shapes of /transit/demand-review (apps/api/src/modules/transit/demand-review/demand-review.calc.ts).
// Times are minutes from midnight of the reviewed day: after-midnight is 1440+.

export type Direction = 'OUTBOUND' | 'INBOUND'

export interface Summary {
  total:         number
  stageA:        number
  stageB:        number
  noGps:         number
  divergentLine: number
  inCutTrip:     number
  suggested:     number
  pending:       number
  otherDay:      number
}

export interface ReviewListItem {
  id:          string
  day:         string
  status:      'DRAFT' | 'CONFIRMED'
  runAt:       string
  confirmedAt: string | null
  summary:     Summary
  decided:     number
  discarded:   number
  pending:     number
}

export interface ReviewTrip {
  id:           string
  line:         string
  direction:    Direction
  vehicle:      string
  slot:         string
  plannedStart: number | null
  from:         number
  to:           number
  done:         boolean
  extra:        boolean
  cut:          boolean
  reason:       string | null
  boardings:    number
}

export interface Block {
  id:          string
  vehicle:     string
  from:        number
  to:          number
  validations: Array<[string, number]>
  line:        string
  direction:   Direction | null
  // swapFor: the boardings fit a slot whose planned vehicle didn't run it (carro trocado)
  suggestion:  { tripId: string; confidence: number; premarked: boolean; swapFor?: string } | null
}

export interface Decision {
  validationIds: string[]
  action:        'TRIP' | 'LINE' | 'DISCARD'
  cittatiTripId: string | null
  tripVehicle:   string | null
  tripPlannedAt: number | null
  lineCode:      string | null
  direction:     Direction | null
  stale?:        boolean
}

export interface ReviewDetail {
  id:          string
  operator:    string
  day:         string
  status:      'DRAFT' | 'CONFIRMED'
  runAt:       string
  confirmedAt: string | null
  result: {
    day:     string
    summary: Summary
    lines:   Array<{ line: string; trips: number; omitted: number; cut: number }>
    trips:   ReviewTrip[]
    blocks:  Block[]
  }
  decisions: Decision[]
  decided:   { decided: number; discarded: number; pending: number }
}

export const DIR_SHORT: Record<Direction, string> = { OUTBOUND: 'Ida', INBOUND: 'Volta' }

// 05:07, 00:30⁺ (after midnight of the day)
export function hhmm(m: number): string {
  const day = Math.floor(m / 1440)
  const r   = ((m % 1440) + 1440) % 1440
  return `${String(Math.floor(r / 60)).padStart(2, '0')}:${String(r % 60).padStart(2, '0')}${day > 0 ? '⁺' : day < 0 ? '⁻' : ''}`
}

export function tripLabel(t: ReviewTrip): string {
  const flags = [!t.done && 'omitida', t.cut && 'cortada', t.extra && 'extra'].filter(Boolean).join(', ')
  return `${t.line} ${DIR_SHORT[t.direction]} ${hhmm(t.from)}–${hhmm(t.to)}${t.vehicle ? ` · ${t.vehicle}` : ''}${flags ? ` (${flags})` : ''}`
}

export const pct = (n: number, total: number) => (total > 0 ? `${Math.round((n / total) * 100)}%` : '—')

export function isoDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function dayLabel(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number)
  const wd = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'][new Date(Date.UTC(y, m - 1, d)).getUTCDay()]
  return `${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')} ${wd}`
}

export function daysBetween(from: string, to: string): string[] {
  const out: string[] = []
  const d = new Date(`${from}T00:00:00Z`), end = new Date(`${to}T00:00:00Z`)
  while (d <= end && out.length < 31) { out.push(d.toISOString().slice(0, 10)); d.setUTCDate(d.getUTCDate() + 1) }
  return out
}
