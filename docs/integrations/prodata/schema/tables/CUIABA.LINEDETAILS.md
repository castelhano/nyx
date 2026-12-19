# CUIABA.LINEDETAILS

> A line as the validators know it: the code the validation carries.

| | |
|---|---|
| Area | Lines |
| Status | `partial` |
| Primary key | `LD_ID` |
| nyx counterpart | `TransitLine` by code: `LD_DESCSHORT` = `TransitLine.code` |

---

## Columns used

| Column | Type | Meaning | Sample values | Seen |
|---|---|---|---|---|
| `LD_ID` | `NUMBER` | Line id | `33`, `255`, `246` | 2026-12-18 |
| `LD_DESCSHORT` | `VARCHAR2` | Line code, as nyx writes it | `308`, `308B`, `A22`, `032`, `F01` | 2026-12-18 |
| `LD_DESC` | `VARCHAR2` | Name | `T.CPA III/CENTRO/RIBEIRAO DO LIPA`, `MARFRIG` | 2026-12-18 |
| `LM_ID` | `NUMBER` | Line master → `LINEMT` | `32` | 2026-12-18 |
| `LD_STATUS` | `CHAR` | `A` active | `A` | 2026-12-18 |

`LD_EXTCODE` is null on the samples. `LD_DISTANCEOUTWARD` / `LD_DISTANCEBACKWARD` exist, not checked.

---

## Notes

- A variant is its own line: `308` is `LD_ID 33`, `308B` is `LD_ID 255`. Each keeps its own passengers.
- Codes on 2026-12-17 already match nyx's style (letters + zero-padded numbers). The outside tool's `902 → A02` style mapping is no longer needed (to confirm on first run, [questions](../../questions.md) #4).

Lines seen on 2026-12-17:

| Operator | Codes |
|---|---|
| Rápido (22) | 032, 033, 034, 206, 206B, 309, 311, 313, 319, 340, 380, 721, A06, A06B, A07, A08, A10, A15, A20, E02, F01 |
| Vpar (23) | 105, 107, 203, 204, 205, 213, 225, 250, 251, 301, 302, 306, 308, 308B, 310, 323, 330, 390, 409, 410, 800, A02, A14, A16, A17, A22, A22B, C01, C02, E02, E03, R01, R03 |

`E02` appeared under both operators.
