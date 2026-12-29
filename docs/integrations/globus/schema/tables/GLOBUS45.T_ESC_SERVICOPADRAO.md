# GLOBUS45.T_ESC_SERVICOPADRAO

> One service of a standard roster, with its usual driver.

| | |
|---|---|
| Area | Planning |
| Status | `partial` |
| Rows | ~21 thousand (2026-06) |
| Primary key | `COD_INTTURNO`, `COD_INTPROGRAMA`, `COD_SERVICO`, `COD_INTESCALA` |
| nyx counterpart | — |

---

## Columns used

| Column | Type | Meaning | Seen |
|---|---|---|---|
| `COD_INTESCALA` | `NUMBER` | Roster → `T_ESC_ESCALAPADRAO` (line, day type, `FLG_ATIVA`) | 2026-12-29 |
| `COD_SERVICO` | `VARCHAR2` | Service code | 2026-12-29 |
| `COD_MOTORISTA` | `NUMBER` | Usual driver (`CODINTFUNC`) | 2026-12-29 |
| `COD_FOLGAMOT` | `NUMBER` | Driver who covers the usual one's days off, by the name `?` | 2026-12-29 |

---

## Notes

- Rows of inactive rosters stay in the table, and the "fora da escala diária" report counts them: see [daily-roster.md](../../daily-roster.md).
