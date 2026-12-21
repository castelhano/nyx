# Globus — crew sync

> The rules of the "Sincronizar" action on the crew list: what it reads from Globus, how it compares with nyx, what it suggests and what it writes. The data map behind it is [employees.md](employees.md).
> Status: implemented 2026-12-04. Code: `apps/api/src/modules/transit/crew/crew-sync/` (comparison and apply), `apps/api/src/modules/integrations/globus/` (connection and source), `apps/web/src/app/transit/crew-member/` (the modal).

---

## Scope

- **On demand**, from the crew list: the user picks a source (Globus is the only one), the branches and what to compare (new, status, shift), reviews the differences and applies the ones they confirm. Nothing runs on a schedule, nothing is applied without confirmation.
- Fields synced: **new crew members, status (with leave and termination), shift**. Not synced: phone, e-mail, licence, course, rest pattern, salary changes after hiring.
- Globus is the reference for all of them, for now.

---

## What is read

One read of the whole register of the selected companies (~1k rows, cheap), with two sets:

1. **Candidates:** non-`D` rows with a crew function (today `240 MOTORISTA`).
2. **Known:** every row whose chapa is an nyx `Employee.code` of the selected branches, any status or function. This explains why someone left the candidate set.

Queries: [queries/employees.sql](queries/employees.sql) (query 1 for the register, 2 for leaves, 3 for shifts).

Dates come as text (`to_char(…, 'YYYY-MM-DD')`), never as Oracle `DATE` → JS `Date`, so no time zone can shift them by a day.

---

## Source configuration

Kept in code with the source (no settings screen yet):

| Key | Globus | nyx |
|---|---|---|
| Company → branch | `7`, `9` | `RC Jd Vitoria`, `VP Rod Parque` (`Branch.name`) |
| Crew functions → job title | `240` | `Motorista` (`JobTitle.name`; the crew role comes from `CrewRoleJobTitle`) |
| Contract type | `CODVINC` `10` (CLT), `55` (aprendiz) | `CLT`, `APPRENTICE` |
| Shift | `T_ESC_PARAMFUNC.FLG_TURNO1..3` | `CrewShift.code` `1P`, `2P`, `3P` |

A Globus value with no entry in the map is never guessed: the row shows "sem mapeamento" and can't be applied.

---

## Matching

- **By chapa only:** `Employee.code = ltrim(CHAPAFUNC, '0')`.
- **Rehire:** Globus gives the person a new chapa. The user updates `Employee.code` (and adds the old chapa to `notes`) **before** syncing. If they don't, the new chapa shows up as new while its CPF already exists in nyx: the row is flagged "possível recontratação: atualize a matrícula de `<code>`" and can't be applied (the CPF is unique in nyx).

---

## Differences and suggestions

| Group | When | Suggested | Checked by default |
|---|---|---|---|
| **Novos** | Candidate whose chapa isn't in nyx | Create employee, contract, crew member, shift | yes; **no** when on leave in the source (likely left out on purpose) |
| **Desligados** | Globus `D`, nyx not `TERMINATED` | `TERMINATED` on `DTDESLIGQUITA` | yes |
| **Saíram do quadro** | Globus non-`D`, function no longer a crew function | `TERMINATED`, note "função alterada para `<DESCFUNCAO>`" | yes |
| **Afastados** | Globus `F`, nyx `ACTIVE` | `ON_LEAVE` (reason and expected return shown, and in the note) | yes |
| **Retornos** | Globus `A`, nyx `ON_LEAVE` | `ACTIVE` | yes |
| **Reativação** | nyx `TERMINATED`, Globus `A` on the same chapa (the user updated it), `DTADMFUNC` after the last contract | `ACTIVE` + new contract | yes |
| **Turno** | Globus shift ≠ current `CrewMemberShift` | New shift from the "a partir de" date | yes |
| **Decisão** | nyx `INACTIVE`; or nyx `TERMINATED` and Globus non-`D` with the same admission | see below | — |
| **Não encontrados** | nyx chapa absent from Globus | Nothing (information only) | — |

**`INACTIVE` (Decisão).** Shown on **every** sync, in its own section above the others and highlighted, so no one is forgotten there. Each row asks "manter" / "ajustar"; the suggestion follows Globus:

| Globus | Suggested |
|---|---|
| `A` | keep `INACTIVE` |
| `F` | keep `INACTIVE` (out of the roster either way) |
| `D` (or no longer a crew function) | terminate |

nyx `TERMINATED` while Globus is `A`/`F` with **no newer admission** (terminated in nyx by hand): also a Decisão, suggesting "manter desligado"; "reativar" restores the source's status without a new contract.

---

## What is written

**New crew member**

