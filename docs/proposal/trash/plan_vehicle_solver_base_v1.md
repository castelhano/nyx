# Plano — Corte inicial por linha e ajuste de pesos do solver de veículos

**Status: rascunho, em calibração.** Nada foi implementado. A seção 7 (pesos) é um documento vivo: vai
sendo preenchida rodada a rodada no dev até fecharmos os valores, que só então vão para produção.

Convenções: comentários em snippets TS em inglês; texto em pt-BR; minutos do dia operacional.
Referência do solver atual: `docs/architecture/transit/solver.md`.

**Este plano é apagado ao concluir.** Nenhum comentário de código cita este arquivo. Antes de apagar,
revisar o `solver.md` (etapa 5 da seção 9).

---

## Objetivo

O solver de veículos demora a achar bons cenários e entrega carros com uma mistura grande de linhas,
sem ganho aparente. O plano tem duas frentes:

1. **Score:** trocar de linha só compensa com ganho real (carro a menos). Hoje o score não cobra a troca
   o suficiente e ainda recompensa a mistura.
2. **Corte inicial:** uma base organizada por linha, construída em etapas, com opção de parar após cada
   etapa para conferir.

## Premissas

1. Trocar de linha tem custo operacional, mesmo sem deslocamento ocioso: desgaste do condutor e
   controle operacional mais difícil. **Uma troca de linha só entra no plano se reduzir carro.**
2. **A frota só aumenta para resolver uma pendência impeditiva** (regra rígida), nunca para reduzir
   trocas ou melhorar outro critério. Só acontece com partida do plano atual: do zero, o solver nunca
   monta um encadeamento que quebre regra rígida.
3. A ordem de prioridade é **frota, depois km**. O solver de veículos não olha carro real: distribuir
   horas e km entre carros físicos é assunto do rodízio na escala diária (outro plano).

### Pendências: impeditivas ou não

| Pendência | Impeditiva | Com partida do plano atual |
|---|---|---|
| `STAND_NOT_ALLOWED` (parada onde o carro não pode ficar, sem tempo de ir à garagem) | Sim | Divide o carro (`brokenLinks`), pode custar um carro |
| Troca de linha onde a rota não permite, sem passar pela garagem | Sim | Idem |
| Par sem matriz, sem tipo de veículo comum | Sim | Idem |
| `DEADRUN_TOO_SHORT` (ocioso mais rápido que a matriz) | Não | Mantido como está (`seedLinks`) |

Referência no dev: plano `faea2812-e4eb-4205-92e0-109a4c959f0f`, 13 carros com pendência: 14
`STAND_NOT_ALLOWED` e 1 `DEADRUN_TOO_SHORT` (posição de 2026-12-05).

## Decisões

| Tema | Decisão |
|---|---|
| Ordem | Score primeiro, porque sem ele a otimização desfaz qualquer base limpa |
| Duração dos carros | `distributionVariance` e `minBlockDuration` saem do score do veículo; a duração máxima vira configuração própria |
| Algoritmo do corte | Emparelhamento de custo mínimo (fluxo) em todas as etapas; só muda o conjunto de encadeamentos permitidos |
| Corte completo | Quarta etapa (`complete`), não prevista no rascunho: remonta todas as viagens de uma vez. É a partida da otimização (rodadas 7 e 8) |
| Linhas de sentido único | Sem caso especial: "volta vazio e pega a próxima" é um encadeamento com custo de deslocamento |
| Família | Pai ↔ filha e irmãs entre si (`parentLineId`) |
| Mesmo local | Pares a até `sameLocalityMaxKm` pela matriz contam como o mesmo local: sem linha de deslocamento (seção 4). Configuração **geral** (não de planejamento): é propriedade da rede, e a operação diária também valida |
| Parar após etapa | Parâmetro `stopAfter` na geração |
| Calibração | No dev, pelo `vehicle:solver-bench` com `--settings`, planos e sementes fixos (seção 7) |
| Produção | Pesos aplicados pela tela de configurações de planejamento (escopo e planos com configuração própria); defaults do schema só no fim, com os valores medidos |

## Fora deste plano

- Mudanças no solver da escala.
- Rodízio de carros reais na escala diária (equilibrar km entre veículos físicos).
- Integrações proibidas entre linhas. Se surgir a necessidade, vira um relacionamento novo; hoje
  nenhuma linha é proibida de misturar quando há ganho de carro.
- Novos movimentos do improver (só se a calibração mostrar que faltam).
- Interface para comparar cortes lado a lado; a conferência é aplicando a proposta e olhando o Gantt.

---

## 1. Diagnóstico (estado atual)

