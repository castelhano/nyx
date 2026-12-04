import { Module } from '@nestjs/common'
import { GlobusDbService } from './globus-db.service'
import { GlobusCrewSource } from './globus-crew.source'

// Globus (Praxio) ERP, read through its Oracle database — docs/integrations/globus/
@Module({
  providers: [GlobusDbService, GlobusCrewSource],
  exports:   [GlobusDbService, GlobusCrewSource],
})
export class GlobusModule {}
