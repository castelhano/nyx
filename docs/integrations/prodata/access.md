# Prodata — database access

> How to connect to the Prodata Oracle database, what the client needs, and what to watch for when reading it.

---

## Connection

| What | Value |
|---|---|
| Host | `ora.cuiaba.prodatamobility.com.br` |
| Port | `1521`, TCP |
| Service name | `cuiaba.dc01.prodatamobility.com.br` (a service name, not a SID) |
| Schema | `CUIABA` (owns every table nyx reads; no synonyms) |
| User | Read access to `CUIABA`. Credentials in `apps/api/.env` (`PRODATA_DB_*`), not in docs |

Connect string for node-oracledb: `ora.cuiaba.prodatamobility.com.br:1521/cuiaba.dc01.prodatamobility.com.br`.

---

## Client

Unlike Globus, the server accepts **thin mode**: node-oracledb connected from the dev machine with no Oracle Instant Client and no `sqlnet.ora` (2026-12-18). The Python extractor also runs thin. So the API needs only the `oracledb` package already in `apps/api`.

node-oracledb's mode is **per process** and fixed by the first connection: thick can't be turned on after a thin connection. So every Oracle source of the API asks `oracleMode()` first (`apps/api/src/modules/integrations/oracle-client.ts`): thick when Instant Client loads (Globus needs it), thin otherwise. Prodata works in either mode.

The server sometimes drops a connection in the middle of a read (`NJS-500` / `NJS-501 … ECONNRESET`, twice in a row on 2026-12-18, then fine). `ProdataDbService` reads once more when that happens.

---

## Time zone

`CU_DATETIME` and the other date columns are Oracle `DATE`: Cuiabá wall-clock time, with no time zone. node-oracledb turns a `DATE` into a JS `Date` using the **Node process's time zone**: on the dev machine (UTC−4) a 07:00 validation came back as `11:00Z`. To keep the API independent of the server's TZ, read dates as text (`TO_CHAR(H.CU_DATETIME, 'YYYY-MM-DD HH24:MI:SS')`) and bind ranges as text too (`TO_DATE(:from, 'YYYY-MM-DD HH24:MI:SS')`).

---

## Volumes

Seen on 2026-12-17 (a Thursday), valid passenger uses (`CUT_ID = 1`, `BS_ID IN (0, 1, 6)`):

| Operator | `CU_TPID` | Rows | Lines | Vehicles (max per line) |
|---|---|---|---|---|
| Rápido Cuiabá | 22 | 34,069 (27,350 normal + 6,719 integration) | 21 | 16 |
| Vpar | 23 | 40,899 (31,086 normal + 9,813 integration) | 33 | 11 |

The day's 2,345 validator trips (`USAGEDATATRIPMT`) of the two operators covered 182 vehicles. Reading a full day for both operators takes a few seconds; the whole set fits in memory with room to spare.

---

## Rules for queries

- Filter `H.CU_DATETIME >= :from AND H.CU_DATETIME < :to` (index `IDX_CUVP_DATETIME`). There is also a function index on `TRUNC(CU_DATETIME)` (`IDX_CUVP_TRUNCDATETIME`), but a range is what nyx needs to read across midnight.
- Filter by operator (`CU_TPID IN (22, 23)`) in the SQL, not after.
- Big fetches: `fetchArraySize` around 10,000, or `queryStream()`.
