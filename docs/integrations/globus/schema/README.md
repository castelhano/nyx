# Globus — database map

> The Globus tables nyx cares about, mapped as each one becomes needed. Not a full dictionary: a table enters here when a task needs it, and grows as it's used.

---

## How to map a table

1. Find it: search the catalog by name, column or comment ([discovery.sql](../queries/discovery.sql)).
2. Copy [`_TEMPLATE.md`](tables/_TEMPLATE.md) to `tables/<OWNER>.<TABLE>.md` (upper case, as Oracle names it).
3. Fill in the columns nyx uses (not all of them), the keys, and sample values seen.
4. Add each relationship found to [relationships.md](relationships.md), and the table to the index below.
5. Unknown abbreviations in column names go in [glossary.md](glossary.md).

**Status of a table**

| Status | Meaning |
|---|---|
| `found` | Exists and was located; columns not reviewed |
| `partial` | The columns nyx uses are mapped and checked against data |
| `mapped` | Keys, relationships and the meaning of the columns used are checked |

Each fact carries the date it was seen. A guess stays marked `?` until a query confirms it.

---

## Index

All Globus tables live in the schema **`GLOBUS45`** (6,921 tables, 2026-12-03). The read-only user sees nothing else besides Oracle's own schemas.

| Area | Table | What it holds | nyx counterpart | Status |
|---|---|---|---|---|
| Lines | [BGM_CADLINHAS](tables/GLOBUS45.BGM_CADLINHAS.md) | Line register, one row per line per company | `TransitLine` | `partial` |
| Lines | [T_TRF_PARAMETROS_LINHA](tables/GLOBUS45.T_TRF_PARAMETROS_LINHA.md) | Extra line parameters, 1:1; holds **Linha Disponível** | `TransitLine` | `partial` |
| Localities | [T_ESC_LOCALIDADE](tables/GLOBUS45.T_ESC_LOCALIDADE.md) | Localities: terminals, line ends, relief points, garages and every bus stop | `TransitLocality` | `partial` |
| Companies | `CTR_CADEMP` | Company: `CODIGOEMPRESA`; name via `CODINTEMPAUT` → `CTR_EMPAUTORIZADAS.NOMEFANTASIAEMPRESA` / `RSOCIALEMPRESA` | — | `found` |
| Companies | `CTR_FILIAL` | Branch of a company (`CODIGOEMPRESA` + `CODIGOFL`) | — | `found` |
| Companies | `CTR_GARAGEM` | Garage: `CODIGOGA`, `NOMEGA` | — | `found` |
| Staff | [FLP_FUNCIONARIOS](tables/GLOBUS45.FLP_FUNCIONARIOS.md) | Staff register, one row per employment; status `A`/`F`/`D` | `Employee` | `partial` |
| Staff | [FLP_HISTORICOSALARIAL](tables/GLOBUS45.FLP_HISTORICOSALARIAL.md) | Position history; current row → function (`FLP_FUNCAO`) | `Contract.jobTitle` | `partial` |
| Staff | [FLP_DOCUMENTOS](tables/GLOBUS45.FLP_DOCUMENTOS.md) | Documents: CPF, CNH, course | `Employee.taxId`, `CrewMember` licence | `partial` |
| Staff | [FLP_AFASTADOS](tables/GLOBUS45.FLP_AFASTADOS.md) | Leave periods; open row = on leave | `ON_LEAVE`, `CrewOccurrence` | `partial` |
| Staff | [FLP_QUITACAO](tables/GLOBUS45.FLP_QUITACAO.md) | Termination settlements; date and reason | `Employee.terminationDate` | `partial` |
| Staff | [T_ESC_PARAMFUNC](tables/GLOBUS45.T_ESC_PARAMFUNC.md) | Scheduling parameters; work shift flags | `CrewMemberShift` | `partial` |
| Staff | `FLP_FUNCAO` | Functions (cargos): `CODFUNCAO`, `DESCFUNCAO`; `240` MOTORISTA | `JobTitle` | `found` |
| Staff | `BGM_FUFIXO_FUNCAO` | Functions each module treats as driver/conductor/mechanic | — | `found` |
| Staff | `FLP_CONDICAO`, `FLP_MOTIVODESLIG` | Leave reasons; termination reasons | — | `found` |
| Staff | [FLP_FERIAS](tables/GLOBUS45.FLP_FERIAS.md) | Vacations: `GOZOINIFER`…`GOZOFINFER`, valid if `STATUSFERIAS = 'N'` | `CrewOccurrence` | `partial` |
| Staff | `T_ESC_TURNO` | Shift names per company (`1P MANHA`…) | `CrewShift` | `found` |
| Staff | [T_ESC_SEQUENCIAFOLGAFUNC](tables/GLOBUS45.T_ESC_SEQUENCIAFOLGAFUNC.md) | Day-off sequence per employee, dated | — (shown, not mapped) | `partial` |
| Staff | `T_ESC_SEQUENCIAFOLGA`, `T_ESC_TIPOFOLGA` | Day-off sequences and the pattern behind each | — | `found` |
| Staff | [T_ESC_CALENDARIOFOLGA](tables/GLOBUS45.T_ESC_CALENDARIOFOLGA.md) | Dates of each day-off sequence | — | `partial` |
| Staff | [T_ESC_SUBSTFOLGA](tables/GLOBUS45.T_ESC_SUBSTFOLGA.md) | Days off entered per employee, and swaps; types in `T_ESC_TIPOSUBSTFOLGA` | — | `partial` |
| Staff | [T_ESC_RETIRAFOLGA](tables/GLOBUS45.T_ESC_RETIRAFOLGA.md) | Calendar days off removed for an employee | — | `partial` |
| Staff | [FRQ_DIGITACAOMOVIMENTO](tables/GLOBUS45.FRQ_DIGITACAOMOVIMENTO.md) | Attendance: planned and recorded occurrence per employee and day | — | `partial` |
| Staff | `FRQ_OCORRENCIA`, `FRQ_DIGITACAO` | Attendance occurrence codes; daily hours (parent of the entries) | — | `found` |
| Staff | [T_ESC_AFASTAMENTO](tables/GLOBUS45.T_ESC_AFASTAMENTO.md) | Scheduling-side absences; types in `T_ESC_TIPOAFASTAMENTO` | `CrewOccurrence` | `partial` |
| Planning | [T_ESC_SERVICODIARIA](tables/GLOBUS45.T_ESC_SERVICODIARIA.md) | Services of the roster of a date, with driver and vehicle | — | `partial` |
| Planning | `T_ESC_ESCALADIARIA` | Rosters generated for a date (`DAT_ESCALA` + `COD_INTESCALA`), with line and day type | — | `found` |
| Planning | [T_ESC_SERVICOPADRAO](tables/GLOBUS45.T_ESC_SERVICOPADRAO.md) | Services of a standard roster, with the usual driver | — | `partial` |
| Planning | `T_ESC_ESCALAPADRAO` | Standard rosters: line, day type, active or not | — | `found` |

---

## Files

| File | Content |
|---|---|
| `README.md` | This index and the method |
| [relationships.md](relationships.md) | Joins between tables, as checked |
| [glossary.md](glossary.md) | Abbreviations and codes seen in Globus names and values |
| [tables/](tables/) | One file per table |
