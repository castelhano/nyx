# GLOBUS45.FLP_QUITACAO

> Termination settlements (rescisão). The valid row gives the termination date and reason.

| | |
|---|---|
| Area | Staff |
| Status | `partial` |
| Rows | 33,005 (catalog) |
| Primary key | `CODINTFUNC` + `DTCOMPETQUITA` + `IDQUITA` `?` |
| nyx counterpart | `Employee.terminationDate` |

---

## Columns used

| Column | Type | Meaning | Seen |
|---|---|---|---|
| `DTDESLIGQUITA` | `DATE` | Termination date | 2026-12-03 |
| `CODMTDESLIG` | `NUMBER` | Reason → `FLP_MOTIVODESLIG.DESCMTDESLIG` | 2026-12-03 |
| `STATUSQUITA` | `VARCHAR2(1)` | `N` = the valid settlement | 2026-12-03 |
| `TIPOQUITA` | `VARCHAR2(1)` | `N`, `S`, `O`, empty. `S` appears on active employees: simulation `?` | 2026-12-03 |

Reasons seen: `11`/`22`/`92` sem justa causa, `21` a pedido, `12` fim de contrato por prazo, `93` antecipação contrato de experiência, `10`/`20` justa causa, `30` transferência, `60` falecimento.

---

## Notes

- `STATUSQUITA = 'N'`: exactly one row per `D` employee in 7 and 9 (495 / 495), never for `A`/`F`, never before the hire date.
- `30 TRANSFERENCIA` closes the old register when the person moves company; the new register points back through `FLP_FUNCIONARIOS.CODINTANTERIOR`.
