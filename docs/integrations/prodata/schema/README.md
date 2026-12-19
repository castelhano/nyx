# Prodata — database map

> The Prodata tables nyx reads, mapped as they become needed. Not a full dictionary. Same conventions as the Globus map (`docs/integrations/globus/schema/README.md`): a fact carries the date it was seen, a guess stays `?`.

---

## Index

Every table lives in the schema **`CUIABA`**. Names are English and abbreviated (Prodata's own product); the catalog has **no comments** on tables or columns.

| Area | Table | What it holds | Status |
|---|---|---|---|
| Usage | [CARDUSAGEVALIDPASSENGERS](tables/CUIABA.CARDUSAGEVALIDPASSENGERS.md) | One row per valid card use on a validator: the boarding | `partial` |
| Usage | [USAGEDATATRIPMT](tables/CUIABA.USAGEDATATRIPMT.md) | The validator's trip: line + direction the driver set, start/stop | `partial` |
| Usage | `CARDUSAGEINVALIDPASSENGERS` | Failed attempts (same `CUT_ID` column). Not read | `found` |
| Usage | `USAGEDATAEMV`, `USAGEDATAQRCODEMEDIA` | EMV and QR Code uses. Don't pay the fare today; not read | `found` |
| Lines | [LINEDETAILS](tables/CUIABA.LINEDETAILS.md) | Line as validators know it: code (`LD_DESCSHORT`) and name | `partial` |
| Lines | `LINEMT` | Line master (`LM_ID`), parent of `LINEDETAILS`. Not read | `found` |
| Domains | [domains.md](domains.md) | `CARDUSAGETYPES`, `BOARDINGSTATUS`, `LINEDIRECTIONS`, `TRANSPORTPROVIDERS`, `APPLICATIONS` with their values | `mapped` |

---

## Relationships

```
TRANSPORTPROVIDERS (TP_ID)                 operator
        ▲ CU_TPID
        │
CARDUSAGEVALIDPASSENGERS (CUVP_ID) ──UDTM_ID──▶ USAGEDATATRIPMT (UDTM_ID) ──LDR_ID──▶ LINEDIRECTIONS
        │  LD_ID ─────────▶ LINEDETAILS (LD_ID) ◀──── LD_ID ──┘
        │  CUT_ID ────────▶ CARDUSAGETYPES
        │  BS_ID ─────────▶ BOARDINGSTATUS
        └  (APP_ISS_ID?, APP_ID) ▶ APPLICATIONS (ISS_ID, APP_ID)
```

| From | → To | Kind | Seen |
|---|---|---|---|
| `CARDUSAGEVALIDPASSENGERS.UDTM_ID` | `USAGEDATATRIPMT.UDTM_ID` | FK in catalog (`FK_UDTMT_CUVALPASS`) | 2026-12-18 |
| `CARDUSAGEVALIDPASSENGERS.LD_ID` | `LINEDETAILS.LD_ID` | by data (no FK) | 2026-12-18 |
| `CARDUSAGEVALIDPASSENGERS.CU_TPID` | `TRANSPORTPROVIDERS.TP_ID` | by data (no FK) | 2026-12-18 |
| `CARDUSAGEVALIDPASSENGERS.CUT_ID` | `CARDUSAGETYPES.CUT_ID` | by data (no FK) | 2026-12-18 |
| `CARDUSAGEVALIDPASSENGERS.BS_ID` | `BOARDINGSTATUS.BS_ID` | by data (no FK) | 2026-12-18 |
| `CARDUSAGEVALIDPASSENGERS.APP_ID` (+ `APP_ISS_ID`?) | `APPLICATIONS (ISS_ID, APP_ID)` | by data; the issuer column pairing is a guess, both are `71` | 2026-12-18 |
| `USAGEDATATRIPMT.LDR_ID` | `LINEDIRECTIONS.LDR_ID` | by data | 2026-12-18 |
| `USAGEDATATRIPMT.LD_ID` | `LINEDETAILS.LD_ID` | by data | 2026-12-18 |
| `LINEDETAILS.LM_ID` | `LINEMT.LM_ID` | by name | 2026-12-18 |

---

## Abbreviations

| Prefix / name | Meaning |
|---|---|
| `CU_`, `CUVP_` | Card usage / card usage valid passengers |
| `CUT` | Card usage type |
| `BS` | Boarding status |
| `TP` | Transport provider (operator) |
| `LD` / `LM` | Line detail / line master |
| `LDR` | Line direction |
| `UDTM` | Usage data trip master (the validator's trip) |
| `DVS` | Device (validator)? `UDTM_DTSTART_DVS` = start as recorded by the device |
| `ISS` / `CD` / `CRD_SNR` | Card issuer / card design? / card serial number. Card number as printed = `ISS.CD.SNR` |
| `APP` | Card application (product: comum, VT, escolar, idoso…) |
