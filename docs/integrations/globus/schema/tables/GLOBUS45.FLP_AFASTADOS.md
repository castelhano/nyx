# GLOBUS45.FLP_AFASTADOS

> Leave periods (afastamentos): INSS, maternity, accidents, unpaid leave… One row per leave.

| | |
|---|---|
| Area | Staff |
| Status | `partial` |
| Rows | 3,432 (catalog) |
| Primary key | `CODINTFUNC` + `DTAFAST` |
| nyx counterpart | `Employee.status = ON_LEAVE` while open; later `CrewOccurrence` |

---

## Columns used

| Column | Type | Meaning | Seen |
|---|---|---|---|
| `DTAFAST` | `DATE` | Leave start | 2026-12-03 |
| `DTRETAFAST` | `DATE` | Last day of leave, inclusive. **Null = open**, no end yet | 2026-12-28 |
| `DTPREVRETORNO` | `DATE` | Return to work; when `DTRETAFAST` is set, usually the day after it | 2026-12-28 |
| `CODCONDI` | `NUMBER` | Reason → `FLP_CONDICAO.DESCCONDI` | 2026-12-03 |

Reasons seen (7 and 9, last 12 months): `2` I.N.S.S., `27` LIC NAO REMUNERADA, `76` APOSENT P/ INVALIDEZ, `10` ACIDENTE DE TRAJETO, `8` AUX MATERNIDADE, `3` ACIDENTE DE TRABALHO.

---

## Notes

- An open row exists **if and only if** `FLP_FUNCIONARIOS.SITUACAOFUNC = 'F'` (25 / 25, 2026-12-03).
- **A leave already holding its end date can leave the status at `A`**: one case seen on 2026-12-28, an unpaid leave from 12-23 to 01-03 with the employee still `A`. To know who is away on a day, use the dates, not the status.
- `VW_ULTIMOAFASTAMENTO` gives the open leave's `CODCONDI` per employee.
