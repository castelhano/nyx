import { z } from 'zod'
import { CREW_ROLES } from './duty.schema'

// "Gerar escala" — the real roster generator of one empresa and role over a horizon of days
// (docs/architecture/transit/rostering.md).

const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data inválida')

export const ROSTER_MAX_HORIZON_DAYS = 31

// a plantão asked for the generation: `count` of them on `date` (null: every day of the period),
// from start to end (minutes, past 24h allowed) at the locality
export const rosterExtraStandbySchema = z.object({
  date:         isoDay.nullable().default(null),
  startMinutes: z.number().int().min(0).max(1439),
  endMinutes:   z.number().int().min(1).max(2879),
  localityId:   z.uuid().nullable().default(null),
  count:        z.number().int().min(1).max(99),
}).refine(t => t.endMinutes > t.startMinutes, { message: 'O fim do plantão deve ser depois do início', path: ['endMinutes'] })
export type RosterExtraStandby = z.infer<typeof rosterExtraStandbySchema>

// a compensation that left the crew member this far below zero is flagged
export const ROSTER_COMP_TOLERANCE = 180

export const rosterGeneratorParamsSchema = z.object({
  branchId: z.uuid(),
  role:     z.enum(CREW_ROLES).default('DRIVER'),
  from:     isoDay,
  to:       isoDay,
  // the period load drives who works (loadDeficit); off: overtime vs. preference (overtimePref)
  ensureMonthlyLoad:     z.boolean().default(true),
  // redoes the days' vehicles after the crew (every block's car released first)
  vehicles:              z.boolean().default(true),
  // also redo the PUBLISHED days (never the CLOSED ones) — changing as little as it can
  // (range.publishedChanges); each change is logged on the day
  includePublished:      z.boolean().default(false),
  // plantões beyond the reserve targets, for this generation — filled like the others
  extraStandby:          z.array(rosterExtraStandbySchema).default([]),
  // whoever is left over on a day gets a folga compensada — the crew members with the most hours
  // in the hour bank are the ones left over (the previous month's balance first)
  compensate:            z.boolean().default(false),
}).refine(p => p.from <= p.to, { message: 'O fim do período deve ser depois do início', path: ['to'] })

export type RosterGeneratorParams = z.infer<typeof rosterGeneratorParamsSchema>

// one crew member's figures in a proposal
export interface RosterMemberStat {
  crewMemberId: string
  code:         string
  name:         string
  // days with a duty in the horizon (fixed ones included)
  workedDays:   number
  dayOffs:      number
  // load window = load period start .. horizon end
  workedMinutes: number
  targetMinutes: number
  changes:      number
  // % of the trip minutes on preferred lines (graded) — null without preferred lines
  prefShare:    number | null
  warnings:     number
}

export interface RosterProposalSummary {
  score:      number
  // unfloored, what the search compares
  rawScore:   number
  duties:     number
  assigned:   number
  unassigned: number
  // assignments that break a WARN rule
  warnings:   number
  dayOffs:    number
  days:       { date: string; duties: number; assigned: number; free: number }[]
  members:    RosterMemberStat[]
  // the most duties the crew can cover (per day, by the fixed rules) — coverage can't go above
  bound:      number
  // why the duties without a crew member have none, grouped
  shortage:   RosterShortage[]
  // includePublished: the crew members whose duty changes on a PUBLISHED day
  publishedChanges: RosterPublishedChange[]
  // the plantões among the duties (reserveTargets) — filled with who's left over
  standby:    { duties: number; assigned: number }
  // compensate: the folgas compensadas given, the hours they take off the bank, and those that
  // left the crew member more than ROSTER_COMP_TOLERANCE below zero
  compensation: RosterCompensation | null
  // how good the proposal is, and the same for the current allocation (null: nothing allocated)
  quality:    RosterQuality
  current:    RosterQuality | null
}

// what measures a roster's quality over the horizon
export interface RosterQuality {
  // worked days whose previous duty (same crew plan) is known, and those keeping it
  keptTable:      { kept: number; days: number }
  // table changes inside the horizon, and the crew members with any
  changes:        number
  changedMembers: number
  // % of the duties (crew members with preferred lines) on the main preferred line / on any — null: none has
  prefMain:       number | null
  prefAny:        number | null
  // crew members below 97% of their load (load window), of those with one
  belowLoad:      number
  withLoad:       number
  // average minutes away from the shift's ideal start/end
  shiftDev:       number | null
  warnings:       number
  // duties with preferred crew members: worked by the 1st / by anyone listed
  pinned:         { duties: number; first: number; listed: number }
  // worked days of crew members with a preferred vehicle, and those on it — only on the actual
  // roster (vehicles are assigned on accept, a proposal has none)
  fixedCar?:      { met: number; days: number }
}

export interface RosterCompensation {
  days:    number
  minutes: number
  // free days left without one (a holiday, a crew member outside the hour bank, not next to a day
  // off with compAdjacency REQUIRE)
  idle:    number
  // the crew members' folga compensada requests (REQUESTED) in the horizon, and the ones given
  requests: { asked: number; met: number }
  // requests in the days after the horizon whose crew member was held back for them
  reserved: number
  alerts:  { crewMemberId: string; code: string; name: string; date: string; before: number; after: number }[]
}

export interface RosterPublishedChange {
  crewMemberId: string
  code:         string
  name:         string
  date:         string
}

// duties left without a crew member for the same reason (and shift)
export interface RosterShortage {
  reason:   string
  shift:    string | null
  dutyIds:  string[]
  // crew members who could take them but are on their rest pattern's day off ("1234 Fulano")
  couldCover: string[]
}
