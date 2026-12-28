# GLOBUS45.T_ESC_SUBSTFOLGA

> A day off entered for one employee: an extra one, or the new date of a swap.

| | |
|---|---|
| Area | Staff / Planning |
| Status | `partial` |
| Rows | ~146,000 (catalog) |
| Primary key | `DAT_NOVAFOLGA` + `COD_FUNC` |
| nyx counterpart | None yet. See [days-off.md](../../days-off.md) |

---

## Columns used

| Column | Type | Meaning | Seen |
|---|---|---|---|
| `COD_FUNC` | `NUMBER` | Employee (`CODINTFUNC`) | 2026-12-28 |
| `DAT_NOVAFOLGA` | `DATE` | The day off | 2026-12-28 |
| `DAT_SUBST` | `DATE` | Swap: the calendar day given up. Null = entered on its own | 2026-12-28 |
| `COD_TIPOSUBTFOLGA` | `NUMBER` | Type → `T_ESC_TIPOSUBSTFOLGA.COD_TPSUBSTFOLGA` (mind the different names) | 2026-12-28 |
| `USUARIO`, `HORA` | | Who entered it and when `?` (from the names) | 2026-12-28 |

---

## Types (`T_ESC_TIPOSUBSTFOLGA`)

`CODOCORR` is the attendance code (`FRQ_OCORRENCIA`). Rows: companies 7 and 9, days off from 2026-06-01 on.

| Code | Description | `CODOCORR` | Rows |
|---|---|---|---|
| `1` | FOLGA | 28 | 918 (127 swaps) |
| `2` | COMPENSACAO | 65 | 3,804, none after 2026-12-14 |
| `3` | FERIADO | 27 | 92 |
| `4` | TROCA DE ESCALA | 28 | 0 |
| `5` | LIC. N REM. | 35 | 0 |
| `6` | ABONADO | 31 | 46 |

---

## Notes

- Since the 5x2 started (2026-12-15), the second weekly day off is entered here as type `1`; before that, weekday days off were mostly type `2`. Filter by date, not by type.
- No information in `AUTOMATICA` (always `S`), `APROVADO` and `FLAGSUBST` (always `N`), or `FUNCSUBST` (always null), 2026-06 on.
- Index is by date first: always filter `DAT_NOVAFOLGA` or `DAT_SUBST` by period.