| # | Causa | Onde | Efeito |
|---|---|---|---|
| a | Construção cobra só 20 min por troca de linha | `buildChains`, `vehicle-solver.calc.ts` | Viagem de outra linha 5 min depois ganha de uma da mesma linha 30 min depois; o corte já sai misturado |
| b | `lineTransfer` é por carro e entra pela **média** | `PlanScoreState.apply` | Com os pesos do escopo no dev, 1 carro ≈ 50 trocas (domingo) a 55 (dia útil); com os defaults, ≈ 320 |
| b' | Valor por carro preso em −1 a partir de 8 trocas (teto 4, inclinação 1/4) | `rangeRaw` | Num carro já bagunçado, trocas a mais são grátis |
| b'' | Movimentos com `delta >= 0` sempre aceitos | `VehicleImprover.accept` | Movimentos neutros embaralham linhas sem custo |
| c | `distributionVariance` (20) e `minBlockDuration` (8) recompensam carros longos e iguais | `settings-planning.schema.ts` | Carro de uma linha só é naturalmente desigual (carro de pico é curto); o solver costura outras linhas para igualar |
| d | `fleetUsage` tem faixa ideal até +5% sobre o PVR no default | `anchoredDefault` | Dentro da faixa, carro a menos não melhora o score. **No escopo do dev a faixa já é 0**: não se aplica ali; conferir em produção |
| e | `operatorShareFleet` e `preferredVehicleType` pesam mais que um carro | Configuração do escopo | O solver compra carro para acertar cota e tipo preferido (rodada 0). Contraria a premissa 2 |

Pesos em vigor: a calibração parte da configuração do escopo, não do default do schema.

| Critério | Default (schema) | Escopo Urbano Cuiabá (dev) |
|---|---|---|
| `lineTransfer` | 15, teto 4 | 50, teto 4 |
| `deadrunRatio` | 15 | 15 |
| `minBlockDuration` | 8, teto 1080 | 8, piso 60, teto 1140 |
| `distributionVariance` | 20 | 8 |
| `preferredVehicleType` | 10, teto 30 | 30, teto 35 |
| `operatorShareFleet` | 20, ideal ≤ 2, teto 10 | 35, ideal 0, teto 3 |
| `operatorShareKm` | 10, ideal ≤ 3, teto 15 | 20, ideal 0, teto 2 |
| `totalKm` | 15, +10% / +40% | 40, +8% / +30% |
| `fleetUsage` | 30, +5% / +30% | 120, +0% / +20% |
| Soma | 143 | 326 |
| `minLayoverMinutes` | 5 | 3 |

Cotas do escopo: 29,5 e 24,5 (54,6% e 45,4% entre as duas empresas).

---

## 2. Etapa 0 — Métricas no bench

O bench hoje mostra nota, frota, km e perda por critério. Faltam as métricas que medem as premissas:

| Métrica | Como |
|---|---|
| Trocas de linha (total) | Σ `lineTransfers` dos carros |
| Carros com uma linha só | Contagem e % |
| Trocas por carro (máx. e p90) | Distribuição de `lineTransfers` |
| Trocas "sem ganho" | Medido indiretamente: frota do corte `line` × frota final |
| PVR e frota / PVR | `peakVehicleRequirement` das viagens |
| Deslocamentos curtos | Linhas de deslocamento com km ≤ `sameLocalityMaxKm` (devem zerar após a seção 4) |
| Tempo até a melhor proposta | Já existe `lastImprovementAt` |

Também: imprimir a frota após cada etapa do corte (quando existir) e aceitar `--stop-after=<etapa>`.

---

## 3. Etapa 1 — Score

### 3.1 `lineTransfer` no plano inteiro (implementado)

Deixa de ser média por carro. Passa a ser critério do plano: **trocas por 100 viagens**, sem limite por
carro.

```ts
// plan-level: every transfer costs the same, wherever it is
plan('lineTransfer', this.tripCount > 0 ? (this.lineTransfers / this.tripCount) * 100 : 0)
```

`PlanScoreState` passa a somar `lineTransfers` e `tripCount` em `apply` (já são campos do agregado).
Cada troca custa sempre a mesma coisa, e o movimento neutro que embaralha linhas deixa de ser neutro.

O significado de `ceiling` muda (antes: trocas por carro; agora: trocas por 100 viagens). As
configurações gravadas em produção precisam de valor novo (seção 8).

**Cuidado com o teto (rodada 5b):** a nota bruta de um critério para em −1 a partir de 2 faixas além do
teto (`rangeRaw`). Se o plano passa disso, a troca volta a ser grátis. Com teto 2, a construção do dia
útil (≈ 6 trocas por 100 viagens) já começa travada em −1, e a otimização terminou com ~670 trocas. O
teto precisa ficar acima do que a partida alcança, ou o critério precisa deixar de parar em −1. Com o
corte por linha (seção 5), a partida já nasce com poucas trocas e o risco diminui.

