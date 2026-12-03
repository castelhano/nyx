# Globus — relationships

> Joins between Globus tables, as checked. "Catalog" means a foreign key declared in Oracle; "data" means found by matching values, with no constraint. Mirror each line in the table files involved. Schema `GLOBUS45` is implied.

| From (table.column) | To (table.column) | Cardinality | Source | Seen | Notes |
|---|---|---|---|---|---|
| `BGM_CADLINHAS.CODIGOEMPRESA` | `CTR_CADEMP.CODIGOEMPRESA` | N:1 | catalog | 2026-12-03 | |
| `BGM_CADLINHAS.CODIGOEMPRESA` + `CODIGOFL` | `CTR_FILIAL.CODIGOEMPRESA` + `CODIGOFL` | N:1 | catalog | 2026-12-03 | |
| `BGM_CADLINHAS.CODIGOGA` | `CTR_GARAGEM.CODIGOGA` | N:1 | catalog | 2026-12-03 | |
| `BGM_CADLINHAS.ORIGEMLINHA` | `T_ESC_LOCALIDADE.COD_LOCALIDADE` | N:1 | catalog | 2026-12-03 | Also `DESTINOLINHA`, `COD_LOCAL_TERMINAL_SEC` |
| `BGM_CADLINHAS.CODIGOGRUPOLINHA` | `T_TRF_GRUPO_LINHAS.COD_INTGRUPOLINHA` | N:1 | catalog | 2026-12-03 | |
| `BGM_CADLINHAS.COD_ESCALAGRUPOLINHA` | `T_ESC_GRUPOLINHA.COD_INTGRUPOLINHA` | N:1 | catalog | 2026-12-03 | |
| `BGM_CADLINHAS.CODIGOORGCONC` | `T_TRF_ORGAOCONCEDENTE.COD_ORGCONC` | N:1 | catalog | 2026-12-03 | |
| `T_TRF_PARAMETROS_LINHA.CODINTLINHA` | `BGM_CADLINHAS.CODINTLINHA` | 1:1 | data | 2026-12-03 | 442 of 443 lines have a row |
| `T_ESC_HORARIOPROGRAMACAO.COD_LOCALIDADE` | `T_ESC_LOCALIDADE.COD_LOCALIDADE` | N:1 | catalog | 2026-12-03 | Also `COD_LOC_REF` (no FK) |
| `T_ESC_SERVICOPROGRAMACAO.COD_LOCPEGMOTORISTA` | `T_ESC_LOCALIDADE.COD_LOCALIDADE` | N:1 | catalog | 2026-12-03 | Relief point; also `COD_LOCPEGCOBRADOR` |
| `CTR_CADEMP.CODINTEMPAUT` | `CTR_EMPAUTORIZADAS.CODINTEMPAUT` | N:1 | catalog | 2026-12-03 | Company names live here |
