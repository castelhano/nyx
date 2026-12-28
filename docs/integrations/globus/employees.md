# Globus — staff (employees and crew)

> How nyx's `Employee` / `CrewMember` match Globus's staff register, and how to find new crew, status changes and the work shift. Read-only research, 2026-12-03; nothing is synced yet.
> Tables: [FLP_FUNCIONARIOS](schema/tables/GLOBUS45.FLP_FUNCIONARIOS.md) and its satellites. Queries: [queries/employees.sql](queries/employees.sql).

---

## The model on each side

```
nyx                                   Globus (GLOBUS45)
─────────────────────────────────     ──────────────────────────────────────────────
Branch ──< Employee                   CTR_FILIAL ──< FLP_FUNCIONARIOS   (CODINTFUNC)
            │ status, hire/termin.                    │ SITUACAOFUNC, DTADMFUNC
            ├──< Contract ── JobTitle                 ├──< FLP_HISTORICOSALARIAL ── FLP_FUNCAO
            │        └─ CrewRoleJobTitle              │        (current row = function)
            └── CrewMember                            ├──< FLP_DOCUMENTOS     (CPF, CNH…)
                  ├──< CrewMemberShift ── CrewShift   ├── T_ESC_PARAMFUNC     (shift flags)
                  │                                   ├──< T_ESC_SEQUENCIAFOLGAFUNC (day-off seq.)
                  └──< CrewOccurrence                 ├──< FLP_AFASTADOS      (leave periods)
                                                      ├──< FLP_FERIAS         (vacations)
                                                      └──< FLP_QUITACAO       (termination)
```

Every Globus staff table keys on `CODINTFUNC` (internal id, a sequence: the newest hires have the highest).

---

## Key and branch

| nyx | Globus | Rule | Checked |
|---|---|---|---|
| `Employee.code` | `FLP_FUNCIONARIOS.CHAPAFUNC` | `code = ltrim(CHAPAFUNC, '0')`: `030496` → `30496`. `CODFUNC` is always equal to `CHAPAFUNC` | 394 / 394 nyx employees found, none ambiguous |
| `Employee.branchId` | `CODIGOEMPRESA` (+ `CODIGOFL`, always `1`) | `7` → **RC Jd Vitoria** (chapa `03xxxx`); `9` → **VP Rod Parque** (chapa `01xxxx`) | all |

Store `CODINTFUNC` too once syncing starts: the chapa is what people see, the internal id is what every other table uses.

---

## Fields

