# Plano — Atualização dos ciclos das linhas

**Status: ciclos gravados em produção em 2026-12-15.** Viagens da A06C movidas nos planos (útil, sábado, domingo e férias) no mesmo dia. OSOs revisadas e vinculadas.

## Objetivo

Atualizar os tempos de ciclo cadastrados (`TransitLine.metrics.windows`) para o que é praticado nos
planos ativos de útil, sábado e domingo. O cadastro está curto, principalmente na volta.

Ficam fora as linhas 031, 032, 033 e F01. Férias usa o mesmo ciclo do útil: copiado em 2026-12-15 nas 45 linhas ajustadas
que tinham cadastro próprio de Férias; as demais ajustadas já seguem o útil por não terem esse cadastro.

| Plano | ID |
|---|---|
| Útil | `faea2812-e4eb-4205-92e0-109a4c959f0f` |
| Sábado | `417f835e-b28e-4d63-80c7-68ec050d1069` |
| Domingo | `ca21fd69-1274-41a3-b1aa-6fc8c4dd41bc` |

## Como ler os planos

Os planos foram importados do ERP com intervalo fixo entre viagens: 5 min no útil e 3 min no sábado e
domingo. O intervalo real é de **1 min no centro** (depois da ida) e **10 min no bairro** (depois da
volta). A diferença ficou embutida nos tempos de viagem: a ida do plano está um pouco curta e a volta, longa.

## Regras

| Tema | Regra |
|---|---|
| Intervalo | 1 min depois da ida e 10 depois da volta. Na 308, 10 nas duas pontas |
| Tempo da ida | O do plano mais o que a importação tirou: soma 4 min no útil (5 − 1) e 2 no sábado e domingo (3 − 1) |
| Ida sem acréscimo | 034 e 308, que param 10 min no centro (a 308 tem o mesmo desconto da volta); 380 no útil, que já está com 1 min no plano |
| Tempo da volta | O do plano menos o que falta para 10 min de intervalo: desconta 5 no útil e 7 no sábado e domingo |
| Volta com 10 min ou mais de intervalo no plano | Sem desconto, porque a parada já está separada |
| Piso | O desconto não leva a volta abaixo do cadastro atual, exceto na A02 (sáb/dom) |
| Média | Média alta: viagens longas pesam mais. Viagens isoladas fora do padrão são desconsideradas |
| Janelas | Só há nova janela quando a diferença é de pelo menos 5 min ou 12%, o que for maior |
| Aumento da volta só no fim do dia, sem aumento no cadastro | Tratado como sobra: janela única (105 sáb/dom, 205 útil, A10 sáb/dom, C02 útil) |

## Ajustes por linha

| Linha | Decisão |
|---|---|
| 205 | Útil: ida de 40 e volta de 30 min, porque o plano está distorcido |
| 225 | Sábado igual ao útil: ida de 29 e volta de 25 min |
| 251 | Volta de 19 min no útil, que fecha o ciclo em 54 min como na tabela de horários, e de 22 no sábado e domingo |
| 310 | Cadastro mantido; a volta maior no plano é sobra |
| 311 | Útil: volta de 65 min e ida de 36 a partir das 19:00 |
| 323 | Volta de 48 min, e 40 a partir das 19:30 |
| 410 | Sábado e domingo: ida de 36 min, igual ao útil fora do pico já com o acréscimo |
| A02 | Sábado e domingo: volta de 28 min, abaixo do piso do cadastro |
| A06 e A06B | Calculadas sem as viagens que são da A06C |
| A06B | Voltas de 42 a 48 min do bloco 179 tratadas como sobra; volta de 28 min |
| A06C | Ganha cadastro próprio, inclusive no sábado e domingo |
| A15 | Intervalo depois da volta no útil passa de 6 para 10 min |
| C01 | Sábado e domingo: volta cai de 48 para 41 min |
| 206C | Uma viagem por dia, só ida |
| R01 | Média do plano, sem as voltas de 83 a 107 min, que são de prolongamentos extintos |
| R03 | Segue o plano: a linha foi prolongada e o cadastro está desatualizado |

Linhas sem operação em um tipo de dia ficam como estão nesse dia. Exemplos: 323 só opera no útil, e 107
não opera no domingo.

## Correção no plano e na OSO: viagens da A06C

