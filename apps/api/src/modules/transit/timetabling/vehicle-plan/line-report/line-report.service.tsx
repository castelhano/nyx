import { Injectable } from '@nestjs/common'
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

  async render(vehiclePlanId: string, lineId: string): Promise<Buffer> {
    const data = await loadLineReport(this.prisma, id => this.vehiclePlans.getLineHourlySeries(vehiclePlanId, id), vehiclePlanId, lineId)
    return renderToBuffer(<LineReportDocument data={data} generatedAt={new Date()} />)
  }
}