| nyx | Globus | Notes |
|---|---|---|
| `fullName` | `NOMECOMPLETOFUNC` | `NOMEFUNC` is cut at 30 chars. Social name, when set: `FLP_FUNCIONARIOS_COMPLEMENTAR.NOMESOCIAL` |
| `preferredName` | `APELIDOFUNC` `?` | |
| `taxId` | `FLP_DOCUMENTOS.NRDOCTO` where `TIPODOCTO = 'CPF'` | 11 digits, no mask |
| `dateOfBirth`, `gender` | `DTNASCTOFUNC`, `SEXOFUNC` | |
| `phone`, `email` | `FONEFUNC` / `FONE2FUNC`, `EMAILFUNC` | nyx tracks phone changes (`EmployeeChange`): decide who wins before syncing it |
| `hireDate` | `DTADMFUNC` | Matched nyx in 392 / 394 |
| `terminationDate` | `FLP_QUITACAO.DTDESLIGQUITA` where `STATUSQUITA = 'N'` | Exactly one such row per terminated employee (495 / 495) |
| `status` | `SITUACAOFUNC` | See below |
| `Contract.jobTitle` | current `FLP_HISTORICOSALARIAL.CODFUNCAO` → `FLP_FUNCAO.DESCFUNCAO` | nyx `Motorista` = function `240 MOTORISTA` |
| `CrewMember.licenseCategory` / `licenseExpiresAt` | `FLP_DOCUMENTOS` `TIPODOCTO = 'CNH'`: `CNHCATDOCTO` / `DTDOCTO` | `DTDOCTO` read as the expiry date `?` (dates up to 2036) |
| `CrewMember.courseExpiresAt` | `FLP_DOCUMENTOS` `TIPODOCTO = 'VEIC'`, `DTDOCTO` `?` | Course for collective vehicles, guessed from the name and dates |
| `CrewMemberShift` → `CrewShift` | `T_ESC_PARAMFUNC.FLG_TURNO1..3` | See [Work shift](#work-shift) |

---

## Status

`SITUACAOFUNC` has three values. Each agrees with its satellite table (2026-12-03, companies 7 and 9):

| Globus | Meaning | Rows (7+9) | Agrees with | nyx `EmployeeStatus` |
|---|---|---|---|---|
| `A` | Active | 496 | No open `FLP_AFASTADOS` row | `ACTIVE` |
| `F` | On leave (afastado) | 25 | **Always** an open `FLP_AFASTADOS` row (`DTRETAFAST is null`); reason in `CODCONDI` → `FLP_CONDICAO` | `ON_LEAVE` |
| `D` | Terminated (demitido) | 495 | One `FLP_QUITACAO` row with `STATUSQUITA = 'N'`; reason in `CODMTDESLIG` → `FLP_MOTIVODESLIG` | `TERMINATED` |

- nyx `INACTIVE` has no Globus value, on purpose: someone active in Globus whom nyx doesn't count on the roster (licence problem, union leave, lent to another sector…). Globus `A` vs nyx `INACTIVE` is shown as a difference for the user to keep or change, never applied silently (decided 2026-12-03).
- Open leaves now: INSS (18), retirement for disability (3), maternity (2), accidents (2). Unpaid leave (`27 LIC NAO REMUNERADA`) is frequent but short (3 days on average).
- `FLP_QUITACAO` also has rows for active employees (`STATUSQUITA = 'S'`, `TIPOQUITA = 'S'`): simulations or a termination still being calculated `?`. Only `STATUSQUITA = 'N'` counts.
- **Transfers between companies** end the old register: company 5 (Pantanal) → 7 moved 210 people between 2021-08 and 2026-05. The old row turns `D` with motive `30 TRANSFERENCIA`; the new row gets a new `CODINTFUNC` and chapa, `CODINTANTERIOR` = the old id, and `DTTRANSFFUNC`.
- **Rehires** get a new `CODINTFUNC` and chapa. 47 CPFs have two or more registers in companies 7 and 9 (never two non-`D` at once). In nyx a rehire is the **same `Employee`** (match by CPF): `code` takes the new chapa, a new `Contract` is added, and the old chapas go on a line in `notes` (decided 2026-12-03).

---

## Who is crew

Function, not the register, says who is crew: the current `FLP_HISTORICOSALARIAL` row (`STATUSHISTSAL = 'N'`, latest `DTHISTSAL ≤ today`) gives `CODFUNCAO`.

- nyx crew today = function **`240 MOTORISTA`** (via `JobTitle` → `CrewRoleJobTitle` `DRIVER`).
- Globus's own "fixed function" list (`BGM_FUFIXO_FUNCAO`, `TPFUNCFIXA = 'MOT'`, `SISTEMA = 'ESC'`) is wider: it also has `MANOBRISTA B/C`, `MANOBRISTA DE ON`, `MONITORAD.TRANSP`, `PORTEIRO`. Not a reliable filter for nyx.
- `MOTORISTA VANS`, `MOTORISTA ESCOLA`, `MOTORISTA ADM`, `MOT INSTRUTOR` are separate functions, outside nyx today.

## Finding new crew

A new crew member is a non-`D` row of companies 7/9 with function `240` and a chapa not in nyx. The register is small (1,016 rows for 7 and 9), so read it whole and compare: there is no reliable "changed at" column (`USUARIOALTER` only holds a user; `FLP_FUNCIONARIOS_HIST` gets ~100 rows a month, one per change `?`).

Check on 2026-12-03, Globus active drivers missing in nyx: 3 hired in November 2026 (`010521`, `010523`, `010524`), 1 from 2022 (`010255`) and 2 from 2005 (`030002`, `030009`). Status disagreements: 5 nyx `ACTIVE` are `F` in Globus.

---

## Work shift

Globus's crew scheduling keeps one row per employee in `T_ESC_PARAMFUNC` (`COD_FUNC` = `CODINTFUNC`). The shift is in the flags `FLG_TURNO1..4` (`S`/`N`, one set), named per company in `T_ESC_TURNO`:

| Flag | Company 7 | Company 9 | nyx `CrewShift.code` |
|---|---|---|---|
| `FLG_TURNO1` | `1P MANHA` | `1 TURNO` (legend `1P`) | `1P` Manhã |
| `FLG_TURNO2` | `2P TARDE` | `2 TURNO` (`2P`) | `2P` Tarde |
| `FLG_TURNO3` | `3P D PEGADA` | `3 TURNO` (`3P`) | `3P` Dupla pegada |

- 358 / 393 nyx crew members have the same shift in both; 34 differ (mostly nyx `1P` where Globus says `2P`) and 1 has no `T_ESC_PARAMFUNC` row. **Globus is the reference for now** (decided 2026-12-03); the sync applies it after the user confirms.
- Not usable: `FLG_ATIVO` (always `S`, even for terminated), `COD_INTTURNO`, `HOR_ENTRADA` / `HOR_SAIDA` (nearly always empty or `00:00`).
- Day-off sequence: `T_ESC_SEQUENCIAFOLGAFUNC` (`CODINTFUNC`, `COD_SEQ_FOLGA`, `DTSEQFLGFUNC`) → `T_ESC_SEQUENCIAFOLGA`. In use (372 rows in the last 12 months). Codes in [the table's page](schema/tables/GLOBUS45.T_ESC_SEQUENCIAFOLGAFUNC.md). No direct link to nyx's `restPatternId` / `restOffset`: only shown, in the sync's [current board](employee-sync.md#current-board-quadro-atual).

---

## Absences (for `CrewOccurrence`, later)

Days off, and how absences cross them: [days-off.md](days-off.md).

| Globus | Period | Valid rows | Use |
|---|---|---|---|
| `FLP_AFASTADOS` | `DTAFAST` … `DTRETAFAST` (null = open) | all | Leaves (INSS, maternity, unpaid…); reason `CODCONDI` |
| `FLP_FERIAS` | `GOZOINIFER` … `GOZOFINFER` | `STATUSFERIAS = 'N'` (`S` = cancelled) | Vacations; scheduled ones are there ahead of time |
| `T_ESC_AFASTAMENTO` | `DAT_INICIO` … `DAT_FIM`, `COD_FUNCSUBSTITUTO` | all | Scheduling-side absences, types in `T_ESC_TIPOAFASTAMENTO`. Only `FORA DE ESCALA` used in the last 12 months |

---

## Traps

- **Globus views** (`VW_FUNCIONARIOS`, `VW_FUNCIONARIOSSIT`, `VWESC_FUNCIONARIOSESCALA`) work for our user and return the same 1,016 rows, but take the function "as of" the session's payroll period (`VW_COMPETENCIATERMINAL`), which for our user is `2200-12-31`: they show future-dated changes as current. In code, read the base tables with an explicit date, as in [queries/employees.sql](queries/employees.sql). `VW_FUNCIONARIOS.SITUACAONACOMPET` agreed with `SITUACAOFUNC` on every row.
- "Not deleted" is `'N'` in Globus's status columns: `STATUSHISTSAL`, `STATUSQUITA`, `STATUSFERIAS`.
- Old companies (1, 3, 5, 444, 555, 666, 777, 999…) still have thousands of registers, some `A`. Always filter `CODIGOEMPRESA in (7, 9)`.
