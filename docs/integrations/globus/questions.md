# Globus — open questions

> Questions for Praxio (Globus) or SkyOne (hosting), and what came back. Move an answer to [access.md](access.md) or [schema/](schema/README.md) once it's settled.

---

## Open

| # | Question | To | Status |
|---|---|---|---|
| 2 | Is there a data dictionary or model of the Globus tables (modules, tables, columns)? The catalog has no comments | Praxio | to ask |
| 9 | `FLP_DOCUMENTOS`: is `DTDOCTO` of `CNH` the expiry date, and is `VEIC` the collective-transport course? | Praxio / HR | to ask, low priority |
| 3 | Which line code does `externalCodes.GLOBUS` hold: `CODIGOLINHA` (`308`), `CODIGOIMPORTACAO` (`00308`) or another one? nyx's example shows `0308` | internal | to decide |

---

## Answered

| # | Question | Answer |
|---|---|---|
| 1 | Which schema owns the Globus tables? | `GLOBUS45`: all 6,921 tables. The user reads only that plus Oracle's own schemas. Catalog, 2026-12-03 |
| 6 | Rehire: new Globus register, same person | Same `Employee`: `code` takes the new chapa, a new `Contract` is added, old chapas go on a line in `notes`. User, 2026-12-03 |
| 7 | Reference for the crew member's shift | Globus, for now (may change). Applied through the sync, confirmed by the user. User, 2026-12-03 |
| 8 | nyx `INACTIVE` | Kept, nyx-only: someone active in Globus but not counted on the roster (licence problem, union leave, lent to another sector…). The sync shows the difference; the user keeps or changes it. User, 2026-12-03 |
| 4 | How to tell whether a line still runs? | `T_TRF_PARAMETROS_LINHA.FLG_LINHA_DISPONIVEL = 'S'` ("Linha Disponível"). User, 2026-12-03 |
| 5 | Which Globus locality each nyx locality is | [mappings/localities.csv](mappings/localities.csv), reviewed by the operation. 2026-12-03 |
| — | Service name of the database | `glb_pdb1.subnetpraxiorcu.vcnrootskyoneda.oraclevcn.com`. Praxio, ticket 1126-004516, 2026-12-01 |
| — | Why the connection hung with ORA-12637 | 19c+ out-of-band check broken on the path; fixed on the client. See [access.md](access.md#ora-12637-on-19c-clients-fixed-2026-12-03). 2026-12-03 |
