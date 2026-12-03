# GLOBUS45.FLP_DOCUMENTOS

> Employee documents, one row per employee per document type (CPF, CNH, RG, PIS…). Every type has a row, filled or not.

| | |
|---|---|
| Area | Staff |
| Status | `partial` |
| Rows | 165,473 (catalog) |
| Primary key | `CODINTFUNC` + `TIPODOCTO` `?` |
| nyx counterpart | `Employee.taxId`; `CrewMember.licenseCategory`, `licenseExpiresAt`, `courseExpiresAt` |

---

## Columns used

| TIPODOCTO | Column | Meaning | Seen |
|---|---|---|---|
| `CPF` | `NRDOCTO` | CPF, 11 digits, no mask | 2026-12-03 |
| `CNH` | `NRDOCTO`, `CNHCATDOCTO`, `DTDOCTO` | Licence number, category (`AB`…`E`), expiry `?` (up to 2036) | 2026-12-03 |
| `CNHE`, `CNHH` | `DTDOCTO` | Issue date / first licence `?` | 2026-12-03 |
| `VEIC`, `VEIE` | `DTDOCTO` | Collective-vehicle course: expiry / issue `?` | 2026-12-03 |

---

## Notes

- CNH dates are filled for 424 of 496 active employees in 7 and 9.
- `CPF` is the only key to spot a rehire (a new `CODINTFUNC` for the same person).