As viagens que atendem o Monte Sinai são da A06C, mas estavam nos planos como A06B (útil) e A06 (sábado e
domingo). Foram movidas em 2026-12-15, no mesmo carro e com os mesmos horários.

| Plano | Linha antes | Ida | Volta seguinte |
|---|---|---|---|
| Útil e férias | A06B | 05:25 – 06:10 | 06:15 – 07:05 |
| Útil e férias | A06B | 11:50 – 12:35 | 12:40 – 13:30 |
| Útil e férias | A06B | 18:15 – 19:00 | 19:05 – 19:55 |
| Sábado e domingo | A06 | 11:15 – 12:14 | 12:17 – 13:17 (domingo, até 13:20) |
| Sábado e domingo | A06 | 17:30 – 18:29 | 18:32 – 19:32 |
| Sábado e domingo | A06 | 22:45 – 23:47 | Não há |

- [x] Mover as viagens para a A06C nos quatro planos (com férias), ida e volta
- [x] Revisar a OSO da A06, A06B e A06C e vincular nos quatro planos
- [ ] Conferir a recolhida depois da ida das 22:45 (sábado e domingo): está com 24 min (23:48 – 00:12) e a matriz
      pede 31 min a partir do Monte Sinai

## Efeito esperado

Ciclo completo médio (ida + volta + intervalos), nas linhas com os dois sentidos e cadastro atual, sem a 310:

| Dia | Cadastro | Plano | Proposta |
|---|---|---|---|
| Útil | 90 min | 99 min | 101 min |
| Sábado | 88 min | 96 min | 98 min |
| Domingo | 87 min | 96 min | 98 min |

A proposta fica um pouco acima do plano porque a média alta dá mais peso às viagens longas.

## Aplicação

- [x] Guardar uma cópia do `metrics.windows` atual de todas as linhas
- [x] Gravar por tipo de dia em `POST /transit/transit-line/windows/apply`. O endpoint substitui o tipo de
      dia inteiro, então ida e volta vão juntas, inclusive o sentido que não muda (A22C útil, ida)
- [x] Reler todas as linhas pela API e comparar com a proposta
- [ ] Conferir algumas linhas na tela

## Proposta por linha

Minutos de viagem, sem o intervalo. "Atual" é a média do cadastro nos horários das viagens do plano. Com
dois valores, o primeiro é de sábado e o segundo de domingo.