Referência por 100 viagens: planejador A 2,3, B 1,3, C 0,3; construção gulosa A 6,1, B 2,5, C 1,4.

### 3.2 Frota primeiro (implementado)

Decidido após a rodada 0: **nenhum critério paga um carro**, nem cota por empresa nem tipo preferido.
Não é peso a calibrar, é regra do improver:

- movimento que aumenta a frota é sempre recusado; o que reduz é sempre aceito;
- entre movimentos que mantêm a frota, o recozimento simulado segue como antes;
- a melhor proposta é a de menor frota e, nela, a de maior nota;
- entre as buscas de uma geração, a proposta é ranqueada do mesmo jeito (`rankOf`: nota bruta − 10 ×
  frota; a nota bruta fica em [−1, 1]);
- o movimento `split` saiu: ele sempre aumenta a frota.

Não conflita com a premissa 2: a divisão por pendência acontece na partida (`seedBlocks`), antes do
improver.

`fleetUsage` continua no score: a nota mostrada na tela segue a mesma. Com a regra, o peso dele não
muda mais nenhuma decisão do solver, só a nota.

### 3.3 Duração dos carros sai do score

`distributionVariance` e `minBlockDuration` saem do score do veículo (premissa 3). Antes de remover,
as rodadas 3 e 4 (seção 7.3) rodam com peso 0 para confirmar que não há perda de frota ou de km.

**Cuidado:** `minBlockDuration.ceiling` é a **duração máxima do carro**, uma regra rígida. É lida como
`maxSpan` no solver (`VehicleModel`) e nos grupos de viagens (`VehiclePlanService`,
`trip-bundle.utils.ts`). Ela vira configuração própria:

```ts
// the vehicle block's maximum duration (hard rule) — was range.minBlockDuration.ceiling
maxBlockDurationMinutes: z.number().int().min(60).max(1440).default(1080),
```

Remoção em código (etapa 5):

- `BLOCK_CRITERIA` e `PlanScoreState`: sai `minBlockDuration`; `distributionVariance` sai do score do
  plano (`sumDuration`, `sumDurationSq` deixam de ser usados).
- `settings-planning.schema.ts`: saem os dois do `range`; entra `maxBlockDurationMinutes`.
- `planning-settings-editor.tsx`: saem os dois critérios; entra o campo de duração máxima.
- Leitores de `minBlockDuration.ceiling` passam a ler `maxBlockDurationMinutes`.
- O `distributionVariance` do score da linha (`lineDefault`) não muda: é outra métrica.

Configuração gravada com as chaves antigas: o parse ignora chaves a mais; o valor de `ceiling` gravado
é copiado para `maxBlockDurationMinutes` (seção 8).

---

## 4. Etapa 2 — Mesmo local: deslocamentos curtos (implementado)

### 4.1 Problema

Um terminal pode ter mais de uma localidade cadastrada (ex.: terminal CPA 1, duas plataformas a poucos
metros). Chegar numa plataforma e sair da outra gerava uma linha de deslocamento de poucos metros no
carro, e o corte por terminal não aproveitava o encadeamento.

### 4.2 Regra

Configuração geral de transporte (`settings-general.schema.ts`, tela Configurações → Gerais,
"Distância de Mesmo Local"):

```ts
// two localities this close by the travel matrix (km) are one place — e.g. two platforms of a
// terminal: a vehicle goes on from one to the other without a displacement; 0 turns it off
sameLocalityMaxKm: z.number().min(0).max(2).default(0.3),
```

Fica na configuração geral, não na de planejamento: é propriedade da rede, vale igual para todo escopo
e plano, e a operação diária também precisa dela para validar os carros.

| Ponto | Comportamento |
|---|---|
| Encadeamento (`canFollow`) | Como mesmo local; a espera precisa cobrir o `minLayoverMinutes` e os minutos da matriz do par |
| Materialização | Sem linha de deslocamento; o tempo entre as viagens é espera ou intervalo |
| Parada e troca de linha | Lidas como hoje: da plataforma de chegada (e da de saída, para parada) |
| Validação (`validateBlock`) | O par não gera `LOCATION_JUMP` (`samePlace` no `BlockValidationInput`) |
| Onde a validação usa a regra | Recálculo do plano (`VehiclePlanService`), operação diária (`DailyOperationService`) e o solver |
| Corte | O custo do encadeamento não soma deslocamento; a etapa `terminal` usa a regra |
| Par sem matriz | Não conta como mesmo local |
| Editor manual (Gantt) | Sem mudança: ao mover uma viagem entre plataformas à mão, o editor ainda cria o deslocamento |

### 4.3 Conferência no dev

