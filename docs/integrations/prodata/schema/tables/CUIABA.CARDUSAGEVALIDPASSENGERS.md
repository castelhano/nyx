# CUIABA.CARDUSAGEVALIDPASSENGERS

> One row per valid card use on a bus validator. With `CUT_ID = 1` it is a boarding.

| | |
|---|---|
| Area | Usage |
| Status | `partial` |
| Rows | ~1 M per day for the whole city; Rápido + Vpar ~75 k (2026-12-17) |
| Primary key | `CUVP_ID` (`PK_CUVALIDPASSENGERS`) |
| nyx counterpart | None stored per row: aggregated into line demand. `CUVP_ID` identifies a validation in a review's decisions |

110 columns; most are card/purse internals. Failed attempts are in `CARDUSAGEINVALIDPASSENGERS`, not here.

---

## Columns used

| Column | Type | Meaning | Sample values | Seen |
|---|---|---|---|---|
| `CUVP_ID` | `NUMBER(20)` | Validation id (PK). Beyond JS safe integer range in theory: read as string | `1545060794` | 2026-12-18 |
| `CU_DATETIME` | `DATE` | When the card was validated, Cuiabá wall clock, to the second. Indexed | `2026-12-17 07:00:04` | 2026-12-18 |
| `CUT_ID` | `NUMBER(2)` | Usage type → `CARDUSAGETYPES`. `1` passenger use, `2` recharge on board | `1`, `2` | 2026-12-18 |
| `BS_ID` | `NUMBER(2)` | Boarding status → `BOARDINGSTATUS`. `0` normal, `1` integration, `6` passe social | `0`, `1` | 2026-12-18 |
| `CU_TPID` | `NUMBER(5)` | Operator → `TRANSPORTPROVIDERS.TP_ID` | `22` Rápido, `23` Vpar | 2026-12-18 |
| `LD_ID` | `NUMBER(5)` | Line set on the validator → `LINEDETAILS` | `33` (308), `255` (308B) | 2026-12-18 |
| `CU_VEHID` | `NUMBER(8)` | Vehicle number, same as Cittati's `prefixo` | `1121` | 2026-12-18 |
| `UDTM_ID` | `NUMBER(20)` | Validator trip → `USAGEDATATRIPMT` (gives the direction). Always filled and found for Rápido/Vpar | `103924252` | 2026-12-18 |
| `APP_ID` | `NUMBER(4)` | Card application → `APPLICATIONS` | `500` COMUM, `400` VT, `720` botoeira | 2026-12-18 |
| `APP_ISS_ID`, `ISS_ID` | `NUMBER(4)` | Application issuer / card issuer. Always `71` | `71` | 2026-12-18 |
| `CD_ID`, `CRD_SNR` | `NUMBER` | With `ISS_ID`: the card number (`71.01.00012345`) | | 2026-12-18 |
| `CU_FAREVALUE` | `NUMBER(5)` | Fare charged | | 2026-12-18 |
| `CUVP_LATITUDE`, `CUVP_LONGITUDE` | `NUMBER(9)` | Position of the validation; `0` on part of the rows | `-15.56551`, `-56.12831` | 2026-12-18 |

`LS_ID` (line section?), `CUVP_ITG_*` (integration details: source line, vehicle, direction of the first leg) exist and aren't used yet.

---

## Indexes that matter

| Index | Columns |
|---|---|
| `IDX_CUVP_DATETIME` | `CU_DATETIME` |
| `IDX_CUVP_TRUNCDATETIME` | `TRUNC(CU_DATETIME)` (function index) |
| `IDX_CUVALPASS_UDTMID` | `UDTM_ID` |
| `IDX_CUVALIDPASSENGERS_CARTAO` | card: `ISS_ID, CD_ID, CRD_SNR, APP_ISS_ID, APP_ID` |

No index on `CU_TPID`, `LD_ID` or `CU_VEHID`: always narrow by `CU_DATETIME` first.

---

## Notes

- **Demand filter:** `CUT_ID = 1 AND BS_ID IN (0, 1, 6)`. On 2026-12-17 no Rápido/Vpar row had `BS_ID = 6`.
- **Line and direction may be wrong**: they are what the driver left on the validator. Vehicle and time are reliable.
- **Botoeira** (cash passenger registered by the driver's button) is a row here with `APP_ID = 720` (`BOTOEIRA MF`). Only on F01 (Rápido, Marfrig).
- Distribution, Rápido + Vpar, 2026-12-17 07:00–08:00: `COMUM` (500) and `VT` (400) are about 60 %; then `IDOSO CBA` (801), `ESC 100% GRAT` (900), `MELHOR IDADE.` (813), PNE (610/611), `ESPECIAL` (600).

---

## Queries

The query nyx uses: [../../queries/validations.sql](../../queries/validations.sql).

```sql
-- checked 2026-12-18: Rápido/Vpar, one day, by usage type and status
select h.CU_TPID, h.CUT_ID, h.BS_ID, count(*) n
  from CUIABA.CARDUSAGEVALIDPASSENGERS h
 where h.CU_DATETIME >= to_date('2026-12-17', 'YYYY-MM-DD')
   and h.CU_DATETIME <  to_date('2026-12-18', 'YYYY-MM-DD')
   and h.CU_TPID in (22, 23)
 group by h.CU_TPID, h.CUT_ID, h.BS_ID;
```
