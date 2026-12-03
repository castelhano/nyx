# TRF - Cadastro de Linhas

> Globus screen → table and column. Checked on line 301 of VPAR (company 9, `CODINTLINHA` 733), 2026-12-03.

![Identificação](trf-cadastro-linhas-identificacao.png)
![Inf. Adicionais](trf-cadastro-linhas-inf-adicionais.png)

Table `BGM_CADLINHAS` unless noted.

| Tab › Field | Column | Line 301 |
|---|---|---|
| Empresa | `CODIGOEMPRESA` | `9` |
| Filial | `CODIGOFL` | `1` |
| Linha | `CODIGOLINHA` | `301` |
| Descrição | `NOMELINHA` | `JD VITORIA X CENTRO` |
| Código abreviado | `CODIGOLINHAMIN` | `301` |
| Importação filipeta | `CODIMPFILIPETA` | `27` |
| Identificação › Categoria | `CODIGOTPLINHA` | `1` (Urbana) |
| Identificação › Tipo de Serviço | `TIPODESERVICO` | `1` (GERAL) |
| Identificação › Nome Abreviado | `NOMEABREVLINHA` | `JD VITORIA` |
| Identificação › Data de Início | `DATAINICOPERACAOLINHA` | `2021-07-15` |
| Identificação › Nº Oficial | `NROFICIALLINHA` | `301` |
| Identificação › Lote | `LOTELINHA` | |
| Identificação › Classificação | `FLG_MUNIC_INTEREST` | `M` (Municipal) |
| Identificação › Circular | `FLG_CIRCULAR` | `N` |
| Identificação › PAESE | `FLG_PAESE` | `N` |
| Identificação › Local › Origem | `ORIGEMLINHA` → `T_ESC_LOCALIDADE` | `27` JD. VITORIA |
| Identificação › Local › Destino | `DESTINOLINHA` → `T_ESC_LOCALIDADE` | `483` ESTACAO IPIRANGA |
| Identificação › Local › Terminal Secundário | `COD_LOCAL_TERMINAL_SEC` → `T_ESC_LOCALIDADE` | `1` NORMAL |
| Identificação › Garagem | `CODIGOGA` → `CTR_GARAGEM` | `7` GARAGEM RAPIDO CUIABÁ |
| Identificação › Grupo de Linha | `?` (`CODIGOGRUPOLINHA` is empty; `COD_ESCALAGRUPOLINHA` = 52) | `1` GAR RAPIDO |
| Identificação › Log de Alteração | `LOG_ALTER` | `14/07/2026 09:28:12 - DISNEI` |
| Inf. Adicionais › Linha Disponível | `T_TRF_PARAMETROS_LINHA.FLG_LINHA_DISPONIVEL` | `S` |
| Inf. Adicionais › Tempo mínimo de viagem | `TEMPOMINVIAGEM` | `0` |
| Inf. Adicionais › Responsável pela Guia | `FLG_RESPGUIA` | `M` (Motorista) |
| Inf. Adicionais › Importação › Código | `CODIGOIMPORTACAO` | `00301` |
