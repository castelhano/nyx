# GLOBUS45.T_ESC_SERVICODIARIA

> One service (a driver's piece of work) of the roster of a date.

| | |
|---|---|
| Area | Planning / Operation |
| Status | `partial` |
| Rows | ~3 million (2026-07) |
| Primary key | `DAT_ESCALA`, `COD_SERVDIARIA`, `COD_INTTURNO`, `COD_INTESCALA`, `CODINTLINHA_PAD02`, `POSICAO_SUBSERV` |
| nyx counterpart | — |

---

## Columns used

| Column | Type | Meaning | Seen |
|---|---|---|---|
| `DAT_ESCALA` | `DATE` | Day of the roster | 2026-12-29 |
| `COD_INTESCALA` | `NUMBER` | Roster (`T_ESC_ESCALAPADRAO`) the day was generated from | 2026-12-29 |
| `COD_SERVDIARIA` | `VARCHAR2` | Service code: `07A`, `P04`… | 2026-12-29 |
| `COD_INTTURNO` | `NUMBER` | Shift → `T_ESC_TURNO` | 2026-12-29 |
| `COD_MOTORISTA` | `NUMBER` | Driver (`CODINTFUNC`); null = no driver yet | 2026-12-29 |
| `COD_VEIC` | `NUMBER` | Vehicle; null on standby (line `445` PLANTAO) | 2026-12-29 |
| `HOR_INICIO_SERVICO`, `HOR_FIM_SERVICO` | `DATE` | Start and end, with the real date past midnight | 2026-12-29 |

---

## Notes

- **Always filter by `DAT_ESCALA`** (first column of the key) or by `COD_MOTORISTA` + `DAT_ESCALA` (indexed).
- The company comes from the line: `T_ESC_ESCALADIARIA.COD_INTLINHA` → `BGM_CADLINHAS.CODIGOEMPRESA`.
- A driver may have several rows on a day: 213 rows for 175 drivers on 2027-01-04, company 9.
- `FLG_SEGPEGADA` was `N` on every row of that day, so it doesn't tell a driver's second piece.
- Rows exist only for days already generated, up to about 10 days ahead, and not always in order.
- Use: [daily-roster.md](../../daily-roster.md).
