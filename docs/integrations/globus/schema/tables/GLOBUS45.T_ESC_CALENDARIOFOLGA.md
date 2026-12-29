# GLOBUS45.T_ESC_CALENDARIOFOLGA

> The dates of a day-off sequence: one row per sequence and day off.

| | |
|---|---|
| Area | Staff / Planning |
| Status | `partial` |
| Rows | 9,757 (catalog) |
| Primary key | `SEQ_FOLGA` + `DATA_FOLGA` |
| nyx counterpart | None yet. See [days-off.md](../../days-off.md) |

---

## Columns used

| Column | Type | Meaning | Seen |
|---|---|---|---|
| `SEQ_FOLGA` | `NUMBER` | Sequence → `T_ESC_SEQUENCIAFOLGA.COD_SEQ_FOLGA` | 2026-12-28 |
| `DATA_FOLGA` | `DATE` | Day off | 2026-12-28 |
| `COD_TPSUBSTFOLGA` | `NUMBER` | Null = ordinary day off; `3` = holiday → `T_ESC_TIPOSUBSTFOLGA` | 2026-12-28 |

---

## Notes

- Codes `53`–`56`, `80` and `81` are filled up to the end of December 2027; `50` up to December 2030.
- `55` and `56` are opposite: when one is off on Saturday, the other is off on Sunday. The year-end holidays are split too: `56` has 2026-12-25, `55` has 2027-01-01.
- `50` and `53` (both DOMINGO FIXO) have the same dates from 2026-12-16 to 2027-01-10.
- **Type `3` tells the extra day off a holiday gives from the weekly one.** It is only on weekday holidays; a weekly day off that falls on a holiday keeps the type null (9 weekend holidays checked, 2025-09 to 2027-12).
- `80` has Saturday + Sunday and `81` Sunday + Monday, so these hold both days of a 5x2; neither has the year-end holidays.
