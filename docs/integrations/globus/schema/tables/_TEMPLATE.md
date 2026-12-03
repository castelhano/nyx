# OWNER.TABLE

> One line: what a row of this table is.

| | |
|---|---|
| Area | e.g. Lines, Localities, Fleet, Staff, Planning, Operation |
| Status | `found` / `partial` / `mapped` |
| Rows | ~N (date) |
| Primary key | `COLUMN` |
| nyx counterpart | e.g. `TransitLine` (`externalCodes.GLOBUS` = `COLUMN`) |

---

## Columns used

Only the columns nyx reads or that explain the others.

| Column | Type | Meaning | Sample values | Seen |
|---|---|---|---|---|
| `COLUMN` | `NUMBER(10)` | | | YYYY-MM-DD |

---

## Relationships

| Column | → Table.Column | Kind | Seen |
|---|---|---|---|
| `COLUMN` | `OWNER.OTHER.COLUMN` | FK in catalog / by data | YYYY-MM-DD |

---

## Notes

Filters needed (active rows, company, dates), traps and anything that surprised.

---

## Queries

```sql
-- checked YYYY-MM-DD
select ...
```