Pares da matriz entre localidades diferentes, até 0,5 km (2026-12-05):

| km | Par | Com 0,3 |
|---|---|---|
| 0,00 | Jonas Pinheiro ↔ Ilza Terezinha | Entra (parece o mesmo ponto cadastrado duas vezes) |
| 0,14–0,15 | Term CPA 1 A ↔ Term CPA 1 B | Entra |
| 0,32 | Altos da Glória 2 ↔ Altos da Glória | Fora |
| 0,34–0,49 | Est. Bispo A, Correios 13, Est. Alencastro, Est. Ipiranga, Matriz, Jd União ↔ Jd Florianópolis | Fora |

Os pares que entram existem nos dois sentidos. Com 0,3 entram só os dois casos esperados.

---

## 5. Etapa 3 — Corte inicial em etapas (implementado)

Código: `vehicle-solver.cover.ts` (`coverChains`, `minCostCover`).

### 5.1 Algoritmo

Todas as etapas usam um **emparelhamento de custo mínimo** ("qual viagem segue qual"), resolvido
como fluxo de custo mínimo (caminhos mínimos sucessivos com potenciais).

| Custo | Valor |
|---|---|
| Carro novo | 1 000 000 |
| Mesma linha | espera + deslocamento (min), + 10 se houver deslocamento |
| Troca de linha | o mesmo + 1 500 |

O carro novo pesa mais que tudo: o resultado tem a menor frota possível com os encadeamentos
permitidos. A troca de linha pesa mais que qualquer espera e muito menos que um carro: **só entra se
poupar carro** (premissa 1).

Um encadeamento que passa pela garagem (parada onde o carro não pode ficar) só conta as garagens das
empresas que operam as linhas (`depotsForTrips`). Sem isso, o corte usava a garagem de outra empresa
e a escolha de garagem dividia o carro depois (22 carros a mais no dia útil, no primeiro teste).

### 5.2 Etapas

| Etapa | O que faz | Observação |
|---|---|---|
| `line` | Cada linha sozinha, todos os encadeamentos dentro da duração máxima | Sentido único sai sozinho pelo encadeamento com deslocamento |
| `family` | Junta carros da etapa anterior, fim com início, quando as linhas são da mesma família (`parentLineId`: pai, filhas e irmãs) | |
| `terminal` | Junta fim com início de quaisquer linhas no mesmo local (mesma localidade ou até `sameLocalityMaxKm` pela matriz) | Ex.: plataformas do CPA 1 |
| `complete` | Todas as viagens de uma vez: mesma linha (as 30 próximas de cada viagem) e troca de linha com até 90 min de espera (as 10 mais baratas). Depois, os pedaços cortados pela duração máxima voltam a se juntar a outros carros | Não usa as etapas anteriores |

Por que existe a etapa `complete` (rodada 7): juntar carros inteiros, fim com início, para em 211 / 118
/ 73 carros (A / B / C), mesmo permitindo qualquer deslocamento (195 / 109 / 66). O planejador economiza
carro cortando no meio do dia: o carro roda uma linha de manhã e outra à tarde. Só o emparelhamento de
todas as viagens alcança isso.

### 5.3 Regras do carro inteiro

O emparelhamento olha pares de viagens. Depois dele, cada carro é cortado onde quebra uma regra do
carro inteiro (`fit`):

| Regra | Tratamento |
|---|---|
| Duração máxima | Corte antes da viagem que passa do limite; na etapa `complete`, o pedaço tenta se juntar a outro carro |
| Tipo de veículo comum | Encadeamento só entre viagens com tipo compatível; corte se o carro perde o tipo comum |
| Empresa da linha (`restrictToBranchLines`) | Encadeamento entre linhas só com empresa em comum; corte se o carro perde a empresa comum |
| Garagem, capacidade, cotas | `placeChains`, sem mudança |
| Parada onde o carro não pode ficar, troca de linha proibida | `canFollow` |

### 5.4 Parâmetro na geração

```ts
// scratch only: the construction stops after this stage and nothing is searched;
// optimize: the complete construction, then the search
stopAfter: 'line' | 'family' | 'terminal' | 'complete' | 'optimize'
```

- `stopAfter` só vale com `start: 'scratch'`. Com `current`, a partida é o plano atual, como hoje.
- Parando num corte: uma busca só, a proposta é o corte, sem otimização.
- `OptimizeModal`: seletor "Parar após" visível quando a partida é "do zero".
- O `buildChains` guloso saiu. As viagens soltas do `seedBlocks` usam a etapa `complete`.
- Bench: `--stop-after=<etapa>`; o bench sempre imprime frota e trocas de cada etapa.

---

## 6. Etapa 4 — Otimização após o corte

