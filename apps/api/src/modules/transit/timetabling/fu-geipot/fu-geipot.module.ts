import { Module } from '@nestjs/common'
import { CaslModule } from '../../../../auth/casl.module'
import { CittatiModule } from '../../../integrations/cittati/cittati.module'
import { DayTypeModule } from '../day-type/day-type.module'
import { FuGeipotController } from './fu-geipot.controller'
import { FuGeipotService } from './fu-geipot.service'

@Module({
  imports:     [DayTypeModule, CaslModule, CittatiModule],
  controllers: [FuGeipotController],
  providers:   [FuGeipotService],
})
export class FuGeipotModule {}