| nyx | Value |
|---|---|
| `Employee.code` | `ltrim(CHAPAFUNC, '0')` |
| `fullName` | `NOMECOMPLETOFUNC`, normalized |
| `preferredName` | First and last name of `fullName`, skipping particles (`Luiz Fernando Dias dos Santos` → `Luiz Santos`) |
| `taxId` | CPF, masked |
| `dateOfBirth`, `gender` | `DTNASCTOFUNC`, `SEXOFUNC` (`M`/`F`) |
| `hireDate`, `status` | `DTADMFUNC`, `ACTIVE` (`ON_LEAVE` if Globus `F`) |
| `Contract` | job title and type from the map; `startDate` = `DTADMFUNC`; `salary` = `SALBASE` of the current `FLP_HISTORICOSALARIAL` row; `weeklyHours` = `FLP_FUNCAO.HRSEMFUNCAO`; `workDaysPerWeek` = **5** (no Globus field; the operation moves to 5x2 on 2026-12-16) |
| `CrewMember` | role from the job title, everything else at its default. Rest pattern comes from the shift; `restOffset` (day-off group) starts at `0`, to be set by the user |
| `CrewMemberShift` | the Globus shift, from the "a partir de" date |

**Shift change:** closes the current `CrewMemberShift` on the day before "a partir de" and opens the new one. History is never overwritten.

**"A partir de"** (one per branch, editable): defaults to the later of **today** and the **day after the last generated roster** of the branch (latest `RosterGeneration.toDate` for drivers), so a roster already generated is not changed under it.

**Status change:** sets `Employee.status` (and `terminationDate = DTDESLIGQUITA` when terminating) plus the note line. Nothing else is touched: contract, shift and roster stay as they are, as when the status is changed by hand today; the crew portal already closes for `TERMINATED`.

**Reactivation:** `status = ACTIVE`, `terminationDate` cleared, a new `Contract` built as for a new crew member.

**Notes:** every status change written by the sync puts one line **before** what `Employee.notes` already holds, separated by `--`:

```
03/12/2026 Sync Globus: desligado em 10/11/2026, motivo 21 A PEDIDO S/JUSTA CAUSA
--
<previous notes>
```

**Audit:** every applied change is an `EmployeeChange` with origin `SYNC` and the user who confirmed it.

**Applying:** the apply reads the source again and redoes the comparison; only the chosen items whose data is the same as in the preview are written (the others come back as "mudou, consulte de novo"). Each item runs in its own transaction, so one error doesn't stop the rest. Reading needs `read` on `CrewMember`; applying needs `update` on `CrewMember` and `Employee` (plus `create` when there are new ones), and every branch must be in the user's reach.

---

## Normalization

Applied to Globus values before comparing and before writing:

| Field | Globus | nyx | Rule |
|---|---|---|---|
| Names | Upper case, ASCII only (no accents seen in 1,016 rows) | Title case, no accents | Remove diacritics (NFD, drop marks: `JOÃO` → `JOAO`), trim, collapse spaces, title case with `da`, `de`, `do`, `das`, `dos`, `e` in lower case: `JOÃO DA SILVA` → `Joao da Silva` |
| CPF | 11 digits | `000.000.000-00` | Left-pad to 11 digits, apply the mask |
| Chapa | `030496` | `30496` | `ltrim('0')` |
| Dates | `DATE` | date only | Read as `YYYY-MM-DD` text |
| Sex | `M` / `F` | `MALE` / `FEMALE` | Map |

Normalization applies **only to new records**, on creation. Existing records are never compared or rewritten by the sync, which keeps it simple and fast. (Names already in nyx use `Dos`/`Da`: 260 of 394 locally. Aligning them is a separate one-off, if wanted.)

---

## Current board ("Quadro atual")

A button on the modal's first step downloads `quadro-globus-<date>.xlsx`: one tab per branch checked (`RC`, `VP`), columns Matrícula, Nome, Período, Folga. It is Globus's own picture, shown as it is there: nothing is compared, mapped or stored, and people not yet in nyx are included.

- **Who:** `SITUACAOFUNC = 'A'` with a crew function (`240`). People on leave are out.
- **Folga:** the day-off code (`COD_SEQ_FOLGA`) in force today; changes scheduled ahead are not shown. The codes are in [T_ESC_SEQUENCIAFOLGAFUNC](schema/tables/GLOBUS45.T_ESC_SEQUENCIAFOLGAFUNC.md). They have no direct link to nyx's rest patterns (user, 2026-12-21).
- **Período:** `1P`–`4P` from the shift flags; empty when none is set.
- The button shows only for sources that implement `CrewSource.board`. It needs `read` on `CrewMember` and the branches in the user's reach.

---

## Running it

The API reaches Globus over the Oracle connection described in [access.md](access.md#running-in-the-api), which also lists what the server needs.
