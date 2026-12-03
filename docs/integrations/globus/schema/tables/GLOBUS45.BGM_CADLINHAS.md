# GLOBUS45.BGM_CADLINHAS

> The line register (cadastro de linhas): one row per line **per company**. The same commercial number (e.g. 308) has one row in each company that ever ran it.

| | |
|---|---|
| Area | Lines |
| Status | `partial` |
| Rows | 443 (2026-12-03) |
| Primary key | `CODINTLINHA` (internal sequence) |
| Unique | `CODIGOLINHAMIN` |
| Referenced by | 197 foreign keys: the line is the hub of traffic, schedule and fare tables |
| nyx counterpart | `TransitLine` (`externalCodes.GLOBUS`): which column it holds is [open](../../questions.md) |

---

## Columns used

Only the columns that identify a line or place it. The table has 62 columns; the rest (commission, invoicing, taxes, integration) are not mapped. No column has a comment in the catalog.

| Column | Type | Meaning | Sample values | Seen |
|---|---|---|---|---|
| `CODINTLINHA` | `NUMBER(5)` | Internal id. What every other table points to | `735`, `826` | 2026-12-03 |
| `CODIGOEMPRESA` | `NUMBER(3)` | Company → `CTR_CADEMP` | `7`, `9` | 2026-12-03 |
| `CODIGOFL` | `NUMBER(3)` | Branch (filial) of the company → `CTR_FILIAL` | always `1` | 2026-12-03 |
| `CODIGOGA` | `NUMBER(3)` | Garage → `CTR_GARAGEM`. Can differ from the company (VPAR lines in garage 7) | `5`, `7` | 2026-12-03 |
| `CODIGOLINHA` | `VARCHAR2(10)` | Line code as shown to users: 3 characters, 4 with a variant letter | `031`, `308`, `R01`, `A22C`, `206B` | 2026-12-03 |
| `NROFICIALLINHA` | `VARCHAR2(20)` | Official number (granting authority). Same as `CODIGOLINHA` in the rows seen | `308` | 2026-12-03 |
| `NOMELINHA` | `VARCHAR2(40)` | Name | `TERM CPA 3 X RIB DO LIPA` | 2026-12-03 |
| `NOMEABREVLINHA` | `VARCHAR2(15)` | Short name | `RIB DO LIPA` | 2026-12-03 |
| `CODIGOLINHAMIN` | `VARCHAR2(10)` | "Código abreviado" on the screen. Unique; often empty | `308`, `310310` | 2026-12-03 |
| `CODIGOIMPORTACAO` | `VARCHAR2(10)` | "Importação › Código" (Inf. Adicionais). Code for imports, zero-padded in the newer companies | `00308`, `35` | 2026-12-03 |
| `CODIMPFILIPETA` | `NUMBER` | "Importação filipeta" | `27` | 2026-12-03 |
| `ORIGEMLINHA` | `NUMBER` | Origin locality → `T_ESC_LOCALIDADE` | `15` (TER. CPA3) | 2026-12-03 |
| `DESTINOLINHA` | `NUMBER` | Destination locality → `T_ESC_LOCALIDADE` | `20` (TERM. ANTARTICA), `112` | 2026-12-03 |
| `COD_LOCAL_TERMINAL_SEC` | `NUMBER` | "Terminal Secundário" → `T_ESC_LOCALIDADE`. Usually `1` NORMAL, a placeholder | `1` | 2026-12-03 |
| `CODIGOTPLINHA` | `NUMBER(3)` | "Categoria": `1` Urbana. No lookup table found | `1` (361 rows), `0` (82) | 2026-12-03 |
| `TIPODESERVICO` | `VARCHAR2(2)` | "Tipo de Serviço": `1` GERAL | `1`, empty | 2026-12-03 |
| `FLG_CIRCULAR` | `VARCHAR2(1)` | "Circular" | `N` | 2026-12-03 |
| `FLG_PAESE` | `VARCHAR2(1)` | "PAESE" | `N` | 2026-12-03 |
| `FLG_MUNIC_INTEREST` | `VARCHAR2(1)` | "Classificação": `M` Municipal | `M` | 2026-12-03 |
| `FLG_RESPGUIA` | `VARCHAR2(1)` | "Responsável pela Guia" (Inf. Adicionais): `M` Motorista | `M` | 2026-12-03 |
| `TEMPOMINVIAGEM` | `NUMBER(3)` | "Tempo mínimo de viagem" (Inf. Adicionais) | `0` | 2026-12-03 |
| `LOG_ALTER` | `VARCHAR2(35)` | "Log de Alteração": last change, `dd/mm/yyyy hh:mm:ss - USER` | `14/07/2026 09:28:12 - DISNEI` | 2026-12-03 |
| `DATAINICOPERACAOLINHA` | `DATE` | Start of operation | `2021-07-15` | 2026-12-03 |
| `FLAGLINHADERESERVA` | `VARCHAR2(1)` | Reserve line `?` | empty in all rows | 2026-12-03 |
| `FLAGLINHASEMMOVTO` | `VARCHAR2(1)` | Line without movement `?` | `N` in all rows | 2026-12-03 |
| `CODIGOGRUPOLINHA` | `NUMBER(3)` | Line group → `T_TRF_GRUPO_LINHAS` | | 2026-12-03 |
| `COD_ESCALAGRUPOLINHA` | `NUMBER(3)` | Schedule line group → `T_ESC_GRUPOLINHA`. Not the screen's "Grupo de Linha" (line 301: `52` here, `1 GAR RAPIDO` on screen) | `52` | 2026-12-03 |
| `CODIGOORGCONC` | `VARCHAR2(7)` | Granting authority → `T_TRF_ORGAOCONCEDENTE` | | 2026-12-03 |

