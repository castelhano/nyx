import { Module } from '@nestjs/common'
import { CaslModule } from '../../../auth/casl.module'
import { CittatiModule } from '../../integrations/cittati/cittati.module'
import { ProdataModule } from '../../integrations/prodata/prodata.module'
import { LineModule } from '../network/line/line.module'
import { DemandReviewController } from './demand-review.controller'
import { DemandReviewService } from './demand-review.service'

@Module({
  imports:     [CaslModule, CittatiModule, ProdataModule, LineModule],
  controllers: [DemandReviewController],
  providers:   [DemandReviewService],
})
export class DemandReviewModule {}