| Linha | Dia | Ida atual | Ida proposta | Volta atual | Volta proposta |
|---|---|---|---|---|---|
| 034 | Útil | 110 | 110 | 120 | 120 |
| 034 | Sáb/Dom | 110 | 110 | 120 | 120 |
| 105 | Útil | 49 | 50 | 36 | 46 |
| 105 | Sáb/Dom | 38/36 | 39 | 30 | 40 |
| 107 | Útil | 56 | 64 | 61 | 72 |
| 107 | Sábado | 45 | 55 | 49 | até 19:59: 63 · 20:00+: 50 |
| 203 | Útil | 46 | até 18:59: 55 · 19:00+: 44 | 39 | 46 |
| 203 | Sábado | 48 | 47 | 43 | 46 |
| 203 | Domingo | 46 | 47 | 47 | 47 |
| 204 | Útil | 34 | 39 | 27 | 33 |
| 204 | Sáb/Dom | 37/36 | 39 | 25/27 | 34 |
| 205 | Útil | 41 | 40 | 24 | 30 |
| 205 | Sáb/Dom | 41/38 | 44 | 25 | 35 |
| 206 | Útil | 55 | até 20:29: 65 · 20:30+: 53 | 49 | até 8:59: 55 · 9:00+: 48 · 15:00+: 59 · 17:30+: 49 |
| 206 | Sábado | 54 | até 17:59: 59 · 18:00+: 51 | 49 | 52 |
| 206 | Domingo | 51 | 54 | 46 | até 20:59: 57 · 21:00+: 44 |
| 206B | Útil | 30 | 33 | — | — |
| 206C | Útil | — | 49 | — | — |
| 213 | Útil | 46 | até 18:29: 54 · 18:30+: 46 | 44 | até 9:59: 42 · 10:00+: 50 · 17:30+: 42 |
| 213 | Sáb/Dom | 36/42 | 54 | 40/39 | 40 |
| 225 | Útil | 26 | 29 | 22 | 25 |
| 225 | Sábado | 28 | 29 | 24 | 25 |
| 250 | Útil | 38 | 43 | 31 | até 12:29: 32 · 12:30+: 38 · 19:00+: 28 |
| 250 | Sáb/Dom | 36/33 | 39 | 29 | 31 |
| 251 | Útil | 23 | até 14:59: 24 · 15:00+: 29 · 19:00+: 23 | 15 | 19 |
| 251 | Sáb/Dom | 21/20 | 23 | 15/14 | 22 |
| 301 | Útil | 36 | até 16:29: 38 · 16:30+: 33 | 44 | até 14:29: 47 · 14:30+: 54 · 16:00+: 71 · 17:30+: 60 · 21:30+: 31 |
| 301 | Sábado | 31 | até 6:29: 29 · 6:30+: 34 | 37 | 41 |
| 301 | Domingo | 29 | 34 | 34 | 41 |
| 302 | Útil | 53 | até 18:29: 60 · 18:30+: 52 | 52 | 56 |
| 302 | Sábado | 53 | 54 | 49 | 55 |
| 302 | Domingo | 50 | 49 | 48 | 48 |
| 306 | Útil | 30 | até 7:29: 45 · 7:30+: 39 · 19:00+: 33 | 42 | até 16:29: 48 · 16:30+: 57 · 18:30+: 43 |
| 306 | Sábado | 28 | até 17:59: 39 · 18:00+: 31 | 39 | 48 |
| 306 | Domingo | 28 | 30 | 35 | 40 |
| 308 | Útil | 68 | até 19:29: 75 · 19:30+: 64 | 69 | 75 |
| 308 | Sábado | 64 | 65 | 65 | 68 |
| 308 | Domingo | 59 | 65 | 58 | até 20:59: 67 · 21:00+: 48 |
| 308B | Útil | 40 | 44 | 36 | 37 |
| 308B | Sábado | 35 | 41 | 33 | 39 |
| 309 | Útil | 69 | até 18:59: 68 · 19:00+: 51 | 65 | até 14:29: 67 · 14:30+: 87 · 17:30+: 73 |
| 309 | Sábado | 65 | até 6:59: 49 · 7:00+: 59 | 61 | 74 |
| 309 | Domingo | 63 | até 6:59: 47 · 7:00+: 59 | 62 | 74 |
| 310 | Todos | manter | manter | manter | manter |
| 311 | Útil | 46 | até 18:59: 50 · 19:00+: 36 | 49 | 65 |
| 311 | Sáb/Dom | 40/39 | até 18:59: 46 · 19:00+: 37 | 44/42 | 52 |
| 311B | Sáb/Dom | 39 | até 17:59: 42 · 18:00+: 36 | 40 | 40 |
| 313 | Útil | 52 | até 7:59: 58 · 8:00+: 51 · 12:00+: 59 · 19:00+: 50 | 55 | até 14:59: 61 · 15:00+: 70 · 18:00+: 58 · 20:00+: 50 |
| 313 | Sábado | 48 | até 18:59: 49 · 19:00+: 41 | 52 | 63 |
| 313 | Domingo | 45 | até 19:59: 49 · 20:00+: 39 | 52 | até 20:59: 63 · 21:00+: 48 |
| 319 | Útil | 67 | até 18:29: 76 · 18:30+: 66 | 60 | até 15:29: 76 · 15:30+: 101 · 17:00+: 89 · 19:00+: 59 |
| 319 | Sábado | 62 | 59 | 56 | até 18:59: 68 · 19:00+: 57 |
| 319 | Domingo | 59 | 59 | 54 | até 9:59: 54 · 10:00+: 62 |
| 323 | Útil | 44 | 43 | 46 | até 19:29: 48 · 19:30+: 40 |
| 330 | Útil | 37 | até 15:59: 43 · 16:00+: 50 · 19:00+: 33 | 37 | até 15:29: 46 · 15:30+: 61 · 18:30+: 46 |
| 330 | Sábado | 35 | 33 | 34 | 47 |
| 330 | Domingo | 35 | 33 | 34 | 46 |
| 340 | Útil | 51 | 57 | 59 | até 14:29: 65 · 14:30+: 78 · 17:30+: 63 |
| 340 | Sábado | 46 | 54 | 55 | 56 |
| 340 | Domingo | 44 | 53 | 53 | 55 |
| 380 | Útil | 38 | até 6:59: 46 · 7:00+: 36 | 42 | até 14:59: 41 · 15:00+: 46 · 18:00+: 38 |
| 380 | Sáb/Dom | 34/32 | 34 | 37 | 44 |
| 390 | Útil | 53 | até 6:59: 63 · 7:00+: 53 | 53 | até 19:59: 65 · 20:00+: 50 |
| 390 | Sáb/Dom | 49/46 | 50 | 50/48 | 53 |
| 409 | Útil | 24 | 25 | 23 | 32 |
| 409 | Sábado | 23 | 27 | 22 | 31 |
| 409 | Domingo | 22 | 24 | 21 | 25 |
| 410 | Útil | 34 | até 15:29: 35 · 15:30+: 47 · 17:30+: 36 | 42 | até 14:29: 48 · 14:30+: 65 · 16:30+: 53 · 18:00+: 41 · 20:30+: 34 |
| 410 | Sábado | 31 | 36 | 39 | 40 |
| 410 | Domingo | 29 | 36 | 37 | até 20:59: 37 · 21:00+: 33 |
| 721 | Útil | 64 | até 17:59: 72 · 18:00+: 60 | 66 | 73 |
| 721 | Sábado | 60 | 64 | 63 | 65 |
| 721 | Domingo | 57 | 59 | 60 | 60 |
| 800 | Útil | 68 | até 18:59: 74 · 19:00+: 63 | 59 | 67 |
| 800 | Sábado | 68 | 69 | 57 | 60 |
| 800 | Domingo | 65 | 69 | 55 | 67 |
| A02 | Útil | 19 | 22 | 31 | 31 |
| A02 | Sábado | 20 | 22 | 35 | 28 |
| A02 | Domingo | 20 | 23 | 36 | 28 |
| A06 | Útil | 32 | 39 | 35 | 47 |
| A06 | Sáb/Dom | 38 | até 12:59: 39 · 13:00+: 46 | 43/41 | 46 |
| A06B | Útil | 33 | 38 | 28 | 28 |
| A06C | Útil | — | 49 | — | 45 |
| A06C | Sábado | — | 63 | — | 53 |
| A06C | Domingo | — | 63 | — | 55 |
| A07 | Útil | 11 | 14 | 15 | 20 |
| A07 | Sáb/Dom | 14 | 14 | 10 | 20 |
| A08 | Útil | 17 | 25 | 26 | 26 |
| A08 | Sábado | 16 | 24 | 26 | 28 |
| A08 | Domingo | 17 | 24 | 26 | 27 |
| A10 | Útil | 32 | 31 | 29 | 31 |
| A10 | Sábado | 30 | 34 | 26 | 26 |
| A10 | Domingo | 28 | 34 | 26 | 27 |
| A14 | Útil | 15 | 24 | 21 | 25 |
| A14 | Sáb/Dom | 13/14 | 24 | 19/18 | 21 |
| A15 | Útil | 13 | 19 | 9 | 16 |
| A15 | Sáb/Dom | 16/15 | 19 | 10/9 | 17 |
| A16 | Útil | 18 | 29 | 28 | até 18:29: 29 · 18:30+: 17 |
| A16 | Sáb/Dom | 18/17 | 29 | 29/28 | até 17:59: 29 · 18:00+: 19 |
| A17 | Útil | 6 | 17 | 13 | 13 |
| A17 | Sáb/Dom | 6 | 17 | 12 | 12 |
| A20 | Útil | 16 | 19 | 18 | 20 |
| A22 | Útil | 21 | 30 | 28 | 27 |
| A22B | Útil | 18 | 19 | 23 | 22 |
| A22C | Útil | 12 | 12 | 12 | 12 |
| A22C | Sáb/Dom | 10 | 26 | 12 | 17 |
| C01 | Útil | 35 | até 18:59: 49 · 19:00+: 36 | 32 | até 16:59: 39 · 17:00+: 48 · 19:00+: 37 |
| C01 | Sáb/Dom | 30/24 | 29 | 31/26 | 41 |
| C02 | Útil | 14 | 21 | 20 | 22 |
| C02 | Sábado | 16 | 21 | 25 | 25 |
| R01 | Útil | 37 | 51 | 48 | 57 |
| R01 | Sáb/Dom | 42/45 | 49 | 41 | 55 |
| R03 | Útil | 53 | 84 | 52 | 84 |
| R03 | Sáb/Dom | 50/66 | 84 | 57 | 85 |
