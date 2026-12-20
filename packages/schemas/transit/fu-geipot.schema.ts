import { z } from 'zod'
import '../zod-meta'

// FU (fator de utilização) by the GEIPOT method — computed, never persisted. See
// docs/architecture/transit/fu-geipot.md

// The workbook's tabs, in its order
export const FU_COMPANIES = ['RC', 'VPAR', 'CB', 'IT'] as const
export type FuCompany = typeof FU_COMPANIES[number]
export const FU_COMPANY_NAMES: Record<FuCompany, string> = { RC: 'Rápido Cuiabá', VPAR: 'VPAR', CB: 'Caribus', IT: 'Integração' }
// the ones with plans here; the others only have the source CITTATI
export const FU_PLANNED_COMPANIES: FuCompany[] = ['RC', 'VPAR']

export type FuRegime   = '5x2' | '6x1'
export type FuDayGroup = 'DU' | 'SAB' | 'DOM'

// Vehicles extended until each piece of work holds whole shifts
export const fuExtensionSchema = z.object({
  // up to this between two pieces, the same driver waits for the vehicle
  maxGapMinutes:   z.number().int().min(0).max(480),
  // accepted per driver before another one is called for
  overtimeMinutes: z.number().int().min(0).max(240),
})
export type FuExtension = z.infer<typeof fuExtensionSchema>

export const FU_EXTENSION_DEFAULTS: FuExtension = { maxGapMinutes: 120, overtimeMinutes: 120 }

const day = z.iso.date('Data inválida')

export const fuGeipotRequestSchema = z.object({
  scopeId:   z.uuid('Escopo inválido'),
  month:     z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Mês inválido'),
  companies: z.array(z.object({
    company: z.enum(FU_COMPANIES),
    source:  z.enum(['PLAN', 'CITTATI']),
  })).min(1, 'Marque ao menos uma empresa')
    .refine(c => new Set(c.map(x => x.company)).size === c.length, 'Empresa repetida'),
  // the day of each type read for the companies on CITTATI; none needed without them
  cittatiDates: z.object({ DU: day, SAB: day, DOM: day }).nullable(),
  // null: the vehicles' real use
  extension: fuExtensionSchema.nullable(),
})
export type FuGeipotRequest = z.infer<typeof fuGeipotRequestSchema>
export type FuSource        = FuGeipotRequest['companies'][number]['source']

// the suggested days; null: Cittati has no timetable for that day type in the month
export type FuCittatiDates = Record<FuDayGroup, string | null>

export interface FuFigures {
  peak: number
  fu:   number
}

export interface FuCompanyResult {
  company:  FuCompany
  name:     string
  source:   FuSource
  // what each day type was counted on: a plan and its start, or the day read on Cittati
  basis:    Record<FuDayGroup, string | null>
  // null: no vehicle on a working day
  figures:  Record<FuRegime, FuFigures | null>
  warnings: string[]
}

export interface FuGeipotResult {
  companies: FuCompanyResult[]
  system:    Record<FuRegime, FuFigures | null>
}