---

## Relationships

Foreign keys declared in the catalog (2026-12-03). Also in [relationships.md](../relationships.md).

| Column | → Table.Column |
|---|---|
| `CODIGOEMPRESA` | `CTR_CADEMP.CODIGOEMPRESA` |
| `CODIGOEMPRESA` + `CODIGOFL` | `CTR_FILIAL.CODIGOEMPRESA` + `CODIGOFL` |
| `CODIGOGA` | `CTR_GARAGEM.CODIGOGA` |
| `ORIGEMLINHA`, `DESTINOLINHA`, `COD_LOCAL_TERMINAL_SEC` | `T_ESC_LOCALIDADE.COD_LOCALIDADE` |
| `CODIGOGRUPOLINHA` | `T_TRF_GRUPO_LINHAS.COD_INTGRUPOLINHA` |
| `COD_ESCALAGRUPOLINHA` | `T_ESC_GRUPOLINHA.COD_INTGRUPOLINHA` |
| `CODIGOORGCONC` | `T_TRF_ORGAOCONCEDENTE.COD_ORGCONC` |
| `COD_AGENCIA_IDA`, `COD_AGENCIA_VOLTA` | `T_TRF_AGENCIA.COD_SEQ_AGENCIA` |
| `CODCLIINTEGRACAO` | `BGM_CLIENTE.CODCLI` |
| `CODIGOEMPRESA` + `CODIGOFL` + `CODTPDOCINTEGRACAO` | `CPRTPDOC` |
| `CODTPRECEITA` | `CRCTPREC.CODTPRECEITA` |
| `CODCUSTOFIN` | `CPGCUSTOS.CODIGO` |
| `CODIGOMATAVULSO` | `EST_CADMATERIALAVULSO.CODIGOMATAVULSO` |

---

## Notes

- **Filter by company.** Lines by company (2026-12-03): 1 Expresso Nova Cuiabá 66, 3 União 4, 5 Pantanal 258, **7 Rápido Cuiabá 55**, **9 VPAR 43**, 14 Logtrans 17. Companies 7 and 9 are the ones running now (the `MTU_RAPIDO` and `MTU_VPAR` scenarios in Goal); the others hold history.
- **Active lines:** the flag is in [T_TRF_PARAMETROS_LINHA](GLOBUS45.T_TRF_PARAMETROS_LINHA.md) (`FLG_LINHA_DISPONIVEL = 'S'`, "Linha Disponível" on the screen). Companies 7 and 9 have 33 + 43 available lines.
- Screen field → column: [TRF - Cadastro de Linhas](../../screens/trf-cadastro-linhas.md).
- Line 308 exists in companies 5, 7 and 9 with different `CODINTLINHA`s (336, 677, 735). Never join to nyx by `CODIGOLINHA` alone.
- `CODIGOLINHA` in companies 7 and 9 is 3 characters (`031`, `308`, `R01`) or 4 for variants (`A22C`, `206B`). `CODIGOIMPORTACAO` is the same code zero-padded to 5 (`00308`, `0A22C`), but not filled in every row.

---

## Queries

```sql
-- Available lines of the companies now running, with origin and destination. Checked 2026-12-03
select l.codintlinha, l.codigoempresa, l.codigoga, l.codigolinha, l.nomelinha, l.nomeabrevlinha,
       o.desc_localidade origem, d.desc_localidade destino, l.datainicoperacaolinha
from globus45.bgm_cadlinhas l
left join globus45.t_esc_localidade o on o.cod_localidade = l.origemlinha
left join globus45.t_esc_localidade d on d.cod_localidade = l.destinolinha
join globus45.t_trf_parametros_linha p on p.codintlinha = l.codintlinha
where l.codigoempresa in (7, 9) and p.flg_linha_disponivel = 'S'
order by l.codigoempresa, l.codigolinha;
```
