import 'dotenv/config'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PrismaService } from '../src/prisma/prisma.service'
import { TransitGeneralConfigService } from '../src/modules/transit/settings/transit-general-config.service'
import { TransitPlanningConfigService } from '../src/modules/transit/settings/transit-planning-config.service'
import { TransitCrewConfigService } from '../src/modules/transit/settings/transit-crew-config.service'
import { JobService } from '../src/modules/core/job/job.service'
import { CrewPlanService } from '../src/modules/transit/timetabling/crew-plan/crew-plan.service'
import { VehiclePlanService } from '../src/modules/transit/timetabling/vehicle-plan/vehicle-plan.service'
import { LineReportService } from '../src/modules/transit/timetabling/vehicle-plan/line-report/line-report.service'

// Writes the line report's PDF to disk so it can be inspected, same spirit as
// oso-render-debug.ts. Usage:
//   pnpm line-report:render <outDir> <vehiclePlanId> <lineCode...> [--compare]

const prisma = new PrismaService()

async function main() {
  const [outDir, planId, ...codes] = process.argv.slice(2).filter(a => a !== '--compare')
  const compare = process.argv.includes('--compare')
  if (codes.length === 0) {
    console.error('usage: pnpm line-report:render <outDir> <vehiclePlanId> <lineCode...> [--compare]')
    process.exit(1)
  }
  const crewConfig = new TransitCrewConfigService(prisma)
  const service = new LineReportService(prisma, new VehiclePlanService(
    prisma, new TransitGeneralConfigService(prisma), new TransitPlanningConfigService(prisma), crewConfig, new JobService(prisma),
    new CrewPlanService(prisma, crewConfig),
  ))
  for (const code of codes) {
    const line = await prisma.transitLine.findUniqueOrThrow({ where: { code }, select: { id: true } })
    const path = join(outDir, `plano-${code}.pdf`)
    const { file } = await service.render(planId, line.id, { compare })
    await writeFile(path, file)
    console.log(`wrote ${path}`)
  }
}

main().finally(() => prisma.$disconnect())
