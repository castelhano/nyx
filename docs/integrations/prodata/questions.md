# Prodata — open questions

> Questions about the Prodata data, for Prodata, for whoever wrote the extractor, or internal. Move an answer to [access.md](access.md) or [schema/](schema/README.md) once it's settled.

---

## Open

| # | Question | To | Status |
|---|---|---|---|
| 1 | `USAGEDATATRIPMT` (validator trip): does a new row start each time the driver switches line/direction on the validator, and what closes it (`UDTM_DTSTOP_DVS`)? On 2026-12-17 the median length was 50 min and IDA/VOLTA were balanced (1,238 / 1,107), so drivers do switch most of the time. | Prodata / data | to check against Cittati trips |
| 2 | `APPLICATIONS` has a composite key `(ISS_ID, APP_ID)`. Does the validation's application pair with `APP_ISS_ID` or with `ISS_ID`? Today both are `71` on every row, so it doesn't change any result yet. | data | low priority |
| 3 | `CUVP_LATITUDE` / `CUVP_LONGITUDE`: how often are they filled (0 on part of the rows)? Could help infer direction on lines without GPS. | data | later |
| 4 | Which Prodata line codes don't exist in nyx, or exist with another code? Codes already come as nyx uses them on 2026-12-17 (`A22`, `206B`, `032`); the old `902 → A22` mapping of the outside tool looks unnecessary. | internal | check on first run |
| 5 | The extractor's credentials are written in the script. Change the password once nyx reads with its own `.env`? | internal | to decide |

---

## Answered

| # | Question | Answer |
|---|---|---|
| — | Does `CARDUSAGEVALIDPASSENGERS` have a key per validation? | Yes: `CUVP_ID`, primary key `PK_CUVALIDPASSENGERS`. Catalog, 2026-12-18 |
| — | What do `CUT_ID = 1` and `BS_ID IN (0, 1, 6)` mean? | `CUT_ID` → `CARDUSAGETYPES`: 1 = `PASSENGER USE`. The same table also holds `CUT_ID = 2` (`PASSENGER RECHARGE`, ~500/day per operator), which the filter drops. `BS_ID` → `BOARDINGSTATUS`: 0 `NORMAL`, 1 `INTEGRATION`, 6 `P_SOCIAL`. Catalog, 2026-12-18 |
| — | Where do failed validations go? | To another table, `CARDUSAGEINVALIDPASSENGERS`. This one holds only valid uses. Catalog, 2026-12-18 |
| — | Does integration count as demand? | Yes: it's a boarding on that line. User, 2026-12-18 |
| — | EMV, QR Code, cash | EMV and QR Code don't pay the fare today. Cash exists only as **botoeira** (the driver presses a button): only on Rápido's F01, where it shows as `APP_ID = 720` (`BOTOEIRA MF`, Marfrig): 486 of F01's 594 rows on 2026-12-17. Vpar has no botoeira. User + data, 2026-12-18 |
| — | Is any validation lost in the join with `USAGEDATATRIPMT`? | No: every row of Rápido and Vpar on 2026-12-17 had a `UDTM_ID` that exists. Data, 2026-12-18 |
| — | Prodata vehicle number vs Cittati `prefixo` | Same numbering. User, 2026-12-18 |
