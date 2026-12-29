import { z } from 'zod'

// The weekly day-off workbook (docs/architecture/transit/day-off-plan.md)
export const DAY_OFF_MAX_PERIOD_DAYS = 62

const day = z.iso.date('Data inválida')
const daysBetween = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / 86_400_000

export const dayOffPlanSchema = z.object({
  branchIds: z.array(z.uuid()).min(1, 'Marque ao menos uma filial'),
  // the period the quota is worked out for, both ends included
  from:      day,
  to:        day,
  // the Monday of the week being planned
  weekStart: day.refine(d => new Date(`${d}T00:00:00Z`).getUTCDay() === 1, 'A semana começa na segunda-feira'),
}).refine(d => d.from <= d.to, 'O fim do período é antes do início')
  .refine(d => daysBetween(d.from, d.to) < DAY_OFF_MAX_PERIOD_DAYS, `Período de até ${DAY_OFF_MAX_PERIOD_DAYS} dias`)
  .refine(d => d.weekStart <= d.to && daysBetween(d.weekStart, d.from) <= 6, 'A semana planejada está fora do período')
export type DayOffPlanDto = z.infer<typeof dayOffPlanSchema>
