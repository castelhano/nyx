# GLOBUS45.FLP_FUNCIONARIOS

> Staff register (payroll module): one row per employment. A transfer between companies or a rehire creates a new row.

| | |
|---|---|
| Area | Staff |
| Status | `partial` |
| Rows | 11,729 (catalog), 1,016 for companies 7 and 9 (2026-12-03) |
| Primary key | `CODINTFUNC` |
| nyx counterpart | `Employee` (`code` = `ltrim(CHAPAFUNC, '0')`). See [employees.md](../../employees.md) |

---

## Columns used

| Column | Type | Meaning | Sample values | Seen |
|---|---|---|---|---|
| `CODINTFUNC` | `NUMBER` | Internal id, a sequence. Key of every staff table | `12884` | 2026-12-03 |
| `CODIGOEMPRESA`, `CODIGOFL` | `NUMBER` | Company and branch. `CODIGOFL` is `1` in 7 and 9 | `7`, `9` | 2026-12-03 |
| `CHAPAFUNC` | `VARCHAR2(6)` | Matrícula, zero-padded. Company 7 `03xxxx`, 9 `01xxxx`. Equal to `CODFUNC` | `030496` | 2026-12-03 |
| `SITUACAOFUNC` | `VARCHAR2(1)` | `A` active, `F` on leave, `D` terminated. No other value in the table | | 2026-12-03 |
| `NOMECOMPLETOFUNC` | `VARCHAR2(70)` | Full name. `NOMEFUNC` is the 30-char version | | 2026-12-03 |
| `APELIDOFUNC` | `VARCHAR2(30)` | Nickname | | 2026-12-03 |
| `DTADMFUNC` | `DATE` | Hire date. Never in the future | | 2026-12-03 |
| `DTNASCTOFUNC`, `SEXOFUNC` | | Birth date, sex | | 2026-12-03 |
| `FONEFUNC`, `FONE2FUNC`, `EMAILFUNC` | | Contacts | | 2026-12-03 |
| `CODINTANTERIOR`, `DTTRANSFFUNC` | | Previous `CODINTFUNC` and date, on a transfer from another company (210 rows, 5 → 7) | | 2026-12-03 |
| `JORNADAFUNC` | `NUMBER` | Work-hours code `?` | `4`, `7`, `11` | 2026-12-03 |

No function column: it lives in `FLP_HISTORICOSALARIAL`. No CPF: it lives in `FLP_DOCUMENTOS`.

---

## Relationships

| Column | → Table.Column | Kind | Seen |
|---|---|---|---|
| `CODIGOEMPRESA` + `CODIGOFL` | `CTR_FILIAL` | FK in catalog | 2026-12-03 |
| `CODINTFUNC` | ← `FLP_HISTORICOSALARIAL`, `FLP_DOCUMENTOS`, `FLP_AFASTADOS`, `FLP_FERIAS`, `FLP_QUITACAO`, `FLP_FUNCIONARIOS_COMPLEMENTAR` | FK / by data | 2026-12-03 |
| `CODINTFUNC` | ← `T_ESC_PARAMFUNC.COD_FUNC` | by data (732 / 732) | 2026-12-03 |
| `CODINTANTERIOR` | `FLP_FUNCIONARIOS.CODINTFUNC` | by data | 2026-12-03 |

---

## Notes

- Always filter `CODIGOEMPRESA in (7, 9)`: old companies hold most of the rows, some still `A`.
- `FLP_FUNCIONARIOS_HIST` keeps earlier versions of a row (`DATAHISTORICO`, ~100 a month) `?`.
- Several dated copies exist (`FLP_FUNCIONARIOS_20140902`…): ignore.
