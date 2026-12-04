import { Module } from '@nestjs/common'
import { CalendarExceptionController } from './calendar-exception.controller'
import { CalendarExceptionService } from './calendar-exception.service'
import { CaslModule } from '../../../../auth/casl.module'
import { DayTypeModule } from '../day-type/day-type.module'

@Module({
  imports:     [CaslModule, DayTypeModule],
  controllers: [CalendarExceptionController],
  providers:   [CalendarExceptionService],
  exports:     [CalendarExceptionService],
})
export class CalendarExceptionModule {}
