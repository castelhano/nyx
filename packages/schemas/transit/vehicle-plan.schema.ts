import { z } from 'zod'
import '../zod-meta'
import { withMeta } from '../with-meta'

// Constraints shape for a generated plan
export interface VehiclePlanConstraints {
  locked?: true    // entire plan is frozen — solver will not touch it in future runs
  // trip group (bundleId) → the crew members who should work it, in order: the crew solver builds
  // its duty within the first one's shift, and the roster generator prefers them on it
  bundleCrew?: Record<string, string[]>
}

export const vehiclePlanSummarySchema = z.object({
  fleetCount:        z.number(),
  score:             z.number(),
  deadrunKm:         z.number(),
  productiveKm:      z.number(),
  totalKm:           z.number(),
  deadrunMinutes:    z.number(),
  productiveMinutes: z.number(),
  totalMinutes:      z.number(),
  // the whole plan's fleet per band — vehicles in service (out of the depot, not in a planned
  // pause), each once however many lines it runs: the most at once in the peaks, the fewest in
  // the off-peak (planPeakFleets). Missing until the plan is recalculated
  peakFleetMorning:   z.number().optional(),
  peakFleetAfternoon: z.number().optional(),
  peakFleetOffPeak:   z.number().optional(),
  // the vehicles in service at the plan's peak minute, each counted for one line (peakFleetByLine)
  // — sums to the larger peak. Missing until the plan is recalculated
  peakFleetByLine: z.array(z.object({ lineId: z.string(), fleet: z.number() })).optional(),
  // the same peaks over one operator's blocks only, byLine at that operator's own peak minute.
  // Missing until the plan is recalculated
  peakFleetByBranch: z.array(z.object({
    branchId:           z.string().nullable(),
    peakFleetMorning:   z.number(),
    peakFleetAfternoon: z.number(),
    byLine:             z.array(z.object({ lineId: z.string(), fleet: z.number() })).optional(),
  })).optional(),
  errors: z.object({
    missingMatrix: z.array(z.object({ origin: z.string(), destination: z.string() })),
  }).optional(),
})
export type VehiclePlanSummary = z.infer<typeof vehiclePlanSummarySchema>

export const vehiclePlanLineSummarySchema = z.object({
  fleetSize:             z.number(),
  dailyTrips:            z.number(),
  operatingHours:        z.number(),
  dailyKm:               z.number(),
  avgSpeed:              z.number(),
  // null: no demand recorded for the line on the plan's day type (the same for the bands and
  // peakPassengersPerHour)
  occupancyIndex:        z.number().nullable(),
  // occupancy within each band (bandOccupancy, by hour of departure) — also null when no trip
  // departs in it. Missing until the plan is recalculated
  occupancyMorning:      z.number().nullable().optional(),
  occupancyOffPeak:      z.number().nullable().optional(),
  occupancyAfternoon:    z.number().nullable().optional(),
  serviceFrequencyIndex: z.number(),
  peakPassengersPerHour: z.number().nullable(),
  // Actual headway (avg gap between consecutive departures, per direction then
  // averaged) within each band — from this plan's own scheduled trips, unlike
  // TransitLine.metrics.windows (the registered target, identical across plans).
  // null when the band has fewer than 2 departures to measure a gap from.
  peakMorningInterval:   z.number().nullable(),
  peakAfternoonInterval: z.number().nullable(),
  offPeakInterval:       z.number().nullable(),
  // Vehicles in service on the line within each band — in its trips or in the layover
  // between two of them, pauses left out: the most at once in the peaks, the fewest in
  // the off-peak (bandFleets in plan-scoring.calc.ts) — DOP's "frota por pico".
  peakFleetMorning:      z.number(),
  peakFleetAfternoon:    z.number(),
  peakFleetOffPeak:      z.number(),
  // Idle (deadrun) km rated to this line — ACCESS/RETURN proportional to the
  // line's share of each block's productive km, DISPLACEMENT split between the
  // two trips it connects (100% when same line, 50/50 otherwise). idlePct =
  // idleKm / (idleKm + dailyKm) — see idle-km-rateio.calc.ts.
  idleKm:                z.number(),
  idlePct:               z.number(),
  // Km (produtiva + ociosa) desta linha rateada por empresa (VehicleBlock.branchId)
  // — cada bloco pertence 100% a uma única empresa, então não há rateio entre
  // empresas, só a soma dos blocos dessa linha agrupada por branchId. Blocos sem
  // branchId caem no bucket 'unassigned'.
  byBranch: z.array(z.object({
    branchId:    z.string().nullable(),
    kmProdutiva: z.number(),
    kmOciosa:    z.number(),
    // this branch's trips on the line and its blocks (vehicles) that run the line
    trips:       z.number(),
    fleet:       z.number(),
  })),
  score:                 z.number(),
})
export type VehiclePlanLineSummary = z.infer<typeof vehiclePlanLineSummarySchema>

