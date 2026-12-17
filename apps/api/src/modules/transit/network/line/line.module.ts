import { Module } from '@nestjs/common'
import { LineController } from './line.controller'
import { LineService } from './line.service'
import { CaslModule } from '../../../../auth/casl.module'
import { CittatiModule } from '../../../integrations/cittati/cittati.module'

@Module({
  imports:     [CaslModule, CittatiModule],
  controllers: [LineController],
  providers:   [LineService],
  exports:     [LineService],
})
export class LineModule {}
