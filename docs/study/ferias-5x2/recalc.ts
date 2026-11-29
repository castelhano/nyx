import { PrismaService } from '../../../apps/api/src/prisma/prisma.service'
import { TransitGeneralConfigService } from '../../../apps/api/src/modules/transit/settings/transit-general-config.service'
import { TransitPlanningConfigService } from '../../../apps/api/src/modules/transit/settings/transit-planning-config.service'
import { TransitCrewConfigService } from '../../../apps/api/src/modules/transit/settings/transit-crew-config.service'
import { JobService } from '../../../apps/api/src/modules/core/job/job.service'
import { CrewPlanService } from '../../../apps/api/src/modules/transit/timetabling/crew-plan/crew-plan.service'
import { VehiclePlanService } from '../../../apps/api/src/modules/transit/timetabling/vehicle-plan/vehicle-plan.service'

// Recalculates the study's vehicle plan and its crew plans, then prints their issues.
const PLAN = '56582ce1-51e5-4876-9776-bed5b473319b'
async function main() {
  const prisma = new PrismaService()
  const crewPlans = new CrewPlanService(prisma, new TransitCrewConfigService(prisma))
  const vehiclePlans = new VehiclePlanService(
    prisma, new TransitGeneralConfigService(prisma), new TransitPlanningConfigService(prisma), new TransitCrewConfigService(prisma), new JobService(prisma), crewPlans,
  )
  await vehiclePlans.recalculate(PLAN)
  const cps = await prisma.crewPlan.findMany({ where: { vehiclePlanId: PLAN }, select: { id: true } })
  for (const c of cps) await crewPlans.recalculate(c.id)
  const plan = await prisma.vehiclePlan.findUniqueOrThrow({ where: { id: PLAN }, select: { summary: true } })
  console.log('plan', JSON.stringify(plan.summary))
  const blocks = await prisma.vehicleBlock.findMany({ where: { vehiclePlanId: PLAN, hasIssues: true }, select: { blockNumber: true, issues: true } })
  for (const b of blocks) console.log('block', b.blockNumber, JSON.stringify(b.issues))
  for (const c of cps) {
    const cp = await prisma.crewPlan.findUniqueOrThrow({ where: { id: c.id }, select: { summary: true } })
    const s = cp.summary as Record<string, unknown>
    console.log('crew', JSON.stringify({ ...s, byLine: undefined, uncovered: s.uncovered }))
    const duties = await prisma.duty.findMany({ where: { crewPlanId: c.id, hasIssues: true }, select: { dutyNumber: true, kind: true, issues: true, summary: true } })
    const codes: Record<string, number> = {}
    for (const d of duties) for (const i of (d.issues as { code: string; severity: string }[])) codes[i.code + ':' + i.severity] = (codes[i.code + ':' + i.severity] ?? 0) + 1
    console.log('duty issues', duties.length, JSON.stringify(codes))
  }
  await prisma.$disconnect()
}
main().catch(err => { console.error(err); process.exit(1) })
