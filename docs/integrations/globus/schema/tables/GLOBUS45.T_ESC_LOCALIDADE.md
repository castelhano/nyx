# GLOBUS45.T_ESC_LOCALIDADE

> Localities (localidades): terminals, line ends, relief points, garages, and also every bus stop. One register shared by all companies.

| | |
|---|---|
| Area | Localities |
| Status | `partial` |
| Rows | 2,213 (2026-12-03), 1,869 with coordinates |
| Primary key | `COD_LOCALIDADE` |
| Referenced by | 124 foreign keys: lines (origin/destination), schedule programming, daily schedules, routes, sections, stops… |
| nyx counterpart | `TransitLocality.externalCodes.GLOBUS` = `COD_LOCALIDADE`. Mapping: [mappings/localities.csv](../../mappings/localities.csv) |

---

## Columns used

| Column | Type | Meaning | Sample values | Seen |
|---|---|---|---|---|
| `COD_LOCALIDADE` | `NUMBER` | Id. The code shown on screens (Origem/Destino of the line register) | `27`, `483` | 2026-12-03 |
| `DESC_LOCALIDADE` | `VARCHAR2` | Name. **Bus stops start with a space** (`' PÇA ALENCASTRO'`) | `JD. VITORIA` | 2026-12-03 |
| `DESC_LOCALIDADEABREV` | `VARCHAR2` | Short name, often empty | `VITOR`, `IPIRA` | 2026-12-03 |
| `FLG_GARAGEM` | `VARCHAR2(1)` | Garage `S`/`N`. Not reliable alone: `NORMAL` (1) and `A. SERRA 2ª ETAPA` (170) are flagged | | 2026-12-03 |
| `TIPO_LOCAL` | `NUMBER` | Kind → `GFO_TIPOLOCAL` (not mapped). `1`/`2` stops and points, `51` garages, empty for most line-end points | | 2026-12-03 |
| `LATITUDE`, `LONGITUDE` | `VARCHAR2` | **Outdated: don't use** (nyx's are the reference). Text, decimal comma, sometimes a leading space (`' -15,60068'`). Use `to_number(replace(trim(latitude), ',', '.'))` | `-15,536174` | 2026-12-03 |
| `CODIGO_INTEGRACAO` | `VARCHAR2` | Code in another system (fare collection?) `?` | `6929` | 2026-12-03 |
| `COD_EMPRESA` | `NUMBER` | Empty in 2,208 rows: localities are shared | | 2026-12-03 |

---

## Notes

- **The same place has several rows.** The register was never cleaned:
  - the point a line or schedule uses (`27 JD. VITORIA`, no leading space, low code) **and** the bus stop at the same spot (`451 ' P. FINAL J.VITORIA'`);
  - old duplicates: `20 TERM. ANTARTICA` / `58 TERM. ANTARCTICA`, `176` / `198 RES. PICOLLI`, `112` / `134 M. TAQUARA`, `97 VILA DA SERRA` / `136 V. DA SERRA`, `57` / `14734 SUCURI`, `111 PÇA ALENCASTRO` / `21056 EST ALENCASTRO`.
  - Many rows are old and inactive. The code to use is the one the lines and schedules of companies 7 and 9 use; nyx is the reference for which places exist.
- The line-end points often have **no coordinates** (`97 VILA DA SERRA`, `50 GAR RAPIDO`). The stops do.
- `1 NORMAL` is a placeholder (the "Terminal Secundário" of every line, origin and destination of the `B` variants), not a place.
- Where a locality is used (2026-12-03): line origin/destination in `BGM_CADLINHAS`; schedule programming in `T_ESC_HORARIOPROGRAMACAO.COD_LOCALIDADE` / `COD_LOC_REF`; relief (pegada) in `T_ESC_SERVICOPROGRAMACAO.COD_LOCPEGMOTORISTA` / `COD_LOCPEGCOBRADOR`; also `T_ESC_DADOS_GOAL` (empty), daily schedules, routes, sections.

---

## Queries

```sql
-- Localities used as origin or destination by the available lines of companies 7 and 9. Checked 2026-12-03
select x.cod_localidade, x.desc_localidade, x.desc_localidadeabrev,
       to_number(replace(trim(x.latitude), ',', '.')) lat, to_number(replace(trim(x.longitude), ',', '.')) lng,
       listagg(distinct u.papel || ':' || u.codigoempresa || '/' || u.codigolinha, ' ')
         within group (order by u.codigoempresa, u.codigolinha) usos
from (
  select l.codigoempresa, l.codigolinha, l.origemlinha loc, 'O' papel
  from globus45.bgm_cadlinhas l join globus45.t_trf_parametros_linha p on p.codintlinha = l.codintlinha
  where l.codigoempresa in (7, 9) and p.flg_linha_disponivel = 'S'
  union all
  select l.codigoempresa, l.codigolinha, l.destinolinha, 'D'
  from globus45.bgm_cadlinhas l join globus45.t_trf_parametros_linha p on p.codintlinha = l.codintlinha
  where l.codigoempresa in (7, 9) and p.flg_linha_disponivel = 'S'
) u
join globus45.t_esc_localidade x on x.cod_localidade = u.loc
group by x.cod_localidade, x.desc_localidade, x.desc_localidadeabrev, x.latitude, x.longitude
order by x.desc_localidade;
```
