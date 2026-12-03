# GLOBUS45.FLP_HISTORICOSALARIAL

> Salary and position history: one row per change; the current row gives the employee's function (cargo).

| | |
|---|---|
| Area | Staff |
| Status | `partial` |
| Primary key | `CODINTFUNC` + `DTHISTSAL` + `IDHISTSAL` `?` |
| nyx counterpart | `Contract.jobTitle` (`JobTitle.name` ↔ `FLP_FUNCAO.DESCFUNCAO`) |

---

## Columns used

| Column | Type | Meaning | Seen |
|---|---|---|---|
| `CODINTFUNC` | `NUMBER` | Employee | 2026-12-03 |
| `DTHISTSAL` | `DATE` | Valid from | 2026-12-03 |
| `STATUSHISTSAL` | `VARCHAR2(1)` | `N` = valid; other rows are deleted | 2026-12-03 |
| `CODFUNCAO` | `NUMBER` | Function → `FLP_FUNCAO`. `240` MOTORISTA | 2026-12-03 |
| `CODESCALA`, `CODHORA` | `NUMBER` | Payroll schedule / hours codes (not mapped) | 2026-12-03 |

**Current row:** `STATUSHISTSAL = 'N'` and the latest `DTHISTSAL ≤ today`. The Globus views use the same rule against the session's payroll period.

---

## Related

- `FLP_FUNCAO` (634 rows): `CODFUNCAO`, `DESCFUNCAO` (16 chars), `DESCFUNCAOCOMPLETA`, `DESATIVADA` `S`/`N`.
- `BGM_FUFIXO_FUNCAO`: functions each module treats as driver/conductor/mechanic (`TPFUNCFIXA` `MOT`/`COB`/`MEC`/`FRE`, per `SISTEMA`). For `ESC` + `MOT` it lists 200–203 (manobristas), 233, 240, 261, 430: wider than nyx's crew.
