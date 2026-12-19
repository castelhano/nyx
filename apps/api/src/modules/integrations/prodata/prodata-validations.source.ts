import { BadRequestException, Injectable } from '@nestjs/common'
import { ProdataDbService } from './prodata-db.service'

// Boardings (valid passenger card uses) of some operators in a time range — the line demand
// review's source. Query and filters: docs/integrations/prodata/queries/validations.sql; tables
// and values: docs/integrations/prodata/schema/.

export interface ProdataValidation {
  id:        string                          // CUVP_ID
  at:        string                          // YYYY-MM-DD HH:MM:SS, Cuiabá wall clock
  vehicle:   string                          // same numbering as Cittati's prefixo
  line:      string                          // LD_DESCSHORT, as nyx writes line codes
  // the validator's direction (USAGEDATATRIPMT.LDR_ID): what the driver left set, often wrong
  direction: 'OUTBOUND' | 'INBOUND' | null
}

interface Row {
  ID:           number | string
  VALIDATED_AT: string
  VEHICLE:      number | null
  LINE:         string | null
  DIRECTION:    number | null
}

const STAMP = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/

@Injectable()
export class ProdataValidationsSource {
  constructor(private readonly db: ProdataDbService) {}

  // from / to: 'YYYY-MM-DD HH:MM:SS', to exclusive. Dates go in and out as text so the Node
  // process time zone never touches them (access.md → Time zone).
  async validations(operatorIds: number[], from: string, to: string): Promise<ProdataValidation[]> {
    if (!STAMP.test(from) || !STAMP.test(to) || to <= from) throw new BadRequestException('Período inválido')
    const ids = operatorIds.filter(Number.isInteger)
    if (ids.length === 0) throw new BadRequestException('Informe a empresa')

    // CUVP_ID is NUMBER(20): fetched as text, it never meets JS number precision
    const rows = await this.db.query<Row>(`
      select to_char(h.CUVP_ID)                                as ID,
             to_char(h.CU_DATETIME, 'YYYY-MM-DD HH24:MI:SS')   as VALIDATED_AT,
             h.CU_VEHID                                        as VEHICLE,
             dt.LD_DESCSHORT                                   as LINE,
             u.LDR_ID                                          as DIRECTION
        from CUIABA.CARDUSAGEVALIDPASSENGERS h
        join CUIABA.LINEDETAILS dt    on dt.LD_ID  = h.LD_ID
        join CUIABA.USAGEDATATRIPMT u on u.UDTM_ID = h.UDTM_ID
       where h.CUT_ID = 1
         and h.BS_ID in (0, 1, 6)
         and h.CU_TPID in (${ids.join(', ')})
         and h.CU_DATETIME >= to_date(:fromAt, 'YYYY-MM-DD HH24:MI:SS')
         and h.CU_DATETIME <  to_date(:toAt,   'YYYY-MM-DD HH24:MI:SS')`,
      { fromAt: from, toAt: to })

    return rows.map(r => ({
      id:        String(r.ID),
      at:        r.VALIDATED_AT,
      vehicle:   r.VEHICLE == null ? '' : String(r.VEHICLE),
      line:      (r.LINE ?? '').trim(),
      direction: r.DIRECTION === 0 ? 'OUTBOUND' : r.DIRECTION === 1 ? 'INBOUND' : null,
    }))
  }
}
