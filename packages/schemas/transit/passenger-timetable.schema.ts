import { z } from 'zod'

// "Horários corridos": the passenger's departure sheet (docs/architecture/transit/passenger-timetable.md).

const dayString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)

export const passengerTimetableRequestSchema = z.object({
  scopeId:    z.uuid(),
  // the plans printed are the ones in force on this day
  date:       dayString,
  dayTypeIds: z.array(z.uuid()).min(1),
  lineIds:    z.array(z.uuid()).min(1),
})

export type PassengerTimetableRequest = z.infer<typeof passengerTimetableRequestSchema>

export interface PassengerTimetableDayType {
  id:        string
  name:      string
  // the plan in force on the day; null when there is none, and the day type can't be printed
  plan:      { description: string | null; validFrom: string | null } | null
  // special day types (Férias, Especial): the day type whose place they take on the sheet
  replacesId: string | null
  // regular day types always; special ones when the calendar has them on the day
  isDefault: boolean
}

export interface PassengerTimetableLine {
  id:         string
  code:       string
  name:       string
  // the variants printed on the same sheet
  variants:   { id: string; code: string; name: string }[]
  // day types the line or a variant runs on
  dayTypeIds: string[]
}

export interface PassengerTimetableOptions {
  scopes:   { id: string; name: string }[]
  scopeId:  string | null
  dayTypes: PassengerTimetableDayType[]
  lines:    PassengerTimetableLine[]
}
