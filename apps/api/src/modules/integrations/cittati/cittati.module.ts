import { Module } from '@nestjs/common'
import { CittatiBiService } from './cittati-bi.service'
import { CittatiTripsSource } from './cittati-trips.source'

// Cittati (GPS/AVL), read through its Power BI report — docs/integrations/cittati/
@Module({
  providers: [CittatiBiService, CittatiTripsSource],
  exports:   [CittatiTripsSource],
})
export class CittatiModule {}