Nenhuma mudança no improver além da frota primeiro (3.2). Ele parte do corte `complete`. Rodada 8:
fecha a diferença de frota restante sem desfazer a organização por linha.

---

## 7. Calibração de pesos

Documento vivo: cada rodada é registrada aqui. Ambiente: dev (banco local, sem risco). Nada vai para
produção até a seção 7.4 estar preenchida.

### 7.1 Protocolo

- **Planos fixos:** pelo menos três planos de tamanhos e perfis diferentes (dia útil, sábado, domingo
  ou feriado), anotados na tabela 7.2. O plano `faea2812` entra para medir a partida do plano atual
  com pendências.
- **Sementes fixas:** 1, 2 e 3 em cada combinação, para separar efeito do peso de sorte da busca.
- **Tempo fixo:** 120 s por rodada (ajustar se a frota ainda estiver caindo no fim).
- **Partida:** `--scratch` nas rodadas de pesos e de corte. Partida do plano atual só nas rodadas que
  medem a premissa 2.
- **Comando:**

  ```bash
  pnpm --filter api vehicle:solver-bench <planId> 120 <seed> --scratch \
    --settings='{"range":{"lineTransfer":{"modifier":30}}}'
  ```

- **Critério de aceite de um conjunto de pesos**, nesta ordem:
  1. Frota: do zero, ≤ a melhor frota já vista no mesmo plano. Do plano atual, ≤ frota atual +
     encadeamentos desfeitos por pendência impeditiva.
  2. Trocas de linha: menor é melhor; meta inicial ≤ frota do corte `line` − frota final (ou seja, só
     as trocas que pagaram carro).
  3. Km ocioso não pior que +5% do baseline.
  4. Cotas por empresa dentro da faixa ideal.

### 7.2 Planos de referência

| Plano | Id | Tipo de dia | Viagens | Carros hoje | PVR |
|---|---|---|---|---|---|
| A | `faea2812-e4eb-4205-92e0-109a4c959f0f` | Dia útil | 3 030 | 184 (13 com pendência) | 161 |
| B | `417f835e-b28e-4d63-80c7-68ec050d1069` | Sábado | 1 784 | 99 | 95 |
| C | `ca21fd69-1274-41a3-b1aa-6fc8c4dd41bc` | Domingo | 1 379 | 67 | 64 |

Os três são do escopo Urbano Cuiabá, ativos, sem configuração própria (usam a do escopo). Viagens:
unidades a distribuir no solver (grupo de viagens conta como uma).

### 7.3 Rodadas

Os pesos são o que muda em relação ao baseline. Resultados por plano: frota / trocas de linha / km
ocioso, com o intervalo das três sementes quando variam. Saída bruta de cada rodada: linha `JSON` do
bench com `--json`.

