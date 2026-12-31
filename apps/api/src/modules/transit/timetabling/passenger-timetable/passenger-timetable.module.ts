import { Module } from '@nestjs/common'
import { CaslModule } from '../../../../auth/casl.module'
import { PassengerTimetableController } from './passenger-timetable.controller'
import { PassengerTimetableService } from './passenger-timetable.service'

@Module({
  imports:     [CaslModule],
  controllers: [PassengerTimetableController],
  providers:   [PassengerTimetableService],
})
export class PassengerTimetableModule {}
