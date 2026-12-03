# Globus — glossary

> Abbreviations in Globus table and column names, and the meaning of coded values. Add as they show up. `?` = inferred from names, not confirmed.

## Table prefixes

| Prefix | Module | Seen |
|---|---|---|
| `BGM_` | Base registers shared by modules (lines, states, clients) | 2026-12-03 |
| `CTR_` | Company structure: companies, branches, garages | 2026-12-03 |
| `T_TRF_` | Traffic (tráfego) | 2026-12-03 |
| `T_ESC_` | Crew scheduling (escala) | 2026-12-03 |
| `PLT_` | Plantão / traffic control `?` | 2026-12-03 |
| `FRE_`, `FREM_` | Charter (fretamento) `?` | 2026-12-03 |
| `T_ARR_` | Fare collection (arrecadação) `?` | 2026-12-03 |
| `TMP_` | Temporary / work tables | 2026-12-03 |

## Name parts

| Part | Meaning | Example | Seen |
|---|---|---|---|
| `CODINT` | Internal id (sequence) | `CODINTLINHA` | 2026-12-03 |
| `CAD` | Register (cadastro) | `BGM_CADLINHAS` | 2026-12-03 |
| `GA` | Garage | `CODIGOGA` | 2026-12-03 |
| `FL` | Branch (filial) | `CODIGOFL` | 2026-12-03 |
| `ORGCONC` | Granting authority (órgão concedente) | `CODIGOORGCONC` | 2026-12-03 |
| `FLG_`, `FLAG` | Yes/no flag, `S`/`N` | `FLG_CIRCULAR` | 2026-12-03 |

## Coded values

| Table.Column | Value | Meaning | Seen |
|---|---|---|---|
| `T_TRF_PARAMETROS_LINHA.FLG_LINHA_DISPONIVEL` | `S` / `N` | Line available (active) / not | 2026-12-03 |
| `BGM_CADLINHAS.CODIGOTPLINHA` | `1` | Categoria: Urbana | 2026-12-03 |
| `BGM_CADLINHAS.TIPODESERVICO` | `1` | Tipo de Serviço: Geral | 2026-12-03 |
| `BGM_CADLINHAS.FLG_MUNIC_INTEREST` | `M` | Classificação: Municipal | 2026-12-03 |
| `BGM_CADLINHAS.FLG_RESPGUIA` | `M` | Responsável pela guia: Motorista | 2026-12-03 |
| `T_ESC_LOCALIDADE.COD_LOCALIDADE` | `1` | NORMAL: placeholder, not a place | 2026-12-03 |
| `CTR_CADEMP.CODIGOEMPRESA` | `7` | Rápido Cuiabá Transporte Urbano | 2026-12-03 |
| `CTR_CADEMP.CODIGOEMPRESA` | `9` | VPAR Transportes e Serviços | 2026-12-03 |
| `CTR_CADEMP.CODIGOEMPRESA` | `5` | Pantanal (history) | 2026-12-03 |
| `CTR_CADEMP.CODIGOEMPRESA` | `1` | Expresso Nova Cuiabá (history) | 2026-12-03 |
