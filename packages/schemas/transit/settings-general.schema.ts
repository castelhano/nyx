import { z } from 'zod'
import { withMeta } from '../with-meta'

export const generalSettingsSchema = withMeta(z.object({
  operationalDayStartHour:        z.number().int().min(0).max(6).default(3),
  demandModifier:                 z.number().min(0.5).max(3.0).default(1.0),
  // when true, persisting a change to a route's primary trajectory (reprocess,
  // or the route becoming isPrimary) auto-syncs TransitLine.metrics.extensionKm
  // for that direction
  propagateExtensionToOfficialKm: z.boolean().default(true),
  suggestThresholdM:              z.number().int().min(1).max(1000).default(300),
  // multiplier applied to OSRM-reported durations when (re)generating the travel-time
  // matrix — compensates for OSRM's free-flow estimate running faster than real traffic
  baseSpeedRatio:                 z.number().min(0.5).max(3.0).default(1.1),
  // most searches a solver generation runs side by side (one worker thread each); the engine
  // never goes past the server's cores − 1 (at least 1), whatever is set here
  solverMaxSearches:              z.number().int().min(1).max(16).default(4),
  // two localities this close by the travel matrix (km) are one place — e.g. two platforms of a
  // terminal: a vehicle goes on from one to the other without a displacement; 0 turns it off
  sameLocalityMaxKm:              z.number().min(0).max(2).default(0.3),
  // IntervalType used when auto-detecting long gaps between block events (import,
  // Finalizar Plano) and converting them into a BlockInterval — see
  // docs/proposal/plan_block_interval_autodetect_v1.md
  defaultIntervalTypeId: z.uuid().nullable().optional().meta({
    label:      'Tipo de Intervalo Padrão (detecção automática)',
    widget:     'select',
    resource:   'interval-type',
    domain:     'transit',
    labelField: 'name',
  }),
}), {
  // Servido junto de Planning/Schedule pela página custom `transit/settings` — não deve
  // aparecer como resource próprio no sidebar/discovery.
  label:  'Configurações Gerais',
  hidden: true,
})

export type GeneralSettings = z.infer<typeof generalSettingsSchema>
