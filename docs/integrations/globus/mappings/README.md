# Globus — mappings

> nyx records ↔ Globus codes, one CSV per kind of record. The CSV is the source of truth: edit it, then load it into nyx.

## Files

| File | nyx record | Globus | nyx field it fills |
|---|---|---|---|
| [localities.csv](localities.csv) | `TransitLocality` (`code`) | `T_ESC_LOCALIDADE.COD_LOCALIDADE` | `externalCodes.GLOBUS` |

## Format

- `;` separator, UTF-8, one row per nyx record, sorted by `nyx_code`.
- Columns: `nyx_code`, `nyx_name`, `globus_code`, `globus_name`. Names are there only to read the file; the key is `nyx_code`.
- `globus_code` may repeat: several nyx records can stand for one Globus record (e.g. `Term Cpa 1 - A` and `- B` → `13`).
- An empty `globus_code` means no Globus record yet.

## Rules

- **nyx is the reference** for which places exist, their names and coordinates. Globus has many old, inactive rows and outdated coordinates; it only supplies the code.
- A mapping enters the CSV once the operation has confirmed it.

## Loading into nyx

The nyx CSV import updates existing records by key and merges `externalCodes` (other systems' codes are kept). It accepts only known columns, so build the import file from the mapping with just the key and the code:

```
code;externalCodes.GLOBUS
A0217-001;27
```
