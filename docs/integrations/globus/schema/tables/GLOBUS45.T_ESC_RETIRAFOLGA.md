# GLOBUS45.T_ESC_RETIRAFOLGA

> A calendar day off removed for one employee, with no new date.

| | |
|---|---|
| Area | Staff / Planning |
| Status | `partial` |
| Rows | 3,626 (catalog) |
| Primary key | `COD_FUNC` + `DATA_FOLGA` |
| nyx counterpart | None yet. See [days-off.md](../../days-off.md) |

---

## Columns used

| Column | Type | Meaning | Seen |
|---|---|---|---|
| `COD_FUNC` | `NUMBER` | Employee (`CODINTFUNC`) | 2026-12-28 |
| `DATA_FOLGA` | `DATE` | Day off removed | 2026-12-28 |
| `COD_TPSUBSTFOLGA` | `NUMBER` | Type → `T_ESC_TIPOSUBSTFOLGA` | 2026-12-28 |

---

## Notes

- It only cancels days that come from the calendar. A day entered in `T_ESC_SUBSTFOLGA` is not affected (rule of `VW_FOLGAS`).
