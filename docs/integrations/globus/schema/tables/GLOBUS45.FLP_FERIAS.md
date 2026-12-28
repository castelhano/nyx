# GLOBUS45.FLP_FERIAS

> Vacations: one row per vacation period entered, including cancelled ones.

| | |
|---|---|
| Area | Staff |
| Status | `partial` |
| Rows | ~34,000 (catalog) |
| Primary key | `CODINTFUNC` + `DTCOMPETFER` + `IDFER` |
| nyx counterpart | `CrewOccurrence`, later |

---

## Columns used

| Column | Type | Meaning | Seen |
|---|---|---|---|
| `GOZOINIFER`, `GOZOFINFER` | `DATE` | First and last day of vacation, both inclusive | 2026-12-28 |
| `DIASGOZOFER` | `NUMBER` | Days taken. Always equal to the period's length (694 rows since 2025-12) | 2026-12-28 |
| `DIASABPECFER` | `NUMBER` | Days sold (abono pecuniário): `30 + 0` or `20 + 10` in the rows seen | 2026-12-28 |
| `STATUSFERIAS` | `VARCHAR2(1)` | `N` = valid, `S` = cancelled | 2026-12-28 |
| `AQUIINIFER`, `AQUIFINFER` | `DATE` | Accrual period (período aquisitivo) `?` | 2026-12-28 |
| `DTCOMPETFER` | `DATE` | Payroll month, stored as its last day | 2026-12-28 |
| `IDFER` | `NUMBER` | Number within the month: goes up each time the vacation is entered again | 2026-12-28 |

---

## Notes

- **Always filter `STATUSFERIAS = 'N'`.** Changing a vacation cancels the row and adds another, so cancelled rows are common (206 of 694 since 2025-12), often with the same dates as the valid one.
- Scheduled vacations are entered ahead: on 2026-12-28 the table went up to starts on 2027-01-21.
- Being on vacation doesn't change `FLP_FUNCIONARIOS.SITUACAOFUNC` (stays `A`).
- `VW_FERIAS` only brings the latest payroll month per employee: don't use it for a period.
- `FLP_PROGRAMACAOFERIAS` (vacation planning) is not kept up for companies 7 and 9: last entry 2025-10-10, last start 2025-12-29.
