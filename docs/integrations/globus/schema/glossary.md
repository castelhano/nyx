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
| `FRQ_` | Attendance (frequência) | 2026-12-28 |
| `FRE_`, `FREM_` | Charter (fretamento) `?` | 2026-12-03 |
| `T_ARR_` | Fare collection (arrecadação) `?` | 2026-12-03 |
| `TMP_` | Temporary / work tables | 2026-12-03 |
| `FLP_` | Payroll and staff (folha de pagamento) | 2026-12-03 |
| `SRH_` | Recruiting / HR (seleção, recursos humanos) `?` | 2026-12-03 |

## Name parts

| Part | Meaning | Example | Seen |
|---|---|---|---|
| `CODINT` | Internal id (sequence) | `CODINTLINHA` | 2026-12-03 |
| `CAD` | Register (cadastro) | `BGM_CADLINHAS` | 2026-12-03 |
| `GA` | Garage | `CODIGOGA` | 2026-12-03 |
| `FL` | Branch (filial) | `CODIGOFL` | 2026-12-03 |
| `ORGCONC` | Granting authority (órgão concedente) | `CODIGOORGCONC` | 2026-12-03 |
| `FLG_`, `FLAG` | Yes/no flag, `S`/`N` | `FLG_CIRCULAR` | 2026-12-03 |
| `FUNC` (suffix or `CODINTFUNC`) | Employee (funcionário) | `NOMEFUNC` | 2026-12-03 |
| `FUNCAO` | Function / position (cargo) | `CODFUNCAO` | 2026-12-03 |
| `CHAPA` | Matrícula | `CHAPAFUNC` | 2026-12-03 |
| `AFAST` | Leave (afastamento) | `DTAFAST` | 2026-12-03 |
| `QUITA` | Termination settlement (quitação / rescisão) | `DTDESLIGQUITA` | 2026-12-03 |
| `DESLIG` | Termination (desligamento) | `CODMTDESLIG` | 2026-12-03 |
| `CONDI` | Leave reason (condição) | `CODCONDI` | 2026-12-03 |
| `ADM` | Hire (admissão) | `DTADMFUNC` | 2026-12-03 |
| `FOLGA`, `FLG` in `DTSEQFLGFUNC` | Day off | `DATA_FOLGA` | 2026-12-28 |
| `GOZO` | Vacation days taken | `GOZOINIFER` | 2026-12-28 |
| `ABPEC` | Vacation days sold (abono pecuniário) | `DIASABPECFER` | 2026-12-28 |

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
| `FLP_FUNCIONARIOS.SITUACAOFUNC` | `A` / `F` / `D` | Active / on leave (afastado) / terminated (demitido) | 2026-12-03 |
| `STATUSHISTSAL`, `STATUSQUITA`, `STATUSFERIAS` | `N` | Valid row (`S` = deleted or cancelled) | 2026-12-03 |
| `FLP_FUNCAO.CODFUNCAO` | `240` | MOTORISTA | 2026-12-03 |
| `T_ESC_PARAMFUNC.FLG_TURNO1..3` | `S` | Shift 1P manhã / 2P tarde / 3P dupla pegada | 2026-12-03 |
| `FRQ_DIGITACAOMOVIMENTO.TIPODIGIT` | `P` / `F` | Planned / attendance | 2026-12-28 |
| `FRQ_DIGITACAOMOVIMENTO.STATUSDIGIT` | `N` / `S` | Valid / cancelled | 2026-12-28 |
| `FLP_QUITACAO.CODMTDESLIG` | `30` | Transfer to another company | 2026-12-03 |