export const vehiclePlanSchema = withMeta(
  z.object({
    id: z.uuid().meta({listVisibility: 'hidden'}),

    scopeId: z.uuid().meta({
      label:          'Escopo',
      widget:         'select',
      resource:       'scope',
      domain:         'transit',
      labelField:     'name',
      listVisibility: 'visible',
      filter:         { type: 'relation', endpoint: 'transit/scope', labelField: 'name' },
      keybind:        'c',
    }),

    dayTypeId: z.uuid().meta({
      label:          'Tipo de Dia',
      widget:         'select',
      resource:       'day-type',
      domain:         'transit',
      labelField:     'name',
      listVisibility: 'visible',
      filter:         { type: 'relation', endpoint: 'transit/day-type', labelField: 'name' },
      keybind:        'd',
    }),

    // special plans only (day type without pattern): the conventional day type whose OSOs its
    // lines may also pin — docs/architecture/transit/day-types.md
    baseDayTypeId: z.uuid().nullable().optional().meta({
      label:          'Tipo de Dia Base',
      widget:         'select',
      resource:       'day-type',
      domain:         'transit',
      labelField:     'name',
      listVisibility: 'hidden',
      helpText:       'Só em Férias/Especial: o tipo de dia cujas OSOs as linhas podem continuar usando.',
      keybind:        'a',
    }),

    // filter only — plans whose scope the branch operates (ScopeOperator), see VehiclePlanService
    branchId: z.uuid().optional().meta({
      label:          'Operadora',
      listVisibility: 'never',
      showInForm:     false,
      sortable:       false,
      computed:       true,
      filter:         { type: 'relation', endpoint: 'core/branch', labelField: 'name' },
      keybind:        'o',
    }),

    description: z.string().optional().meta({
      label:          'Descrição',
      listVisibility: 'visible',
      className:      'md:w-1/3',
      keybind:        'e',
    }),

    status: z.enum(['DRAFT', 'ACTIVE', 'SUPERSEDED']).default('DRAFT').meta({
      label:          'Status',
      listVisibility: 'visible',
      filter:         true,
      className:      'md:w-44',
      defaultValue:   'DRAFT',
      keybind:        's',
      widget:         'badge',
      optionLabels: {
        DRAFT:      'Rascunho',
        ACTIVE:     'Ativo',
        SUPERSEDED: 'Substituído',
      },
      optionColors: {
        DRAFT:      'warning',
        ACTIVE:     'success',
        SUPERSEDED: 'muted',
      },
    }),

    // filter only — hides what already ended, see VehiclePlanService
    isCurrent: z.boolean().optional().meta({
      label:          'Situação',
      listVisibility: 'never',
      showInForm:     false,
      sortable:       false,
      computed:       true,
      filter:         { type: 'boolean', allLabel: 'Todos', trueLabel: 'Vigentes', falseLabel: 'Histórico' },
    }),

    validFrom: z.date().optional().nullable().meta({
      label:          'Vigência Início',
      showInForm:     false,
      listVisibility: 'visible',
    }),

    validTo: z.date().optional().nullable().meta({
      label:          'Vigência Fim',
      showInForm:     false,
      listVisibility: 'visible',
    }),

    settings: z.record(z.string(), z.unknown()).optional().meta({
      label:          'Configuração personalizada',
      listVisibility: 'never',
      showInForm:     false,
    }),

    // populated by solver; shape: { fleetCount, score, deadrunKm, productiveKm, totalHours, ... }
    summary: z.record(z.string(), z.unknown()).optional().meta({
      label:          'Resumo',
      listVisibility: 'never',
      showInForm:     false,
    }),

    generatedAt: z.date().optional().meta({
      label:          'Gerado em',
      listVisibility: 'visible',
      showInForm:     false,
    }),

    constraints: z.record(z.string(), z.unknown()).optional().meta({
      label:          'Restrições',
      listVisibility: 'never',
      showInForm:     false,
    }),

    createdAt: z.date().meta({ showInForm: false, listVisibility: 'never' }),
    updatedAt: z.date().meta({ showInForm: false, listVisibility: 'never' }),
  }),
  {
    label:       'Planejamento',
    labelPlural: 'Planejamentos',
    featured:    3,
    nameField:   'status',
    icon:        'LayoutList',
    defaultSort: { field: 'generatedAt', order: 'desc' },
    defaultFilters: { isCurrent: 'true' },
    rowActions: [
      {
        action:     'duplicate',
        label:      'Duplicar',
        icon:       'Copy',
        permission: 'create',
        method:     'POST',
        endpoint:   (row) => `/transit/vehicle-plan/${row.id}/duplicate`,
        opensCreated: true,
      },
      {
        // asks for the day type, so it opens the plan with the modal — conventional plans only
        // (no base): docs/architecture/transit/day-types.md
        action:      'duplicate-special',
        label:       'Duplicar como dia especial',
        icon:        'Copy',
        permission:  'create',
        href:        (row) => `/transit/vehicle-plan/${row.id}?duplicateSpecial=1`,
        visibleWhen: { field: 'baseDayTypeId', value: null },
      },
      {
        // Sem visibleWhen — disponível em qualquer status, inclusive ACTIVE (ao
        // contrário das demais rowActions abaixo, restritas a DRAFT).
        action:     'recalculate',
        label:      'Recalcular',
        icon:       'RefreshCw',
        permission: 'update',
        method:     'POST',
        endpoint:   (row) => `/transit/vehicle-plan/${row.id}/recalculate`,
      },
      {
        action:      'import',
        label:       'Importar',
        icon:        'Upload',
        permission:  'update',
        visibleWhen: { field: 'status', value: 'DRAFT' },
      },
      {
        action:      'delete',
        label:       'Excluir',
        icon:        'Trash2',
        variant:     'destructive',
        permission:  'delete',
        visibleWhen: { field: 'status', value: 'DRAFT' },
      },
    ],
  },
)

export const createVehiclePlanSchema = vehiclePlanSchema.omit({ id: true, createdAt: true, updatedAt: true })
export const updateVehiclePlanSchema  = createVehiclePlanSchema.partial()

export type VehiclePlan          = z.infer<typeof vehiclePlanSchema>
export type CreateVehiclePlanDto = z.infer<typeof createVehiclePlanSchema>
export type UpdateVehiclePlanDto = z.infer<typeof updateVehiclePlanSchema>
