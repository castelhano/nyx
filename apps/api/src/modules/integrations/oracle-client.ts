import * as oracledb from 'oracledb'

// node-oracledb's mode is per process and fixed by the first connection: thick (Oracle Instant
// Client) can't be turned on once a thin connection exists. Globus needs thick
// (docs/integrations/globus/access.md); Prodata works either way. So every Oracle source asks here
// first: thick when Instant Client loads, thin otherwise.
let mode: { thick: boolean; error: string | null } | null = null

export function oracleMode(): { thick: boolean; error: string | null } {
  if (!mode) {
    try {
      // GLOBUS_ORACLE_CLIENT_DIR: Instant Client folder, needed off Linux (on Linux the library path rules)
      oracledb.initOracleClient(process.env.GLOBUS_ORACLE_CLIENT_DIR ? { libDir: process.env.GLOBUS_ORACLE_CLIENT_DIR } : undefined)
      mode = { thick: true, error: null }
    } catch (e) {
      mode = { thick: false, error: e instanceof Error ? e.message : String(e) }
    }
  }
  return mode
}
