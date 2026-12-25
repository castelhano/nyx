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


## Alto
[ ] Planejamento por meta combinado? Ajustar a oferta a demanda
[ ] BUG no completar meta: cenario, mandei sugerir redução de 4 carros > desmarquei uma linha e mandei Completar Meta, adicionou 3 novas linhas com redução em todas elas chegando a 6 carros de redução (dois acima do devido..)
[ ] Ao editar feriado, alt+g parece nao estar ativo para gravar (confirmar)
[ ] Relatorio linha (horarios corridos)
[ ] Edição da escala diária
[ ] Na tela de planejamento por meta, alt+l deve limpar filtros da url

## Medio
[ ] Na importação do funcionario inserir campo foto (ideia nao eh carregar a imagem em si, mais o nome do arquivo que seria salvo direto na pasta de destino)
[ ] Implementar o modal de operador e de linha (F2 / F4)
[ ] Planos gerados guardar parametros de geração? ou logica conseguir inferir para carregar dados do plano
[ ] Demanda linha, registrar data de atualização e algum eventual metadado relevante. Ferramenta adherence deve ler essa data para confirmar confiança na sugestão

## Baixo
[ ] Tipar parâmetro db/tx (PrismaService | Prisma.TransactionClient) nos services/utils que hoje usam `any` pra aceitar os dois — eslint tem no-unsafe-* desligado em apps/api por causa disso (eslint.config.mjs)


## Pendencias
- VehiclePlan, menu Gerar > item Ajustar Ciclo : no caso de ciclo maior (que não cabe nas viagens) sistema esta tratando correto? avisando corretamente os casos?
- VehiclePlan, menu Gerar > item Redistribuir  : avaliar se recurso eh valido (talvez valha remover), ideia era redistribuir viagens de uma linha ao carregar uma oso adicionando margem de manobra, mais fica confuso e hoje quase nunca mostra enable (se tiver bloco com outras linhas ja nao ativa)
