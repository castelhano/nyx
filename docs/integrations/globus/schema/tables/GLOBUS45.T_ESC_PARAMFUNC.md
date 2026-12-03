# GLOBUS45.T_ESC_PARAMFUNC

> Crew-scheduling parameters of an employee: one row per employee, holding the work shift (turno).

| | |
|---|---|
| Area | Staff / Planning |
| Status | `partial` |
| Rows | 732 for companies 7 and 9 (2026-12-03) |
| Primary key | `COD_FUNC` (= `FLP_FUNCIONARIOS.CODINTFUNC`) |
| nyx counterpart | `CrewMemberShift` → `CrewShift` (`1P`/`2P`/`3P`) |

---

## Columns used

| Column | Type | Meaning | Seen |
|---|---|---|---|
| `COD_FUNC` | `NUMBER` | Employee | 2026-12-03 |
| `FLG_TURNO1`..`FLG_TURNO4` | `VARCHAR2(1)` | Shift, one `S`. Names in `T_ESC_TURNO` per company: 1 manhã, 2 tarde, 3 dupla pegada | 2026-12-03 |
| `FLG_ATIVO` | `VARCHAR2(1)` | Always `S`, even for terminated: useless | 2026-12-03 |
| `COD_INTTURNO`, `HOR_ENTRADA`, `HOR_SAIDA`, `COD_SEQ_FOLGA` | | Nearly always empty / `00:00` in 7 and 9 | 2026-12-03 |

---

## Notes

- Agrees with nyx's shift for 358 / 393 crew members (2026-12-03).
- Day-off sequence is in `T_ESC_SEQUENCIAFOLGAFUNC` (`CODINTFUNC`, `COD_SEQ_FOLGA`, `DTSEQFLGFUNC`), not here.
- `T_ESC_AFASTAMENTO.COD_FUNCAFASTADO` / `COD_FUNCSUBSTITUTO` reference this table.
