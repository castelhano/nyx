# Globus — daily roster and leftover drivers (sobra)

> Who is on the roster of a day, and how to get the drivers left out of it with no day off nor absence: the "sobra". Read-only research, 2026-12-29; nothing is synced.
> Query: [queries/leftover-drivers.sql](queries/leftover-drivers.sql).

---

## Where the roster is

| Table | Role |
|---|---|
| `T_ESC_ESCALAPADRAO` → [T_ESC_SERVICOPADRAO](schema/tables/GLOBUS45.T_ESC_SERVICOPADRAO.md) | Standard roster: the usual driver of each service, and who covers their days off |
| `T_ESC_ESCALADIARIA` → [T_ESC_SERVICODIARIA](schema/tables/GLOBUS45.T_ESC_SERVICODIARIA.md) | Daily roster: the services of one date, each with its driver |

---

## The leftover rule

```
active drivers of the company (function 240)
  −  on a service of the day        T_ESC_SERVICODIARIA.COD_MOTORISTA
  −  day off                        VW_FOLGAS
  −  vacation, leave, off roster    FLP_FERIAS, FLP_AFASTADOS, T_ESC_AFASTAMENTO
```

The absence tables and the days off are the ones in [days-off.md](days-off.md).

The report's reason comes from the **standard** roster:

| Reason | Driver in `T_ESC_SERVICOPADRAO` |
|---|---|
| `SEM ESCALA DIARIA` | On some row, as `COD_MOTORISTA` or `COD_FOLGAMOT`, active roster or not |
| `SEM ESCALA PADRAO` | On none |

**Limits**

- **The day must have been generated.** Before that everyone comes out as left over: on 2026-12-29, company 9 had 01-04 and 01-08 but not 01-05 to 01-07 (190 "left over" on the 6th). Check for rows in `T_ESC_ESCALADIARIA` first.
- It's a picture of the moment: entering a day off, or putting the driver on a service, takes them out.

---

## Check against the Globus report

"Funcionários fora da escala diária", company 9, 2027-01-04, issued 2026-12-29 12:28: **15 / 15 drivers, with the same shift and reason**. Of the 220 drivers, 175 were on the roster and 30 absent; nobody had a day off yet, so this day doesn't test that part of the rule.

Other days, without a report to compare (company 9, same reading):

| Day | On the roster | Day off | Absent | Left over |
|---|---|---|---|---|
| Wed 12-30 | 176 | 14 | 30 | 0 |
| Sun 01-03 | 78 | 130 | 30 | 0 |
| Mon 01-04 | 175 | 0 | 30 | 15 |
| Fri 01-08 | 175 | 0 | 9 | 36 |

- **Once the week's days off are entered, nobody is left over**, and no driver was both off and on a service (12-21 to 01-08, companies 7 and 9). So while they aren't, the sobra is who can still be given that day off.
- 01-08 has 21 more because their vacations end on the 7th.

---

## Services without a driver

A service with `COD_MOTORISTA` null is still open. On 01-04 there were 15 out of 228 in company 9: 10 on line `445` PLANTAO (standby, never has a vehicle) and 5 on real lines (`308` two, `410` two, `C01` one). The same number as the leftover drivers, by coincidence: the two lists aren't linked.
