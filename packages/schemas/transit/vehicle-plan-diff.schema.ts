import { z } from 'zod'
import { tripMarkingSchema } from './trip-marking.schema'
import { vehicleTypeSchema } from './vehicle-type'

// Single transactional diff for the Gantt "Salvar" flow — VehiclePlanService.applyDiff
// applies all of it inside one prisma.$transaction, closing with recalculate() before
// commit. Mirrors PendingAddEntry (apps/web/.../AddTripModal.tsx) for the `adds` shape,
// so the frontend can serialize its pending state as-is. See docs/proposal/
// vehicle-plan-summary-score-consolidation.md §2.4.

const localityRefSchema = z.object({ id: z.string(), name: z.string() })

const pendingAddTripSchema = z.object({
  _kind:               z.literal('trip'),
  _tempId:             z.string(),
  routeId:             z.string(),
  blockId:             z.string(),   // 'new' | 'pending:<tempId>' | real block id
  departureMinutes:    z.number(),
  arrivalMinutes:      z.number(),
  requiredVehicleType: vehicleTypeSchema.optional(),
  stopPattern:         z.enum(['LOCAL', 'LIMITED', 'EXPRESS']).optional(),
  access: z.object({ localityId: z.string(), travelMinutes: z.number() }).optional(),
  return: z.object({ localityId: z.string(), travelMinutes: z.number() }).optional(),
  // blockId 'new': the new block's depot, empresa and vehicle type as proposed (an OSO loaded
  // through the solver's line stage) — absent: the server picks them (resolveOrCreateBlock)
  newBlock: z.object({ depotId: z.string(), branchId: z.string().nullable(), vehicleType: vehicleTypeSchema }).optional(),
})

const pendingAddDeadrunSchema = z.object({
  _kind:               z.literal('deadrun'),
  _tempId:             z.string(),
  type:                z.enum(['ACCESS', 'RETURN']).optional(),   // absent = DISPLACEMENT
  blockTripId:         z.string().optional(),                     // required when type is ACCESS/RETURN
  originLocality:      localityRefSchema,
  destinationLocality: localityRefSchema,
  departureMinutes:    z.number(),
  arrivalMinutes:      z.number(),
  blockId:             z.string(),
})

const pendingAddIntervalSchema = z.object({
  _kind:            z.literal('break'),
  _tempId:          z.string(),
  intervalTypeId:   z.string(),
  departureMinutes: z.number(),
  arrivalMinutes:   z.number(),
  blockId:          z.string(),
})

export const pendingAddEntrySchema = z.discriminatedUnion('_kind', [
  pendingAddTripSchema,
  pendingAddDeadrunSchema,
  pendingAddIntervalSchema,
])
export type PendingAddEntryDto = z.infer<typeof pendingAddEntrySchema>

const timeUpdateSchema = z.object({
  id: z.string(), departureMinutes: z.number(), arrivalMinutes: z.number(),
  // trip group membership — same as tripUpdates.bundleId
  bundleId: z.string().nullable().optional(),
})

export const vehiclePlanDiffSchema = z.object({
  tripUpdates: z.array(z.object({
    id:               z.string(),
    departureMinutes: z.number().optional(),
    arrivalMinutes:   z.number().optional(),
    constraints:      z.object({ locked: z.array(z.string()).optional() }).nullable().optional(),
    markings:         z.array(tripMarkingSchema).nullable().optional(),
    notes:            z.string().nullable().optional(),
    stopPattern:      z.enum(['LOCAL', 'LIMITED', 'EXPRESS']).optional(),
    // only ever set by "Atualizar da OSO" (OSO → plano) — the Gantt has no editor for it
    requiredVehicleType: vehicleTypeSchema.nullable().optional(),
    // trip group: a new id groups the trips sharing it (validated by applyDiff), null ungroups
    bundleId:         z.string().nullable().optional(),
  })).default([]),
  // origin/destination only change via "Modificar depósito" (ACCESS origin / RETURN destination)
  deadrunUpdates:  z.array(timeUpdateSchema.extend({
    originLocalityId:      z.string().optional(),
    destinationLocalityId: z.string().optional(),
  })).default([]),
  intervalUpdates: z.array(timeUpdateSchema).default([]),
  tripDeletes:     z.array(z.string()).default([]),
  deadrunDeletes:  z.array(z.string()).default([]),
  intervalDeletes: z.array(z.string()).default([]),
  adds:            z.array(pendingAddEntrySchema).default([]),
  // Pins which approved LineSchedule version governs a line within this plan
  // (VehiclePlanLine.lineScheduleId) — travels with the rest of the diff so an OSO
  // switch (delete old trips + add new ones from the target schedule) only takes
  // effect atomically with the pin, never leaving the line pointed at a schedule
  // whose departures don't match what's actually persisted.
  lineSchedulePins: z.array(z.object({ lineId: z.string(), lineScheduleId: z.string() })).default([]),
  // Block-level patches, applied after adds/moves — id may be 'pending:<tempId>'.
  // branchId is reserved for a future bulk "Modificar empresa"; unused for now.
  blockUpdates: z.array(z.object({
    id:       z.string(),
    depotId:  z.string().optional(),
    branchId: z.string().optional(),
  })).default([]),
  // Trips (persisted, among tripUpdates) whose stopPattern/markings get copied onto the
  // matching departure (routeId + departureMinutes) of the line's pinned LineSchedule,
  // when it's DRAFT or APPROVED — the ones the user confirmed on Salvar
  // (docs/proposal/plan_oso_attribute_sync_v1.md).
  propagateTripIds: z.array(z.string()).default([]),
  // renumber every block of the plan by line, then by start (block-renumber.utils.ts) —
  // runs last, so blocks this diff creates get their place too
  renumberBlocks: z.boolean().default(false),
  moves: z.array(z.object({
    blockTripIds: z.array(z.string()),
    breakIds:     z.array(z.string()).default([]),
    deadrunIds:   z.array(z.string()).default([]),
    fromBlockId:  z.string(),   // may be 'pending:<tempId>' from an add above
    toBlockId:    z.string(),
  })).default([]),
})
export type VehiclePlanDiff = z.infer<typeof vehiclePlanDiffSchema>
