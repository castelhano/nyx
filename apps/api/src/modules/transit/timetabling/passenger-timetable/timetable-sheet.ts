import type { DayTypePattern, TripMarking } from '@nyx/schemas'
import { noteKey, type TripNote } from '../vehicle-plan/line-report/line-report.trips'
import type { BandDirection } from '../vehicle-plan/line-report/line-bands'

// The passenger's sheet of a line: only the departures of each direction, per day type, with a
// letter on the ones that need explaining. The letters are the same across the whole sheet.

export interface SheetTrip {
  lineId:           string
  direction:        BandDirection
  departureMinutes: number
  originId:         string
  origin:           string
  destinationId:    string
  routeId:          string
  routeName:        string
  stopPattern:      'LOCAL' | 'LIMITED' | 'EXPRESS'
  markings:         TripMarking[] | null
}

export interface SheetLine { id: string; code: string; name: string }

export interface SheetDayType {
  title: string
  // e.g. the last day of the school holidays
  note:  string | null
  trips: SheetTrip[]
}

export interface SheetDeparture { minutes: number; notes: string[] }

export interface SheetDirection {
  direction:  BandDirection
  // null when the departures without a letter leave from different places
  origin:     string | null
  departures: SheetDeparture[]
}

export interface TimetableSheet {
  code:   string
  name:   string
  days:   { title: string; note: string | null; directions: SheetDirection[] }[]
  legend: TripNote[]
}

const DIRECTIONS: BandDirection[] = ['OUTBOUND', 'INBOUND', 'CIRCULAR']
const STOP_PATTERN_NOTE = { LIMITED: 'Semiexpressa', EXPRESS: 'Expressa' } as const

// A variant is printed on the side its bus is caught: leaving from the base line's terminal of the
// opposite direction, or from neither but heading to the terminal its own direction leaves from,
// it goes on the other side — the OSO's rule (markVariantTrips in oso-assembler.ts).
function sideOf(trip: SheetTrip, baseLineId: string, baseOrigin: Partial<Record<BandDirection, string>>): BandDirection {
  if (trip.lineId === baseLineId || trip.direction === 'CIRCULAR') return trip.direction
  const opposite = trip.direction === 'OUTBOUND' ? 'INBOUND' : 'OUTBOUND'
  const own      = baseOrigin[trip.direction]
  const other    = baseOrigin[opposite]
  if (trip.originId === own) return trip.direction
  return trip.originId === other || trip.destinationId === own ? opposite : trip.direction
}

export function buildTimetableSheet(
  // the base line first, then its variants
  family:     SheetLine[],
  baseOrigin: Partial<Record<BandDirection, string>>,
  dayTypes:   SheetDayType[],
): TimetableSheet {
  const [base, ...variants] = family
  const variantName = new Map(variants.map(v => [v.id, `${v.code} – ${v.name}`]))

  // a line with several routes in a direction, on any day, has them told apart on every day
  const routes = new Map<string, Set<string>>()
  for (const t of dayTypes.flatMap(d => d.trips)) {
    const key = `${t.lineId}|${t.direction}`
    routes.set(key, (routes.get(key) ?? new Set()).add(t.routeId))
  }

  const keyOf = new Map<string, string>()
  const note  = (text: string) => {
    if (!keyOf.has(text)) keyOf.set(text, noteKey(keyOf.size))
    return keyOf.get(text)!
  }
  const textsOf = (t: SheetTrip) => [...new Set([
    ...(variantName.has(t.lineId) ? [variantName.get(t.lineId)!] : []),
    ...(routes.get(`${t.lineId}|${t.direction}`)!.size > 1 ? [t.routeName] : []),
    ...(t.stopPattern === 'LOCAL' ? [] : [STOP_PATTERN_NOTE[t.stopPattern]]),
    ...(t.markings ?? []).map(m => m.legendText),
  ])]

  const days = dayTypes.map(({ title, note: dayNote, trips }) => ({
    title,
    note:       dayNote,
    directions: DIRECTIONS.flatMap((direction): SheetDirection[] => {
      const side = trips.filter(t => sideOf(t, base.id, baseOrigin) === direction)
        .sort((a, b) => a.departureMinutes - b.departureMinutes || a.routeName.localeCompare(b.routeName))
      if (side.length === 0) return []
      const plain   = side.filter(t => textsOf(t).length === 0)
      const origins = new Set((plain.length ? plain : side).map(t => t.origin))
      // two buses leaving together are one departure to who is waiting
      const departures = new Map(side.map((t): [string, SheetDeparture] => {
        const notes = textsOf(t).map(note)
        return [`${t.departureMinutes}|${notes.join()}`, { minutes: t.departureMinutes, notes }]
      }))
      return [{ direction, origin: origins.size === 1 ? [...origins][0] : null, departures: [...departures.values()] }]
    }),
  }))

  return { code: base.code, name: base.name, days, legend: [...keyOf].map(([text, key]) => ({ key, text })) }
}

const WEEKDAY = ['Segunda-feira', 'Terça-feira', 'Quarta-feira', 'Quinta-feira', 'Sexta-feira', 'Sábado', 'Domingo']
// the register is in capitals, without accents
const SPECIAL_NAME: Record<string, string> = { FERIAS: 'férias' }

interface NamedDayType { name: string; pattern: DayTypePattern | null }

// how the passenger calls the day type; a special one is named after the one it takes the place of
export function dayTypeTitle({ name, pattern }: NamedDayType, replaces?: NamedDayType | null): string {
  if (replaces) return `${dayTypeTitle(replaces)} (${SPECIAL_NAME[name] ?? name.toLowerCase()})`
  if (pattern?.type === 'weekdays') {
    if (pattern.days.length === 1) return WEEKDAY[pattern.days[0] - 1]
    if ([...pattern.days].sort().join() === '1,2,3,4,5') return 'Dias úteis'
  }
  const text = SPECIAL_NAME[name] ?? name.toLowerCase()
  return text.charAt(0).toUpperCase() + text.slice(1)
}
