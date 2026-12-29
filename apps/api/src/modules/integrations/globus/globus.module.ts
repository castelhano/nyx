import { Module } from '@nestjs/common'
import { GlobusDbService } from './globus-db.service'
import { GlobusCrewSource } from './globus-crew.source'
import { GlobusDayOffSource } from './globus-day-off.source'

// Globus (Praxio) ERP, read through its Oracle database — docs/integrations/globus/
@Module({
  providers: [GlobusDbService, GlobusCrewSource, GlobusDayOffSource],
  exports:   [GlobusDbService, GlobusCrewSource, GlobusDayOffSource],
})
export class GlobusModule {}
