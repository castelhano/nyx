# GLOBUS45.T_ESC_AFASTAMENTO

> Absence entered by the scheduling team, apart from HR's leaves.

| | |
|---|---|
| Area | Staff / Planning |
| Status | `partial` |
| nyx counterpart | `CrewOccurrence`, later |

---

## Columns used

| Column | Type | Meaning | Seen |
|---|---|---|---|
| `COD_FUNCAFASTADO` | `NUMBER` | Employee (`CODINTFUNC`) | 2026-12-28 |
| `DAT_INICIO`, `DAT_FIM` | `DATE` | First and last day, both inclusive | 2026-12-28 |
| `COD_TIPO_AFAST` | `NUMBER` | Type → `T_ESC_TIPOAFASTAMENTO.DESC_TIPOAFAST`; `10` = FORA DE ESCALA | 2026-12-28 |
| `COD_FUNCSUBSTITUTO` | `NUMBER` | Substitute, seldom filled | 2026-12-28 |

---

## Notes

- Only type `10` is in use. The register has 16 types, vacation (`40`) and medical certificate (`1`, `21`) among them, but those aren't entered here.
- Long absences are entered year by year (2026-01-01 to 2026-12-31, then a new row).
- The day-off report shows these as `Afast:`, the same as an HR leave.
