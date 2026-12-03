# Globus — database map

> The Globus tables nyx cares about, mapped as each one becomes needed. Not a full dictionary: a table enters here when a task needs it, and grows as it's used.

---

## How to map a table

1. Find it: search the catalog by name, column or comment ([discovery.sql](../queries/discovery.sql)).
2. Copy [`_TEMPLATE.md`](tables/_TEMPLATE.md) to `tables/<OWNER>.<TABLE>.md` (upper case, as Oracle names it).
3. Fill in the columns nyx uses (not all of them), the keys, and sample values seen.
4. Add each relationship found to [relationships.md](relationships.md), and the table to the index below.
5. Unknown abbreviations in column names go in [glossary.md](glossary.md).

**Status of a table**

| Status | Meaning |
|---|---|
| `found` | Exists and was located; columns not reviewed |
| `partial` | The columns nyx uses are mapped and checked against data |
| `mapped` | Keys, relationships and the meaning of the columns used are checked |

Each fact carries the date it was seen. A guess stays marked `?` until a query confirms it.

---

## Index

All Globus tables live in the schema **`GLOBUS45`** (6,921 tables, 2026-12-03). The read-only user sees nothing else besides Oracle's own schemas.

| Area | Table | What it holds | nyx counterpart | Status |
|---|---|---|---|---|
| Lines | [BGM_CADLINHAS](tables/GLOBUS45.BGM_CADLINHAS.md) | Line register, one row per line per company | `TransitLine` | `partial` |
| Lines | [T_TRF_PARAMETROS_LINHA](tables/GLOBUS45.T_TRF_PARAMETROS_LINHA.md) | Extra line parameters, 1:1; holds **Linha Disponível** | `TransitLine` | `partial` |
| Localities | [T_ESC_LOCALIDADE](tables/GLOBUS45.T_ESC_LOCALIDADE.md) | Localities: terminals, line ends, relief points, garages and every bus stop | `TransitLocality` | `partial` |
| Companies | `CTR_CADEMP` | Company: `CODIGOEMPRESA`; name via `CODINTEMPAUT` → `CTR_EMPAUTORIZADAS.NOMEFANTASIAEMPRESA` / `RSOCIALEMPRESA` | — | `found` |
| Companies | `CTR_FILIAL` | Branch of a company (`CODIGOEMPRESA` + `CODIGOFL`) | — | `found` |
| Companies | `CTR_GARAGEM` | Garage: `CODIGOGA`, `NOMEGA` | — | `found` |

---

## Files

| File | Content |
|---|---|
| `README.md` | This index and the method |
| [relationships.md](relationships.md) | Joins between tables, as checked |
| [glossary.md](glossary.md) | Abbreviations and codes seen in Globus names and values |
| [tables/](tables/) | One file per table |
