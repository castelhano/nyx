# Prodata (bilhetagem)

> Reference for the Prodata integration: what Prodata is to nyx, how to reach its database and where each piece of knowledge lives.
> Prodata Mobility runs the city's fare collection (bilhetagem eletrônica). Nyx code that talks to it is documented in `docs/architecture/`.

---

## What Prodata is to nyx

Prodata runs the fare system of the Cuiabá network: cards, validators (catracas) on the buses, recharges and the record of every boarding. Its **Oracle database** holds one row per valid card use, with time, operator, line, vehicle and the validator's trip (line + direction as set on the validator). It is the only source of **how many passengers boarded, when and on which bus**.

What it records is not always right about *which line and direction*: the validator keeps the line and direction the driver set, and the driver doesn't always switch them. The bus and the time are reliable. So nyx never takes the Prodata line/direction as is where there is GPS: it matches each boarding to the trip the vehicle was running at that moment (Cittati), and the trip gives the line and direction. See the plan in `docs/proposal/brainchild/plan_line_demand_review_v1.md` (moves to `docs/architecture/transit/` once implemented).

| Flow | Direction | How | Status |
|---|---|---|---|
| Boardings per line, direction and hour → `TransitLine.metrics.demand` | Prodata → nyx | SQL over the Oracle connection (`apps/api/src/modules/integrations/prodata/`), reconciled with Cittati trips | Implemented (2026-12-18), first real use pending |
| Ad hoc queries (checks, catalog) | Prodata → nyx | SQL over the Oracle connection | Access working (2026-12-18) |

Nothing is written to Prodata: reads only.

Before nyx, the same data went through two outside tools: a Python extractor (`prodata_extractor/extrator_utilizacçoes.py`, one CSV per day) and the `flow/pax_consolidar` web app, which reconciled the CSV with a GPS report and exported one JSON per day for nyx's demand import modal. Their rules are the reference for the nyx flow, not a contract.

---

## Files

| File | Content |
|---|---|
| `README.md` | This overview |
| [access.md](access.md) | Connection, client, time zone, volumes |
| [questions.md](questions.md) | Open questions and their answers |
| [schema/](schema/README.md) | Map of the database: the tables nyx reads, their keys, relationships and domain values |
| [queries/](queries/) | SQL that can be reused, checked against data |

---

## Rules

- **The database is production.** Reads only, and keep them light: always filter `CU_DATETIME` by a range (it is indexed), and by operator (`CU_TPID`). `CARDUSAGEVALIDPASSENGERS` gets ~1 M rows a day for the whole city.
- Credentials live only in `apps/api/.env` (`PRODATA_DB_*`). They never go in docs, SQL files or commits.
- A fact goes in `schema/` once a query has shown it, with the date. Guesses stay marked `?`.
