import { Module } from '@nestjs/common'
import { CaslModule } from '../../../auth/casl.module'
import { TransitSettingsModule } from '../settings/transit-settings.module'
import { RestPatternController } from './rest-pattern/rest-pattern.controller'
import { RestPatternService } from './rest-pattern/rest-pattern.service'
import { CrewAbsenceTypeController } from './crew-absence-type/crew-absence-type.controller'
import { CrewAbsenceTypeService } from './crew-absence-type/crew-absence-type.service'
import { CrewRoleJobTitleController } from './crew-role-job-title/crew-role-job-title.controller'
import { CrewRoleJobTitleService } from './crew-role-job-title/crew-role-job-title.service'
import { CrewMemberController } from './crew-member/crew-member.controller'
import { CrewMemberService } from './crew-member/crew-member.service'
import { CrewMemberShiftController } from './crew-member/crew-member-shift.controller'
import { CrewMemberShiftService } from './crew-member/crew-member-shift.service'
import { CrewMemberLineController } from './crew-member/crew-member-line.controller'
import { CrewMemberLineService } from './crew-member/crew-member-line.service'
import { CrewOccurrenceController } from './crew-member/crew-occurrence.controller'
import { CrewOccurrenceService } from './crew-member/crew-occurrence.service'
import { DailyModule } from '../daily/daily.module'
import { VacationController } from './vacation/vacation.controller'
import { VacationService } from './vacation/vacation.service'
import { VacationReleaseService } from './vacation/vacation-release.service'
import { GlobusModule } from '../../integrations/globus/globus.module'
import { GlobusCrewSource } from '../../integrations/globus/globus-crew.source'
import { CrewSyncController } from './crew-sync/crew-sync.controller'
import { CrewSyncService } from './crew-sync/crew-sync.service'
import { DayOffPlanController } from './day-off-plan/day-off-plan.controller'
import { DayOffPlanService } from './day-off-plan/day-off-plan.service'
import { CREW_SOURCES } from './crew-sync/crew-sync.source'

// Crew members' operational profile — the real roster's master data
@Module({
  imports:     [CaslModule, TransitSettingsModule, DailyModule, GlobusModule],
  controllers: [RestPatternController, CrewAbsenceTypeController, CrewRoleJobTitleController, DayOffPlanController, CrewMemberController, CrewMemberShiftController, CrewMemberLineController, CrewOccurrenceController, VacationController, CrewSyncController],
  providers:   [RestPatternService, CrewAbsenceTypeService, CrewRoleJobTitleService, CrewMemberService, CrewMemberShiftService, CrewMemberLineService, CrewOccurrenceService, VacationReleaseService, VacationService, CrewSyncService, DayOffPlanService,
    // the crew sync's sources (Sincronizar on the crew list)
    { provide: CREW_SOURCES, useFactory: (globus: GlobusCrewSource) => [globus], inject: [GlobusCrewSource] }],
  exports:     [CrewMemberService, CrewMemberShiftService, CrewOccurrenceService, CrewMemberLineService],
})
export class CrewModule {}
