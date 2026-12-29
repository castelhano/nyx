# Globus (Praxio)

> Reference for the Globus integration: what Globus is to nyx, how to reach its database and where each piece of knowledge lives.
> Globus is the vendor's ERP. Nyx code that talks to it is documented in `docs/architecture/`.

---

## What Globus is to nyx

Globus (by Praxio) is the operation's ERP: registers of lines, localities, vehicles and staff, the planning module the timetable comes from, and the records of what was run. It is hosted by **SkyOne** in Oracle Cloud. Users reach it through a RemoteApp, and nyx reads its **Oracle database directly**, with a read-only user.

| Flow | Direction | How | Status |
|---|---|---|---|
| Codes of lines, localities and events (`externalCodes.GLOBUS`) | nyx → Globus | Kept in nyx (`packages/schemas/transit/plan-export/external-system.ts`); localities in [mappings/localities.csv](mappings/localities.csv) | Localities mapped (2026-12-03), not loaded yet |
| Staff: new crew, status, termination, shift ([employee-sync.md](employee-sync.md)) | Globus → nyx | API module over the Oracle connection, on demand from the crew list | Implemented (2026-12-04) |
| Ad hoc queries (checks, comparisons with nyx) | Globus → nyx | SQL over the Oracle connection | Access working (2026-12-03) |

Nothing is written to Globus through the database: the user is read-only, and changes are made in Globus itself.

---

## Files

| File | Content |
|---|---|
| `README.md` | This overview |
| [access.md](access.md) | Connection, client requirements, local tools, and the connection problem that was fixed |
| [employee-sync.md](employee-sync.md) | Crew sync: what the "Sincronizar" action reads, suggests and writes; normalization |
| [employees.md](employees.md) | Staff: nyx `Employee` / `CrewMember` ↔ Globus, status rules, new crew, work shift |
| [days-off.md](days-off.md) | Days off, vacations and absences: which tables, how they combine, check against the Globus report |
| [daily-roster.md](daily-roster.md) | Daily roster, and the drivers left out of it (sobra): the rule, checked against the Globus report |
| [questions.md](questions.md) | Open questions for Praxio / SkyOne, and their answers |
| [schema/](schema/README.md) | Map of the database: tables, columns and relationships, built up as needed |
| [mappings/](mappings/README.md) | nyx ↔ Globus record mappings, one CSV per kind of record |
| [screens/](screens/trf-cadastro-linhas.md) | Globus screens and the columns behind each field |
| [queries/](queries/) | SQL that can be reused: catalog discovery and checked queries |

---

## Rules

- **The database is production.** There is no test environment. Reads only, and keep them light: filter by date or key, avoid full scans of big tables during working hours.
- Credentials live only in `apps/api/.env` (`GLOBUS_DB_*`). They never go in docs, SQL files or commits.
- A fact goes in `schema/` once a query has shown it, with the date. Guesses stay marked as such.
