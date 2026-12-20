### TODO

---
# Outros
> Aumentar horario de inicio ideal turnos (2P em especial) para evitar mostrar alertas de fora do ideal
> 203 Ajustar viagem de 06h50 B Futuro da linha 301
> Adiciona viagens da 409 integração, tratar exportação (gtfs em especial) para ignorar partidas de empresas nao selecionadas (acredito que já está correto, apenas validar)
> Revisar cadastro de pontos de parada (prod) — "Permite parada (carro)" na origem da ida e no destino da volta (mesmo terminal); no banco de testes faltava em 23 linhas (ajustado lá em 2026-12-13): 032 033 034 203 204 205 206B 213 225 251 301 302 309 319 340 390 409 721 800 C01 C02 F01 R03
  - F01: marcados os pontos de origem/destino de todas as variantes (17 de ida, 7 de volta) — conferir se faz sentido
  - A22B: permite parada só na outra ponta (B0512-001) — cadastro invertido ou para mesmo lá? Não ajustado
  - Importa para a regra "Espera Máxima fora de Ponto de Parada" (10 min): ponto sem a marcação obriga o carro a recolher

> Conferir possivel divergência em frota resumo plano x dop


## Prod — 409 compartilhada com a Integração
[ ] Publicar a versão e rodar a migração (`prisma migrate deploy`)
[ ] Criar empresa e filial da Integração
[ ] Escopo: adicionar como operador, sigla IT, "Controlada" desligada, sem participação
[ ] Linha 409: incluir nas empresas operadoras (junto com a VPAR)
[ ] Garagem da Integração: operadora só ela, com os tempos até Praeiro e Correios 13
[ ] OSO da 409: incluir as partidas dela (útil 31; sábado e domingo conferir)
[ ] Planos (útil, férias, sábado, domingo): criar o carro dela com essas viagens, empresa e garagem da Integração — não precisa travar
[ ] Operação diária: refazer os dias planejados já criados
[ ] Revisar Demanda: conciliar e confirmar a Integração nos mesmos dias da VPAR e aplicar ao tipo de dia
[ ] Planejar por meta: filtrar por VPAR e Rápido (sem filtro conta o carro dela) e, se gerar a 409, conferir a distribuição no Gantt; não usar o gerador de tabelas na 409

## Alto
[ ] Relatorio linha (horarios corridos)
[ ] Edição da escala diária

## Medio
[ ] Na importação do funcionario inserir campo foto (ideia nao eh carregar a imagem em si, mais o nome do arquivo que seria salvo direto na pasta de destino)
[ ] Implementar o modal de operador e de linha (F2 / F4)
[ ] Planos gerados guardar parametros de geração? ou logica conseguir inferir para carregar dados do plano
[ ] Demanda linha, registrar data de atualização e algum eventual metadado relevante

## Baixo
[ ] Tipar parâmetro db/tx (PrismaService | Prisma.TransactionClient) nos services/utils que hoje usam `any` pra aceitar os dois — eslint tem no-unsafe-* desligado em apps/api por causa disso (eslint.config.mjs)


## Pendencias
- VehiclePlan, menu Gerar > item Ajustar Ciclo : no caso de ciclo maior (que não cabe nas viagens) sistema esta tratando correto? avisando corretamente os casos?
- VehiclePlan, menu Gerar > item Redistribuir  : avaliar se recurso eh valido (talvez valha remover), ideia era redistribuir viagens de uma linha ao carregar uma oso adicionando margem de manobra, mais fica confuso e hoje quase nunca mostra enable (se tiver bloco com outras linhas ja nao ativa)
