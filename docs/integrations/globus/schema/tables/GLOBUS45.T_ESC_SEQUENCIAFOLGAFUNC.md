# GLOBUS45.T_ESC_SEQUENCIAFOLGAFUNC

> The day-off code of an employee from a date on: one row per change.

| | |
|---|---|
| Area | Staff / Planning |
| Status | `partial` |
| nyx counterpart | None: no direct link to `RestPattern` (user, 2026-12-21). Shown in the crew sync's "Quadro atual" |

---

## Columns used

| Column | Type | Meaning | Seen |
|---|---|---|---|
| `CODINTFUNC` | `NUMBER` | Employee (`FLP_FUNCIONARIOS.CODINTFUNC`) | 2026-12-21 |
| `COD_SEQ_FOLGA` | `NUMBER` | Day-off code → `T_ESC_SEQUENCIAFOLGA` (`DESCSEQFOLGA`) | 2026-12-21 |
| `DTSEQFLGFUNC` | `DATE` | In force from this day | 2026-12-21 |

---

## Codes in use

Active drivers of companies 7 (RC) and 9 (VP), code in force on 2026-12-21:

| Code | `DESCSEQFOLGA` | RC | VP |
|---|---|---|---|
| `55` | ALTERNADO 1 SAB X 1 DOM | 66 | 90 |
| `56` | ALTERNADO 1 DOM X 1 SAB | 66 | 85 |
| `53` | DOMINGO FIXO | 21 | 33 |
| `50` | DOMINGO FIXO (same description as `53`) | 23 | 0 |
| `54` | SABADO FIXO | 4 | 2 |

`80` (N FX SAB DOM) starts on 2027-01-02 for 3 drivers; `81` (N FX DOM SEG) is registered, not used yet. `T_ESC_SEQUENCIAFOLGA` has 72 codes, most of them old.

---

## Notes

- **Rows are entered ahead of time.** The latest row may not be in force yet: take the latest with `DTSEQFLGFUNC` up to the day wanted.
- `55` and `56` are the two groups of one alternating cycle: opposite weekend days ([calendar](GLOBUS45.T_ESC_CALENDARIOFOLGA.md), 2026-12-28).
- The dates of each code are in `T_ESC_CALENDARIOFOLGA`. How they become the employee's days off: [days-off.md](../../days-off.md).
- `T_ESC_PARAMFUNC` also has a `COD_SEQ_FOLGA`, nearly always empty: don't use it.
