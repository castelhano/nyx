import { Injectable, NotFoundException } from '@nestjs/common'
import { renderToBuffer } from '@react-pdf/renderer'
import { PrismaService } from '../../../../../prisma/prisma.service'
import { VehiclePlanService } from '../vehicle-plan.service'
import { loadLineReport } from './line-report.data'
import { LineReportDocument } from './line-report.document'

@Injectable()
export class LineReportService {
  constructor(
    private readonly prisma:       PrismaService,
    private readonly vehiclePlans: VehiclePlanService,
  ) {}

  // `compare` adds the page against the plan in force — left out when there is none to compare with
  async render(vehiclePlanId: string, lineId: string, { compare = false } = {}): Promise<{ file: Buffer; filename: string }> {
    const [data, current] = await Promise.all([
      this.load(vehiclePlanId, lineId),
      compare ? this.loadCurrent(vehiclePlanId, lineId) : null,
    ])
    if (!data) throw new NotFoundException('A linha não tem viagens neste plano')
    // plano-309-sabado.pdf: plain characters only, it goes in a header
    const name = `plano-${data.lines[0].code}-${data.dayType}`.normalize('NFD').replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-').toLowerCase()
    return {
      file:     await renderToBuffer(<LineReportDocument data={data} current={current} generatedAt={new Date()} />),
      filename: `${name}.pdf`,
    }
  }

  private load(vehiclePlanId: string, lineId: string) {
    return loadLineReport(this.prisma, (planId, id) => this.vehiclePlans.getLineHourlySeries(planId, id), vehiclePlanId, lineId)
  }

  // only a draft is a proposal: the plan in force has nothing to be compared with, and neither
  // does one already replaced
  private async loadCurrent(vehiclePlanId: string, lineId: string) {
    const plan = await this.prisma.vehiclePlan.findUnique({ where: { id: vehiclePlanId }, select: { status: true, scopeId: true, dayTypeId: true } })
    if (plan?.status !== 'DRAFT') return null
    const active = await this.prisma.vehiclePlan.findFirst({
      where:  { status: 'ACTIVE', scopeId: plan.scopeId, dayTypeId: plan.dayTypeId },
      select: { id: true },
    })
    return active && this.load(active.id, lineId)
  }
}
