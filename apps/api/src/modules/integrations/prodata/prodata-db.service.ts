import { Injectable, ServiceUnavailableException } from '@nestjs/common'
import * as oracledb from 'oracledb'
import { oracleMode } from '../oracle-client'

// Read access to the Prodata (fare collection) Oracle database, schema CUIABA
// (docs/integrations/prodata/access.md). Works in thin or thick mode, whichever the process has.
@Injectable()
export class ProdataDbService {
  // one connection per call: reads are on demand (the demand review), a pool would sit idle.
  // The server sometimes drops a connection mid-read (NJS-500/501, seen 2026-12-18): read once more.
  async query<T>(sql: string, binds: oracledb.BindParameters = {}): Promise<T[]> {
    try {
      return await this.read<T>(sql, binds)
    } catch (e) {
      if (!(e instanceof ServiceUnavailableException) || !/NJS-50[01]|ECONNRESET/.test(e.message)) throw e
      return this.read<T>(sql, binds)
    }
  }

  private async read<T>(sql: string, binds: oracledb.BindParameters): Promise<T[]> {
    oracleMode()
    const { PRODATA_DB_HOST: host, PRODATA_DB_PORT: port, PRODATA_DB_SERVICE: service, PRODATA_DB_USER: user, PRODATA_DB_PASSWORD: password } = process.env
    if (!host || !service || !user || !password) throw new ServiceUnavailableException('Prodata indisponível: conexão não configurada (PRODATA_DB_*)')

    let conn: oracledb.Connection | undefined
    try {
      conn = await oracledb.getConnection({ user, password, connectString: `${host}:${port || 1521}/${service}` })
      conn.callTimeout = 180_000
      const res = await conn.execute<T>(sql, binds, { outFormat: oracledb.OUT_FORMAT_OBJECT, fetchArraySize: 10_000 })
      return res.rows ?? []
    } catch (e) {
      throw new ServiceUnavailableException(`Prodata indisponível: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      await conn?.close().catch(() => undefined)
    }
  }
}
