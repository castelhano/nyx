import { Injectable, ServiceUnavailableException } from '@nestjs/common'
import * as oracledb from 'oracledb'

// Read-only access to the Globus Oracle database (docs/integrations/globus/access.md). Thick mode
// is required (the server demands Native Network Encryption): Oracle Instant Client must be in the
// library path before Node starts (ldconfig or LD_LIBRARY_PATH), with DISABLE_OOB_AUTO = TRUE in
// its network/admin/sqlnet.ora. Without it, only the calls into Globus fail.
@Injectable()
export class GlobusDbService {
  private initError: string | null = null
  private initialized = false

  // one connection per call: reads are rare (an on-demand sync), a pool would sit idle
  async query<T>(sql: string, binds: oracledb.BindParameters = {}): Promise<T[]> {
    this.init()
    const { GLOBUS_DB_HOST: host, GLOBUS_DB_PORT: port, GLOBUS_DB_SERVICE: service, GLOBUS_DB_USER: user, GLOBUS_DB_PASSWORD: password } = process.env
    if (!host || !service || !user || !password) throw new ServiceUnavailableException('Globus indisponível: conexão não configurada (GLOBUS_DB_*)')

    let conn: oracledb.Connection | undefined
    try {
      conn = await oracledb.getConnection({ user, password, connectString: `${host}:${port || 1521}/${service}` })
      conn.callTimeout = 120_000
      const res = await conn.execute<T>(sql, binds, { outFormat: oracledb.OUT_FORMAT_OBJECT })
      return res.rows ?? []
    } catch (e) {
      throw new ServiceUnavailableException(`Globus indisponível: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      await conn?.close().catch(() => undefined)
    }
  }

  private init(): void {
    if (!this.initialized) {
      this.initialized = true
      try {
        // GLOBUS_ORACLE_CLIENT_DIR: Instant Client folder, needed off Linux (on Linux the library path rules)
        oracledb.initOracleClient(process.env.GLOBUS_ORACLE_CLIENT_DIR ? { libDir: process.env.GLOBUS_ORACLE_CLIENT_DIR } : undefined)
      } catch (e) {
        this.initError = e instanceof Error ? e.message : String(e)
      }
    }
    if (this.initError) throw new ServiceUnavailableException(`Globus indisponível: Oracle Instant Client não encontrado (${this.initError})`)
  }
}
