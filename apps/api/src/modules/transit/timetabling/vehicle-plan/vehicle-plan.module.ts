import { Module } from '@nestjs/common'
import { VehiclePlanController } from './vehicle-plan.controller'
import { VehiclePlanService } from './vehicle-plan.service'
import { VehicleBlockController } from './vehicle-block.controller'
import { VehicleBlockService } from './vehicle-block.service'
import { VehiclePlanImportController } from './vehicle-plan-import.controller'
import { VehiclePlanImportService } from './vehicle-plan-import.service'
import { VehiclePlanExportController } from './vehicle-plan-export.controller'
import { VehiclePlanExportService } from './vehicle-plan-export.service'
import { LineReportController } from './line-report/line-report.controller'
import { LineReportService } from './line-report/line-report.service'
import { PlanExportController } from './plan-export/plan-export.controller'
import { PlanExportService } from './plan-export/plan-export.service'
import { VehiclePlanGoalController } from './goal/vehicle-plan-goal.controller'
import { VehiclePlanGoalService } from './goal/vehicle-plan-goal.service'
import { VehiclePlanGoalJobsService } from './goal/vehicle-plan-goal-jobs.service'
import { GoalContextLoader } from './goal/goal-context.loader'
import { VehiclePlanAdherenceController } from './adherence/vehicle-plan-adherence.controller'
import { VehiclePlanAdherenceService } from './adherence/vehicle-plan-adherence.service'
import { TransitSettingsModule } from '../../settings/transit-settings.module'
import { JobModule } from '../../../core/job/job.module'
import { CaslModule } from '../../../../auth/casl.module'
import { CrewPlanModule } from '../crew-plan/crew-plan.module'

@Module({
  imports:     [TransitSettingsModule, JobModule, CaslModule, CrewPlanModule],
  controllers: [VehiclePlanController, VehicleBlockController, VehiclePlanImportController, VehiclePlanExportController, LineReportController, PlanExportController, VehiclePlanGoalController, VehiclePlanAdherenceController],
  providers:   [VehiclePlanService, VehicleBlockService, VehiclePlanImportService, VehiclePlanExportService, LineReportService, PlanExportService, VehiclePlanGoalService, VehiclePlanGoalJobsService, GoalContextLoader, VehiclePlanAdherenceService],
  exports:     [VehiclePlanService],
})
export class VehiclePlanModule {}
