# CUIABA.USAGEDATATRIPMT

> The validator's trip: a stretch of time during which the validator kept one line and direction, as the driver set them.

| | |
|---|---|
| Area | Usage |
| Status | `partial` |
| Rows | 2,345 for Rápido + Vpar on 2026-12-17 (182 vehicles) |
| Primary key | `UDTM_ID` (`PK_USAGEDATATRIPMT`) |
| nyx counterpart | None. Not a GPS trip: Cittati trips are the reference where they exist |

---

## Columns used

| Column | Type | Meaning | Sample values | Seen |
|---|---|---|---|---|
| `UDTM_ID` | `NUMBER` | Trip id; `CARDUSAGEVALIDPASSENGERS.UDTM_ID` points here | `103924252` | 2026-12-18 |
| `LD_ID` | `NUMBER` | Line → `LINEDETAILS` | `33` | 2026-12-18 |
| `LDR_ID` | `NUMBER` | Direction → `LINEDIRECTIONS`: `0` IDA, `1` VOLTA | `0` | 2026-12-18 |
| `UDTM_DTSTART_DVS` / `UDTM_DTSTOP_DVS` | `DATE` | Start / stop as recorded by the validator (wall clock) | `05:37:37` → `07:34:49` | 2026-12-18 |
| `UDTM_TRIPNUMBER` | `NUMBER` | Sequence of the trip in the validator's day? | `1`, `2`, `3` | 2026-12-18 |
| `UDTM_LATITUDE`, `UDTM_LONGITUDE` | `NUMBER` | Position at start?; `0` on some rows | | 2026-12-18 |

Also: `DVS_ID`, `DVT_ID` (device / device type?), `LS_ID`, `UDS_ID`, `UDTM_TRIPUNIQUEID`, `CSM_ID`, `UDTM_SERVICEID` (null on the samples).

---

## Notes

- This is where the Prodata **direction** of a validation comes from: `CARDUSAGEVALIDPASSENGERS → UDTM_ID → LDR_ID`. The validation itself has no direction column besides the integration fields.
- 2026-12-17, Rápido + Vpar: median length 50 min, 1,238 IDA / 1,107 VOLTA. Drivers usually switch direction, but a trip of ~2 h (`103924252`, line 308, IDA, 05:37–07:34) shows one that kept the same direction across a round trip. That's the wrong direction nyx corrects with GPS.
- For lines with no GPS (F01, 032, 033, 034), this is the only direction there is.

---

## Queries

```sql
-- checked 2026-12-18: validator trips that carried Rápido/Vpar validations on one day
select count(*) trips,
       round(median((u.UDTM_DTSTOP_DVS - u.UDTM_DTSTART_DVS) * 1440)) med_min,
       sum(case when u.LDR_ID = 0 then 1 else 0 end) ida,
       sum(case when u.LDR_ID = 1 then 1 else 0 end) volta
  from CUIABA.USAGEDATATRIPMT u
  join (select UDTM_ID from CUIABA.CARDUSAGEVALIDPASSENGERS
         where CU_DATETIME >= to_date('2026-12-17', 'YYYY-MM-DD')
           and CU_DATETIME <  to_date('2026-12-18', 'YYYY-MM-DD')
           and CU_TPID in (22, 23) and CUT_ID = 1
         group by UDTM_ID) h on h.UDTM_ID = u.UDTM_ID;
```
