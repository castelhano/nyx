import type { TripMarking } from '@nyx/schemas'
import type { BandDirection } from './line-bands'

// The departures of a line, each direction on its own, with a letter on the trips that have
// something to say: a marking, a stop pattern other than the regular one or, when the direction
// runs several routes, which of them the trip takes.

export interface ScheduledTrip {
  direction:        BandDirection
  departureMinutes: number
  arrivalMinutes:   number
  origin:           string
  routeId:          string
  routeName:        string
  stopPattern:      'LOCAL' | 'LIMITED' | 'EXPRESS'
  markings:         TripMarking[] | null
}

export interface Departure {
  departure: number
  minutes:   number
  // since the previous departure from the same terminal, null on its first one
  interval:  number | null
  notes:     string[]
}

export interface DirectionDepartures {
  direction:   BandDirection
  // null when the trips leave from different places
  origin:      string | null
  departures:  Departure[]
  // null when there is no interval to sum up: a single trip, or several routes mixed
  minInterval: number | null
  maxInterval: number | null
}

export interface TripNote {
  key:  string
  text: string
}

export interface DepartureTables {
  directions: DirectionDepartures[]
  notes:      TripNote[]
}

const DIRECTIONS: BandDirection[] = ['OUTBOUND', 'INBOUND', 'CIRCULAR']
const STOP_PATTERN_NOTE = { LIMITED: 'Semiexpressa', EXPRESS: 'Expressa' } as const

// A … Z, AA, AB …
export const noteKey = (i: number): string => (i < 26 ? '' : noteKey(Math.floor(i / 26) - 1)) + String.fromCharCode(65 + (i % 26))

export function buildDepartureTables(trips: ScheduledTrip[]): DepartureTables {
  const keyOf = new Map<string, string>()
  const note  = (text: string) => {
    if (!keyOf.has(text)) keyOf.set(text, noteKey(keyOf.size))
    return keyOf.get(text)!
  }

  const directions = DIRECTIONS.flatMap((direction): DirectionDepartures[] => {
    const way = trips.filter(t => t.direction === direction)
      // leaving together, always in the same order
      .sort((a, b) => a.departureMinutes - b.departureMinutes || a.routeName.localeCompare(b.routeName) || a.arrivalMinutes - b.arrivalMinutes)
    if (way.length === 0) return []

    const severalRoutes = new Set(way.map(t => t.routeId)).size > 1
    const origins       = new Set(way.map(t => t.origin))
    const previous      = new Map<string, number>()
    const departures    = way.map((t): Departure => {
      const before = previous.get(t.origin)
      previous.set(t.origin, t.departureMinutes)
      const texts = [
        ...(severalRoutes ? [t.routeName] : []),
        ...(t.stopPattern === 'LOCAL' ? [] : [STOP_PATTERN_NOTE[t.stopPattern]]),
        ...(t.markings ?? []).map(m => m.legendText),
      ]
      return {
        departure: t.departureMinutes,
        minutes:   t.arrivalMinutes - t.departureMinutes,
        interval:  before === undefined ? null : t.departureMinutes - before,
        notes:     [...new Set(texts)].map(note),
      }
    })
    const intervals = severalRoutes ? [] : departures.flatMap(d => (d.interval === null ? [] : [d.interval]))
    return [{
      direction,
      origin:      origins.size === 1 ? way[0].origin : null,
      departures,
      minInterval: intervals.length ? Math.min(...intervals) : null,
      maxInterval: intervals.length ? Math.max(...intervals) : null,
    }]
  })

  return { directions, notes: [...keyOf].map(([text, key]) => ({ key, text })) }
}

// Newspaper columns: down the first one, then the next; the last may be shorter.
export function splitColumns<T>(items: T[], count: number): T[][] {
  const height = Math.ceil(items.length / count)
  return Array.from({ length: count }, (_, i) => items.slice(i * height, (i + 1) * height))
}
