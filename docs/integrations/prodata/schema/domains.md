# Prodata — domain tables

> Small lookup tables and the values nyx relies on. All in schema `CUIABA`. Read 2026-12-18.

---

## CARDUSAGETYPES — `CUT_ID`

What kind of card use a row is.

| `CUT_ID` | `CUT_DESC` | Relevance |
|---|---|---|
| **1** | `PASSENGER USE` | **The boarding.** The only type nyx counts |
| 2 | `PASSENGER RECHARGE` | Recharge on board; present in the valid-passengers table (~500/day per operator) and excluded |
| 3 | `HOT LIST` | |
| 4 | `OPERATOR USE` | |
| 5 | `ON-BOARD SALE` | |
| 8 | `REJECTED CARD` | |
| 28 / 29 | `QRCODE PASS` / `REJECTED QRCODE` | |
| 30 / 31 | `EMV TRANSACTION` / `EMV REJECTED` | |

Others: 6 `COB. DATA COLLECT`, 7 `MAGNETIC USE`, 10 `TRANSFER MAGNETIC`, 11 `Tanque Cheio`, 12 `Expired Recharges`, 13 `REVALID STUDENT`, 14 `OPER DEBITED CREDITS`, 15 `PENALTYDEBIT_FOR_SEC`, 16 `CREDIT ADJUST`, 17 `REATIVATION CARD`, 20 `SECTION ENTRY`, 21 `INVALID EXIT ZONE`, 22 `CARD CONVERSION`, 23 `ANTICIPATE EXIT SEC.`, 24 `EXPECTED EXIT SEC.`, 25 `TICKET CANCEL`, 26 `CANCELED TICKET`, 27 `TRANSF EMTU`.

---

## BOARDINGSTATUS — `BS_ID`

| `BS_ID` | `BS_DESC` | Counted |
|---|---|---|
| **0** | `NORMAL` | yes |
| **1** | `INTEGRATION` | yes: a transfer is still a boarding on this line |
| 2 | `ATTENDANT` | no |
| 3 | `ENTRY` | no |
| 4 | `EXIT` | no |
| **6** | `P_SOCIAL` (passe social) | yes |
| 10 | `REATIVATION` | no |
| 11 | `TESTE` | no |
| 32 | `FREQUENCY` | no |

---

## LINEDIRECTIONS — `LDR_ID`

| `LDR_ID` | `LDR_DESC` | nyx |
|---|---|---|
| 0 | `IDA` | `OUTBOUND` |
| 1 | `VOLTA` | `INBOUND` |

No circular value.

---

## TRANSPORTPROVIDERS — `TP_ID` (operators)

| `TP_ID` | `TP_DESC` | nyx |
|---|---|---|
| **22** | `RAPIDO CUIABA` | Rápido, in scope |
| **23** | `VPAR TRANSPORTES` | Vpar, in scope |
| 19 | `INTEGRAÇÃO TRANSPORTES` | only its part of the 409 (shared with Vpar) |
| 21 | `CARIBUS TRANSPORTES E SERVIÇOS` | maybe later |
| 8 | `CMT URBANO` | |
| 18 | `CONSORCIO METROPOLITANO TRANSP` | |
| 6 | `UNIAO (VZG) TRANSPORTES E TURISMO LTDA` | |
| 10 / 11 | `MTU-VARZEA GRANDE` / `MTU-CUIABA` | terminals |

Also: 0 `DEFAULT`, 1–3 test companies (inactive), 7 `SETA`, 9 `UNIAO (ITM-CR)`, 12 `EXPRESSO NORTE SUL`, 13 `EXPRESSO NOVA CUIABA` (inactive), 14 `PRINCESA DO SOL` (inactive), 15 `PANTANAL`, 16 `STETT-MT`, 17 `STU`, 20 `SMTU`, 9999 `RECARGA`.

---

## APPLICATIONS — `(ISS_ID, APP_ID)`

Card products. 67 rows, all with `ISS_ID = 71`. The ones that show on Rápido/Vpar boardings:

| `APP_ID` | `APP_DESCSHORT` | What |
|---|---|---|
| 500 | `COMUM` | Common fare |
| 400 | `VT` | Vale-transporte |
| 801 | `IDOSO CBA` | Elderly, Cuiabá |
| 813 | `MELHOR IDADE.` | Elderly |
| 800 | `MELHOR IDADE` | Elderly (IDOSO) |
| 900 | `ESC 100% GRAT` | Student, free |
| 901 | `ESCOLAR 50%` | Student, half |
| 600 | `ESPECIAL` | Special needs (physical) |
| 610 / 611 | `PNE C/AC` / `ACOMP. PNE` | Special needs / companion |
| 620 / 621, 630 / 631 | `GRATUIDADE H` / `ACOMP H`, `GRATUIDADE N` / `ACOMP N` | Free passes (HIV, neoplasia) and companions |
| 700 | `FUNCIONAL` | Staff |
| 505 | `PORTADOR` | Bearer card |
| 590 | `CUIABA CARD` | |
| **720** | `BOTOEIRA MF` | **Botoeira Marfrig**: cash passenger registered by the driver's button, F01 only |

Not seen on Rápido/Vpar boardings: `BOTOEIRAS` (100), `BOT.TRANSDATA` (105), `QRCODE` (110), `QRCODE - ABT` (111), `EMV` (112).