| # | Data | Mudança | Plano A | Plano B | Plano C | Leitura |
|---|---|---|---|---|---|---|
| — | 2026-12-05 | Plano atual (feito pelo planejador), para referência | 184 / 70 / 4 631 | 99 / 23 / 2 474 | 67 / 4 / 1 334 | Meta a alcançar ou superar |
| 0 | 2026-12-05 | Baseline: pesos do escopo, código atual, do zero, 120 s | 191–195 / 87–107 / 4 555–4 638 | 102 / 40–44 / 2 408–2 426 | 67 / 13–15 / 1 388–1 393 | Ver 7.3.1 |
| 1 | 2026-12-05 | Frota primeiro (3.2), pesos do escopo, do zero, 120 s | 189–191 / 94–99 / 4 469–4 546 | 101–102 / 41–43 / 2 401–2 408 | 65 / 15–17 / 1 388–1 393 | Ver 7.3.2 |
| 1b | 2026-12-05 | + score 3.1 (peso 50, teto 4 por 100 viagens) | 187–189 / 91–94 / 4 633–4 762 | 101 / 32–35 / 2 419–2 490 | 65 / 12–13 / 1 374–1 386 | Ver 7.3.3 |
| 2 | | ~~`fleetUsage.idealMaxOverPercent = 0`~~ | | | | Já é 0 no escopo do dev |
| 3+4 | 2026-12-05 | Rodada 8 + peso 0 em `distributionVariance` e `minBlockDuration` | 183–184 / 55–56 / 4 537–4 648 | **100** / 31–32 / 2 421–2 428 | 65 / 10–11 / 1 382–1 392 | Melhor que a rodada 8 nos três: confirma a remoção (3.3) |
| 5a | 2026-12-05 | 1b + `lineTransfer` peso 100 | 186–189 / 93–104 / 4 745–4 956 | 101 / 31–34 / 2 428–2 455 | 65 / 13 / 1 380–1 390 | Ver 7.3.3 |
| 5b | 2026-12-05 | 1b + `lineTransfer` teto 2 | 191–193 / 648–686 / 4 638–4 729 | 101 / 32–33 / 2 453–2 478 | 65 / 12–14 / 1 360–1 392 | Critério travado em −1 no dia útil (3.1) |
| 6 | 2026-12-05 | Corte `complete`, `sameLocalityMaxKm` 0 / 0,3 / 0,5 | Frota 187 nos três; ocioso 4 999 / 4 943 / 4 953 | Frota 101 nos três; ocioso 2 575 / 2 612 / 2 625 | Frota 66 nos três; ocioso 1 306 nos três | Sem efeito na frota; o deslocamento curto some. Diferença de ocioso é desempate do corte (±1,5%). Fica 0,3 |
| 7 | 2026-12-05 | Corte sem otimizar: `line` → `family` → `terminal` → `complete` (determinístico) | 220 → 215 → 211 → **187 / 57 / 4 999** | 118 → 118 → 118 → **101 / 33 / 2 575** | 74 → 74 → 73 → **66 / 13 / 1 306** | Ver 7.3.4 |
| 8 | 2026-12-05 | Corte `complete` + otimização, 120 s | **184** / 52–55 / 4 641–4 795 | **101** / 27–30 / 2 453–2 467 | **65** / 11–12 / 1 367–1 390 | Ver 7.3.4 |
| 9 | | `P` do corte: 500 / 1 500 / 5 000 | | | | Provavelmente desnecessária: o custo do carro já domina |
| 10 | 2026-12-05 | Partida do plano atual (A), rodada 8 | 184 / 62–67 / 4 466–4 600 | — | — | 2 encadeamentos desfeitos (186 na partida); termina igual ao planejador com menos trocas e −1 a −3,5% de ocioso |
| final | 2026-12-05 | Código final (critérios de duração removidos, `maxBlockDurationMinutes` 1 140, defaults novos), do zero | 183–184 / 54–57 / 4 565–4 652 | 100 / 29–30 / 2 395–2 506 | 65 / 11 / 1 383–1 393 | Sem pendências em nenhuma proposta |

#### 7.3.1 Leitura da rodada 0

Construção gulosa (antes da otimização), igual nas três sementes: A 212 / 184 trocas, B 102 / 45,
C 66 / 19.

1. **Do zero, o solver não alcança o planejador em nenhum plano.** A fica 7 a 11 carros acima e com
   mais trocas; B fica 3 carros acima, com quase o dobro de trocas; C empata na frota, com 3 vezes as
   trocas.
2. **A nota discorda do planejador.** B e C do solver têm nota maior que o plano atual (8 294 × 7 353;
   7 621 × 6 357) com mais carros ou mais trocas. O que puxa a nota:
   - `preferredVehicleType`: os planos atuais de B e C perdem 920, o máximo do critério (A perde 167).
     O solver zera essa perda.
   - `operatorShareFleet`: teto de 3 p.p. com peso 35; B atual perde 361, C perde 1 068.
3. **No domingo, a otimização trocou um carro por cota.** A construção chegou a 66 carros; a otimização
   terminou com 67: +288 em `fleetUsage`, −540 em `operatorShareFleet`, −36 em `lineTransfer`. É o
   item e do diagnóstico, e contraria a premissa 2.
4. **No dia útil, a busca é fraca.** A frota/PVR vai de 1,317 (construção) a 1,19, longe do 1,143 do
   planejador, mesmo com 5 milhões de tentativas. O corte da seção 5 deve começar perto do plano atual.
5. **Deslocamentos curtos** (≤ 0,3 km): 0 nos planos atuais, 2 a 17 na construção, 0 a 5 após otimizar.

**Decisão (2026-12-05):** cota por empresa e tipo preferido **não** podem custar carro. Nenhum
critério pode: a frota vem antes de tudo (desempate estrito, 3.2), implementado já na rodada 1.

#### 7.3.2 Leitura da rodada 1 (frota primeiro)

1. **A frota caiu em todos os planos.** A: 2 a 4 carros a menos que a rodada 0; B: 0 a 1; C: 2 a menos,
   e **65 fica abaixo dos 67 do planejador**.
2. **No domingo, a cota não compra mais carro.** A perda de `operatorShareFleet` ficou no máximo (1 074)
   e a frota caiu. É o comportamento decidido.
3. **As trocas de linha não melhoraram** (A 94–99, B 41–43, C 15–17), bem acima do planejador (70, 23,
   4). Esperado: o score de troca (3.1) e o corte por linha (seção 5) ainda não existem.
4. **A e B ainda ficam acima do planejador** (5 a 7 e 2 a 3 carros). O `merge` quase nunca é viável
   (0 a 18 de ~1 milhão de tentativas): a frota cai pelo `relocate` e `tail` esvaziando carros. Reforça
   que a base precisa nascer boa (seção 5).

