# GLOBUS45.FRQ_DIGITACAOMOVIMENTO

> Attendance (frequência) entries: what was planned and what was recorded for an employee on a day. A day can have several rows.

| | |
|---|---|
| Area | Staff / Attendance |
| Status | `partial` |
| Rows | ~15.9 million (catalog) |
| Primary key | `DTDIGIT` + `CODINTFUNC` + `TIPODIGIT` + `IDDIGIT` |
| nyx counterpart | None yet. See [days-off.md](../../days-off.md#days-off-that-were-worked) |

---

## Columns used

| Column | Type | Meaning | Seen |
|---|---|---|---|
| `DTDIGIT` | `DATE` | The day | 2026-12-28 |
| `CODINTFUNC` | `NUMBER` | Employee | 2026-12-28 |
| `TIPODIGIT` | `VARCHAR2` | `P` = planned (from the roster), `F` = attendance. `H` is rare, not looked into | 2026-12-28 |
| `STATUSDIGIT` | `VARCHAR2` | `N` = valid, `S` = cancelled | 2026-12-28 |
| `CODOCORR` | `NUMBER` | What happened → `FRQ_OCORRENCIA` | 2026-12-28 |
| `ENTRADIGIT`, `SAIDADIGIT` | `DATE` | Start and end, with date. `1899-12-30 00:00` = no time | 2026-12-28 |
| `CODINTLINHA` | `NUMBER` | Line → `BGM_CADLINHAS` | 2026-12-28 |
| `NORMALDM`, `EXTRADM` | `NUMBER` | Normal and extra hours `?` | 2026-12-28 |
| `DTDIGITDIGIT` | `DATE` | When the row was entered | 2026-12-28 |
| `GERADORDIGIT` | `VARCHAR2` | What created the row, below | 2026-12-28 |

---

## Codes

`CODOCORR` seen for drivers in December 2026:

| Code | Description | Kind |
|---|---|---|
| `40` / `33` / `2` | NORMAL / FERIADO TRABALHADO / NORMAL | Worked |
| `28` / `27` / `65` / `31` / `75` | FOLGA / FERIADO / COMPENSACAO / ABONADO / FOLGA PREMIO | Off |
| `21` / `37` / `11` / `59` / `12` | Medical certificate (also `7` and `62`, not seen in use) / death certificate / absence / justified absence / suspension | Absent |

`GERADORDIGIT`, meaning inferred from the rows `?`: `IE` = generated from the roster (all planned rows, and days off copied to `F`), `RC` = the usual worked entry, `DG` = typed by hand, `RH` = HR.

---

## Notes

- Always filter `DTDIGIT` and `STATUSDIGIT = 'N'`. A month of the drivers of companies 7 and 9 takes ~1 s.
- **An `F` day off is not proof that the person was off.** `IE` writes it ahead of time: on 2026-12-28 they were there up to the 31st.
- `CODINTLINHA` can be filled on a day off typed by hand: decide by `CODOCORR`, not by the line.
- `FRQ_DIGITACAO` is the parent, one row per employee, day and type, with the hours; it has no occurrence. Not checked further.
