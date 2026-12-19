import { Module } from '@nestjs/common'
import { ProdataDbService } from './prodata-db.service'
import { ProdataValidationsSource } from './prodata-validations.source'

// Prodata (fare collection), read through its Oracle database — docs/integrations/prodata/
@Module({
  providers: [ProdataDbService, ProdataValidationsSource],
  exports:   [ProdataValidationsSource],
})
export class ProdataModule {}