#### 7.3.3 Leitura das rodadas 1b, 5a e 5b

As rodadas 1b, 5a e 5b rodaram 9 execuções em paralelo: cerca de metade das tentativas da rodada 1
(que foi sequencial). A comparação com a rodada 1 subestima as rodadas novas.

1. **O score por 100 viagens reduz trocas, mas pouco.** Contra a rodada 1: A 91–94 (era 94–99), B
   32–35 (41–43), C 12–13 (15–17). A frota também melhorou em A (187–189). O km ocioso subiu ~3% em A.
2. **Dobrar o peso (5a) não ajuda.** B e C ficam iguais; A ganha até 1 carro, com mais trocas e +5% de
   km ocioso. A frota primeiro troca linhas por carro, como decidido.
3. **Teto 2 (5b) quebra o dia útil:** ver o cuidado em 3.1.
4. **O peso sozinho não chega no planejador** (A 70, B 23, C 4 trocas). O resto depende da base: o
   corte por linha (seção 5) é o próximo passo.

Por enquanto fica o escopo: peso 50, teto 4 por 100 viagens.

Pontos a calibrar:

| Parâmetro | Atual | Faixa a testar | Observação |
|---|---|---|---|
| `range.lineTransfer.modifier` | 50 | 50 (5a: 100 não ajudou) | Rever após o corte |
| `range.lineTransfer.ceiling` | 4 por 100 viagens | ≥ 4 (5b: 2 trava) | Rever após o corte |
| `range.operatorShareFleet` | 35, teto 3 | 20–35 | Só desempata entre propostas de mesma frota (3.2) |
| `range.preferredVehicleType` | 30, teto 35 | 10–30 | Idem |
| `range.deadrunRatio.modifier` | 15 | 10–20 | Contrapeso: separar por linha pode aumentar ocioso |
| `anchored.totalKm.weight` | 40 | 30–50 | Idem |
| `sameLocalityMaxKm` (geral) | 0,3 | 0,3 (rodada 6) | 0,5 não acrescenta nada útil |
| Custo da troca no corte | 1 500 | — | Constante no código; o custo do carro domina |
| Janela de troca de linha no corte `complete` | 90 min | 60–120 min | Desempenho × qualidade |
| Encadeamentos por viagem no corte `complete` | 30 mesma linha, 10 outras | — | Desempenho (dia útil: 10 s) |

`distributionVariance` e `minBlockDuration` não entram na tabela: só as rodadas 3 e 4, para confirmar
a remoção.

#### 7.3.4 Leitura das rodadas 7 e 8

1. **O corte `complete` sozinho já bate a melhor otimização anterior**, em segundos e sem sorte: A
   187 / 57 trocas (rodada 1b: 187–189 / 91–94), B 101 / 33, C 66 / 13. Tempo: 2 s (C), 3 s (B),
   10 s (A).
2. **Com a otimização (rodada 8), o dia útil empata a frota com o planejador (184) com menos trocas
   (52–55 × 70)**, e o domingo fica 2 carros abaixo (65 × 67). O sábado fica 2 acima (101 × 99).
3. **Km ocioso:** A +0 a +3,5% contra o planejador; B 0,5 a 1% abaixo; C +2,5 a +4%, com 2 carros a
   menos.
4. **As trocas ainda ficam acima do planejador em B e C** (27–30 × 23; 11–12 × 4). Mas o planejador
   chega lá fora das regras (abaixo).
5. **O planejador não segue todas as regras do solver.** Por isso, frota e trocas do plano atual não
   são uma meta exata:
   - carros acima da duração máxima (1 140 min no escopo): 11 no dia útil, 9 no sábado, 3 no domingo
     (até 1 395 min);
   - paradas onde a regra não permite: ex. R01 no domingo, 66 min às 9h24 num ponto sem permissão de
     parada. Ou a regra está certa e o plano tem pendência, ou falta cadastrar a permissão;
   - linhas noturnas (031–034) que seguem como linha diurna com 5 a 9 km de deslocamento, em carros
     acima da duração máxima.

**A conferir com o planejamento:** a duração máxima de 1 140 min está certa? Se os carros de 22–23 h do
planejador são aceitos, o limite deveria subir.

### 7.4 Pesos finais (defaults do schema)

Os do escopo Urbano Cuiabá do dev, com que todas as rodadas rodaram. Com a frota primeiro, eles só
desempatam propostas de mesma frota.

| Parâmetro | Valor | Motivo |
|---|---|---|
| `lineTransfer` | 50, ideal 0, teto 4 por 100 viagens | Rodadas 1b, 5a, 5b: peso 100 não ajuda; teto 2 trava |
| `deadrunRatio` | 15, ideal ≤ 10%, teto 25% | Sem mudança |
| `preferredVehicleType` | 30, teto 35% | Escopo; só desempata |
| `operatorShareFleet` | 35, ideal 0, teto 3 p.p. | Escopo; só desempata |
| `operatorShareKm` | 20, ideal 0, teto 2 p.p. | Escopo; só desempata |
| `totalKm` | 40, +8% / +30% | Escopo |
| `fleetUsage` | 120, +0% / +20% | Escopo; não decide nada no solver (frota primeiro), só a nota |
| `minBlockDuration`, `distributionVariance` | Removidos | Rodadas 3+4 |
| `maxBlockDurationMinutes` | 1 080 (default); escopo do dev 1 140 pela migração | Ver pendência sobre a duração máxima (7.3.4) |
| `sameLocalityMaxKm` (geral) | 0,3 | Rodada 6 |

---

## 8. Produção

- Os pesos finais (7.4) vão para o default do schema (`settings-planning.schema.ts`), mas **as
  configurações já gravadas em produção não mudam com o default**: aplicar pela tela de configurações
  de planejamento, em cada escopo e em cada plano com configuração própria. Antes do deploy, listar os
  escopos e planos com `settings` próprio.
- `lineTransfer.ceiling` muda de unidade (3.1): o valor gravado é trocado junto com o deploy.
- `minBlockDuration.ceiling` gravado é copiado para `maxBlockDurationMinutes` (3.3) no deploy. As chaves
  `minBlockDuration` e `distributionVariance` gravadas ficam sem uso.
- `sameLocalityMaxKm` é configuração geral com default 0,3: vale em produção assim que o código sobe,
  sem precisar gravar. Antes do deploy, rodar a conferência 4.3 contra a matriz de produção. Efeito
  nos planos existentes: o recálculo deixa de marcar `LOCATION_JUMP` entre plataformas do mesmo
  local; nada mais muda até gerar de novo.
- Os planos já aplicados não mudam. A nota deles é recalculada com o score novo e pode cair (trocas de
  linha passam a custar mais). Avisar antes.

### 8.1 Cadastro a revisar antes de gerar em produção

- **Troca de linha no destino das rotas de ida (`allowsLineChange`).** A migração de 28/11
  (`route_locality_line_change`) desligou a troca no fim de toda rota de ida, exceto a F01. Em
  variantes de sentido único isso barra junções que o planejamento faz e que economizam carro. Achado
  no plano de teste `9d56baaf` (corte por família, 2026-12-05): a **206B ida** chega às 07:22 na
  Est. Bispo A (B1014-001), e o carro seguinte sai às 07:36 dali mesmo como 206 volta; a troca estava
  proibida e custava 1 carro. Liberada no cadastro do dev, o corte ganhou o carro.
  - **Revisar em produção: 206B** (liberar a troca no destino da ida, como no dev).
  - Revisar as outras variantes de sentido único (390, 308B, 206C, …): onde o carro segue
    naturalmente como a linha da família no mesmo ponto, liberar a troca.
  - Decisão: a regra continua no solver como está (sem exceção por família); o ajuste é no cadastro,
    rota a rota.
- **Teto de "Uso de Frota" (`fleetUsage.ceilingOverPercent`, escopo +20%).** Além do teto, a nota da
  tela não muda com a frota (o solver não é afetado: decide pela frota primeiro). Ex.: plano
  `9d56baaf`, 215 → 214 carros com frota/PVR 1,33, e a nota caiu 10 pontos (a troca de linha a mais).
  Avaliar subir para +40% se a nota dos cortes intermediários precisar refletir a frota.

---

## 9. Ordem de implementação

| Etapa | Conteúdo | Pronto quando |
|---|---|---|
| 0 | Métricas no bench | Rodada 0 preenchida |
| 1 | Frota primeiro (3.2, feito) + score 3.1 (critério no plano) | Rodadas 1–5 preenchidas |
| 2 | Mesmo local (seção 4, feito) | Conferência 4.3 feita; rodada 6 preenchida (feito) |
| 3 | Corte em etapas + `stopAfter` + `OptimizeModal` (feito) | Rodada 7 preenchida (feito); corte conferido no Gantt |
| 4 | Otimização sobre o corte (feito) | Rodada 8 preenchida (feito); rodada 10 dentro do critério de aceite |
| 5 | Remoção dos critérios de duração (3.3, feito), defaults finais (feito), produção, `solver.md` (feito) | Seções 7.4 e 8 feitas; `solver.md` revisado (score, mesmo local, construção em etapas, `stopAfter`, `maxBlockDurationMinutes`); este plano apagado |
