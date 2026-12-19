# Plano — Revisar Demanda (Prodata + Cittati)

**Status: etapas 0–5 implementadas em 2026-12-18, sem commit.** Falta usar a tela num dia real do começo
ao fim e a primeira aplicação a um tipo de dia (etapa 5, não testada pela API para não sobrescrever a
demanda atual). Depois disso, a etapa 6 (documentação). O que a implementação mudou ou descobriu está em
[Implementação](#implementação-2026-12-18).

Documento temporário da implantação. Depois de implantado, o fluxo vai para
`docs/architecture/transit/line-demand.md` e os fatos da fonte ficam em `docs/integrations/prodata/`;
este arquivo sai.

Convenções: texto em pt-BR; comentários em snippets Prisma/TS em inglês; minutos do dia operacional
(`> 1440` = madrugada seguinte).

---

## Objetivo

Atualizar a demanda das linhas (`TransitLine.metrics.demand[dayType][direção][hora]`) a partir das
validações da Prodata, corrigidas pelas viagens da Cittati, sem planilhas nem arquivos no meio. Hoje o
caminho é: extrator Python → CSV → `flow/pax_consolidar` (conciliação com o GPS) → um JSON por dia →
`DemandImportModal`, que tira a média.

A validação da Prodata acerta o **carro** e a **hora**. A **linha e o sentido** são os que o motorista
deixou no validador e às vezes estão errados. Um carro só faz uma viagem por vez: se o carro e a hora
caem numa viagem da Cittati, a linha e o sentido são os dessa viagem.

## Decisões

| Tema | Decisão |
|---|---|
| GPS | Só Cittati (a Sonda saiu). O motor do pax_consolidar serve de referência, adaptado ao que a Cittati entrega |
| Empresas | Rápido (Prodata `TP_ID 22`) e Vpar (`23`). Integração e Caribus talvez no futuro |
| Veículo | Prefixo da Cittati = `CU_VEHID` da Prodata, sem de-para |
| Código de linha | `LD_DESCSHORT` = `TransitLine.code`, sem de-para (confirmar na primeira rodada) |
| Linha divergente | **O GPS ganha.** Carro + hora dentro da viagem atribui, mesmo com a linha da Prodata diferente. A divergência é contada, não vira pendência |
| Variantes | Cada linha fica com o seu passageiro: 308B é 308B. Vale a linha da viagem da Cittati |
| Hora da demanda | A hora do embarque, nunca alterada. A conciliação muda linha e sentido, não a hora |
| Virada do dia | A viagem define o dia. Embarque depois de 0h numa viagem de hoje entra em hoje, na faixa 0, 1… (os consumidores já usam `hora % 24`) |
| Linhas sem GPS | F01, 032, 033, 034: existem no nyx e recebem demanda pela linha da Prodata e o sentido do validador, marcadas "sem GPS" |
| Sobra | Destinação manual, por **blocos por carro** e não passageiro a passageiro |
| Omissões e viagens cortadas | Recebem passageiros: a demanda parcial de uma viagem que começou e deu problema no percurso vale. A viagem cortada fica marcada como menos confiável |
| Dias escolhidos | Responsabilidade de quem usa: o modal não bloqueia hoje nem avisa sobre o BI ainda incompleto |
| Persistência | Tabelas: revisão por empresa e dia, decisões manuais e agregado diário. As atribuições automáticas não são guardadas; saem de novo das fontes |
| Tela | Tela de linhas, menu ao lado de "Atualizar ciclos": **Revisar Demanda**. Modal com empresa e dias, como na revisão de ciclos |
| Disparo | Sob demanda. Sem job |
| Fora | Anomalias, relatório de omissões e gerencial do pax_consolidar |

---

## 1. Fontes

### Prodata

Novo `modules/integrations/prodata/`:

- `ProdataDbService`: igual ao `GlobusDbService` (uma conexão por leitura, `PRODATA_DB_*` no `.env`).
  O servidor aceita thin; se o Globus já ligou o modo thick no processo, a conexão vai thick e também
  funciona (`access.md`).
- `ProdataValidationsSource.validations(operatorIds, from, to)`: a query de
  `docs/integrations/prodata/queries/validations.sql`. Datas entram e saem como texto.

Linha por validação: `{ id (CUVP_ID, string), at (minutos), vehicle, line, direction, validatorTrip, boardingStatus, application }`.

### Cittati

`CittatiTripsSource.trips()` hoje traz só as viagens realizadas, com horário real, e descarta as sem
horário. Para a demanda é preciso uma segunda leitura de `FT_ViagensBI` (mesmo serviço) com:

- realizadas, **omitidas** (`viagemRealizada = 'Não'`) e **extras** (`viagemExtra`);
- previsto e realizado de início e fim (`previstoTP/TS`, `realizadoTP/TS`);
- `idResumoViagem` (id da viagem), `posicao` (tabela), `motivo`, `nomeAtendimento`, `problemaHardware`.

A janela da viagem segue o `Cittati.js` do pax_consolidar:

| Viagem | Janela |
|---|---|
| Realizada, com os dois horários reais | real início → real fim |
| Parcial (um só horário real) | o lado real + a duração prevista para o outro |
| Omitida, sem horário real | previsto início → previsto fim |

Na Cittati não se criam viagens. A edição possível é trocar o ponto de origem ou destino (viagem cortada)
ou informar um motivo na omissão. Os motivos `#01`–`#04` (GPS inoperante, GPS com falha, fez 50% do
trajeto, erro de sistema) significam "o operador diz que rodou".

**Viagem cortada:** a mesma regra do `_marcarPontoFinal` do pax_consolidar. Por linha, sentido e
rota (`nomeAtendimento`), o ponto final mais comum do dia é o da rota; a viagem que termina em outro
ponto, minoritário (até 25 % das viagens da rota), fica marcada como cortada.

### Janela de leitura de um dia D

- Cittati: viagens dos dias operacionais D-1, D e D+1 (o `Data_Sem_Hora` da Cittati já é o dia operacional).
- Prodata: validações de D 00:00 até D+1 04:00 (o horário de corte fica numa constante).

Concilia tudo e **fica só com o que caiu em viagem de D**. Embarque entre D 00:00 e o corte que caiu
numa viagem de D-1 é de D-1 e sai. Embarque de D+1 de madrugada numa viagem de D entra em D. Embarque
sem viagem segue a regra de corte do pax_consolidar (`horaCorte` 3 h): antes do corte, pertence ao dia
anterior.

---

## 2. Conciliação

Motor puro (sem Prisma, sem HTTP), em `modules/transit/demand-review/demand-review.calc.ts`, testável
com fixtures. Entrada: validações + viagens; saída: atribuições, sugestões e pendentes.

Índices por veículo; viagens de cada veículo ordenadas por início.

### Etapa A — dentro da viagem

Validação do carro X às `t`, viagem realizada (ou parcial) do carro X com `início ≤ t ≤ fim` →
atribui. Linha e sentido vêm da viagem. Se a linha da Prodata for outra, conta como "linha divergente".

Diferença para o pax_consolidar: lá a etapa A exige a mesma linha, e no nyx o GPS ganha.

### Etapa B — terminal (janela de tolerância)

É a etapa que resolve o volume grande: o passageiro que embarca parado no terminal antes da partida
pelo GPS, e o que valida logo depois da chegada registrada. Ela só olha o que a etapa A **não**
atribuiu. Repete a regra do pax_consolidar: `[início − 20 min, fim + 20 min]`, e entre duas viagens
candidatas fica a de **menor distância até o início**. Assim, quem embarca antes da partida vai para a
viagem que está saindo, e não para a que acabou de chegar.

As tolerâncias (20/20) valem para todas as linhas e ficam em constantes.

Viagem cortada recebe passageiros nas etapas A e B como qualquer viagem realizada. Os embarques ficam
contados como "em viagem cortada" no resultado do dia.

Viagem omitida não recebe passageiro nas etapas A e B (como no pax_consolidar). Os embarques dentro
da janela prevista de uma omissão viram sugestão na etapa C.

### Etapa C — sugestões

Para quem sobrou, a pontuação do pax_consolidar sobre as viagens da mesma empresa num raio de 30 min:

| Critério | Peso |
|---|---|
| Mesmo veículo | 45 |
| Mesma linha (Prodata = viagem) | 20 |
| Mesmo sentido (Prodata = viagem) | 10 |
| Dentro de 15 min da janela | 20 |
| Dentro de 30 min da janela | 15 |

Confiança mínima de 50. Abaixo disso, fica sem sugestão. As sugestões não são aplicadas sozinhas:
entram na revisão como blocos (seção 3).

**Omissão com passageiros:** quando os embarques do carro cobrem a janela prevista de uma omissão (o
`omissoesComPax` do pax_consolidar: densidade ≥ 60 %, sem buraco maior que 30 min), a sugestão vem
**pré-marcada** para a confirmação em lote. Abaixo disso, é sugestão comum. Uma omissão pode ter
começado, embarcado gente e parado no percurso: essa demanda parcial vale. Uma omissão que recebe
passageiros na revisão passa a contar na demanda (no pax_consolidar ela vira "convertida de omissão").

### Linhas sem GPS

Validação cuja linha não tem nenhuma viagem na Cittati naquele dia (F01, 032, 033, 034) e cujo carro
não estava em nenhuma viagem da Cittati naquele horário → entra com a linha da Prodata e o sentido do
validador (`USAGEDATATRIPMT.LDR_ID`), marcada "sem GPS". Se o carro estava numa viagem da Cittati de
outra linha, vale a etapa A: o GPS ganha.

Botoeira (F01, `APP_ID 720`) é um embarque como os outros.

### Resultado do dia

Por empresa e dia: total, atribuídos em A / B / sem GPS, linha divergente, em viagem cortada, em
omissão, sugestões, pendentes sem sugestão e a taxa de conciliação. Por linha, quantas viagens
omitidas e cortadas o dia teve: é o que diz se a demanda daquele dia está completa.

---

## 3. Revisão manual por blocos

O que sobra depois de A e B (sugestões e pendentes) é agrupado por carro em **blocos**: validações
seguidas do mesmo carro sem intervalo maior que 10 minutos. Um bloco tem carro, horário de início e
fim, quantidade, a linha e o sentido da Prodata e a sugestão, se houver.

Os 10 min fixos são a primeira versão. A ideia original é cortar nos **vales sem demanda**: os
intervalos entre passageiros que são grandes para o ritmo de embarque daquele carro naquele momento,
e não um valor igual para todos. Fica para uma segunda etapa, se os blocos de 10 min se mostrarem
grandes ou picados demais.

A tela mostra a linha do tempo de cada carro: as viagens da Cittati dele (realizadas e omitidas) e os
blocos entre elas. Para cada bloco, a pessoa:

- **confirma a sugestão**;
- **atribui a uma viagem**: uma vizinha do mesmo carro, ou qualquer viagem da empresa (carro trocado);
- **atribui a linha e sentido**, sem viagem (o mesmo tratamento de "sem GPS");
- **descarta**;
- **divide o bloco** num horário e decide cada parte.

Ação em lote: confirmar todas as sugestões acima de uma confiança (o `confiancaAutoSelecionavel` do
pax_consolidar) e as pré-marcadas (omissão com passageiros).

Atalhos da página: `alt+g` confirma o dia, `alt+v` volta, `alt+l` recarrega o dia descartando as
decisões não salvas.

**Em aberto:** o desenho fino da tela (linha do tempo por carro ou lista agrupada) se decide com
dados reais na etapa 4.

---

## 4. Persistência

Rascunho dos modelos (`transit.prisma`):

```prisma
// One reconciliation of an operator's operational day against Prodata + Cittati.
model DemandReview {
  id          String             @id @default(uuid())
  operatorId  String             // nyx operator (Rápido / Vpar)
  day         DateTime           @db.Date
  status      DemandReviewStatus // DRAFT | CONFIRMED
  // counters of the last run: total, byStage, divergentLine, pending...
  summary     Json
  runAt       DateTime
  confirmedAt DateTime?
  createdAt   DateTime           @default(now())
  updatedAt   DateTime           @updatedAt

  decisions DemandReviewDecision[]
  daily     LineDemandDaily[]

  @@unique([operatorId, day])
  @@map("transit_demand_reviews")
}

// A manual decision over a block of validations, re-applied on every rerun by validation id.
model DemandReviewDecision {
  id            String             @id @default(uuid())
  reviewId      String
  validationIds String[]           // Prodata CUVP_ID, as text
  action        DemandDecision     // TRIP | LINE | DISCARD
  // TRIP: the trip is found again by id first, then by its natural key (vehicle + line + direction +
  // planned start), which a Cittati correction (reason, end point) doesn't change
  cittatiTripId String?            // idResumoViagem
  tripVehicle   String?
  tripPlannedAt Int?               // planned start, minutes of the operational day
  lineId        String?            // TRIP (copied from the trip) and LINE
  direction     RouteDirection?
  createdAt     DateTime           @default(now())

  review DemandReview @relation(fields: [reviewId], references: [id], onDelete: Cascade)

  @@map("transit_demand_review_decisions")
}

// Confirmed boardings of a line per day, direction and hour — what day-type demand is averaged from.
model LineDemandDaily {
  id        String         @id @default(uuid())
  reviewId  String
  lineId    String
  day       DateTime       @db.Date
  direction RouteDirection
  hour      Int            // 0–23, boarding hour (after-midnight boardings of the day's trips: 0, 1…)
  boardings Int
  noGps     Boolean        @default(false)

  review DemandReview @relation(fields: [reviewId], references: [id], onDelete: Cascade)
  line   TransitLine    @relation(fields: [lineId], references: [id], onDelete: Cascade)

  @@unique([lineId, day, direction, hour, noGps])
  @@map("transit_line_demand_daily")
}
```

- **Reprocessar um dia** (o operador informou um motivo na Cittati depois, por exemplo): lê as fontes
  de novo, roda A/B/C e reaplica as decisões pelos `CUVP_ID`. Uma decisão `TRIP` reencontra a viagem
  pelo `idResumoViagem` e, se não achar, por carro + linha + sentido + início previsto (o previsto vem
  da programação, e uma correção na Cittati não o muda). Se nenhum dos dois achar, a decisão volta a ser
  pendência e aparece na tela: nada se perde em silêncio. Validação que a etapa A ou B passou a
  atribuir na nova leitura sai da decisão.
- **Confirmar o dia** grava o `LineDemandDaily` daquele dia, substituindo o anterior.
- Volume: ~75 mil validações por dia para as duas empresas. Nada disso é guardado por linha;
  `LineDemandDaily` fica com algumas centenas de linhas por dia.
- `CUVP_ID` é `NUMBER(20)`: vai como texto.
- A estabilidade do `idResumoViagem` entre atualizações do BI (pergunta 7 do README da Cittati) não
  bloqueia: com a chave natural guardada, o resultado do teste só decide qual das duas buscas é a
  principal.

---

## 5. Aplicar ao tipo de dia

Depois de revisar os dias, a pessoa escolhe os dias confirmados e o tipo de dia, com a mesma sugestão
de tipo de dia e o mesmo filtro de dias da revisão de ciclos (`suggestDayTypeCode()`, `DayFilter`). A
API faz a média por linha, sentido e hora e grava pelo `applyDemand` que já existe (merge só em
`metrics.demand[dayType]`).

**A média é pelo número de dias em que a linha rodou**, e não só pelos dias em que aquela hora teve
embarque. O `DemandImportModal` de hoje divide pela quantidade de arquivos que têm a faixa, o que infla
as horas fracas.

---

## 6. API e tela

| Endpoint | Faz |
|---|---|
| `POST /transit/demand-review/run` `{ operatorId, days[] }` | Concilia os dias (um por vez no servidor), cria ou atualiza o rascunho, devolve o resumo por dia |
| `GET /transit/demand-review/:id` | Resultado do dia: viagens por carro, blocos, sugestões e totais |
| `POST /transit/demand-review/:id/decisions` | Grava decisões (lote) |
| `POST /transit/demand-review/:id/confirm` | Grava o `LineDemandDaily` do dia |
| `POST /transit/demand-review/apply` `{ dayTypeCode, days[], operatorId }` | Média → `applyDemand` |

Tela, a partir da tela de linhas → **Revisar Demanda**:

1. Modal: empresa e dias, mais o status de cada dia (sem revisão, rascunho, confirmado). Qualquer dia
   pode ser escolhido: hoje, ou ontem antes da atualização do BI, saem incompletos, e o cuidado é de
   quem escolhe.
2. Resumo por dia: taxa de conciliação, divergências, pendências. Os dias sem pendência podem ser
   confirmados direto.
3. Revisão do dia (seção 3).
4. Aplicar ao tipo de dia (seção 5).

O `DemandImportModal` fica até a primeira aplicação real pelo fluxo novo, e depois sai.

---

## Etapas

| # | Etapa | Pronto quando |
|---|---|---|
| 0 | `ProdataDbService` + `ProdataValidationsSource`, `PRODATA_DB_*` no `.env.example`, leitura da Cittati com omitidas, extras e previstos | Um endpoint de diagnóstico devolve as validações e as viagens de um dia |
| 1 | Motor A/B + sem GPS + virada do dia, com testes | Para 2–3 dias reais, o resultado bate com o pax_consolidar nas mesmas fontes (diferença explicada pela regra "GPS ganha") |
| 2 | Etapa C + blocos | Os blocos de um dia real são poucos por carro |
| 3 | Modelos, `run` / `GET` / `decisions` / `confirm`, reprocessar | Reprocessar um dia mantém as decisões |
| 4 | Tela de revisão | Um dia real revisado do começo ao fim |
| 5 | Aplicar ao tipo de dia, saída do `DemandImportModal` | A demanda de um tipo de dia atualizada pelo fluxo novo |
| 6 | Documentação: `docs/architecture/transit/line-demand.md`, atualização de `docs/integrations/prodata/`, remoção deste plano | — |

---

## Implementação (2026-12-18)

| Peça | Onde |
|---|---|
| Modo do cliente Oracle compartilhado (thick quando há Instant Client, senão thin) | `apps/api/src/modules/integrations/oracle-client.ts`; o `GlobusDbService` passou a usar |
| Prodata | `modules/integrations/prodata/`: `ProdataDbService` (tenta de novo uma vez se a conexão cair: NJS-500/501 aconteceu duas vezes seguidas em 2026-12-18) e `ProdataValidationsSource` |
| Cittati | `CittatiTripsSource.demandTrips()`: todas as viagens, com previsto e realizado, em minutos do dia operacional |
| Motor | `modules/transit/demand-review/demand-review.calc.ts` + `.spec.ts` (`reconcile`, `applyDecisions`) |
| API | `modules/transit/demand-review/` (`/api/transit/demand-review`: `operators`, lista, `run`, `:id`, `:id/decisions`, `:id/confirm`, `apply`). Permissão: leitura / alteração de linha |
| Banco | `DemandReview`, `DemandReviewDecision`, `LineDemandDaily` (migração `demand_review`) |
| Tela | `apps/web/src/app/transit/transit-line/demand-review/`. Menu da tela de linhas: "Revisar Demanda" abre a página nova; o modal antigo ficou como "Importar demanda (arquivo)" |

**Mudanças em relação ao desenho**

- **Empresa:** uma tabela fixa no código (`demand-operators.ts`: Rápido = Prodata 22 = Cittati "Rápido
  Cuiabá Transporte Urbano"; Vpar = 23 = "VPAR Transportes e Serviços SPE"), não a filial do nyx. A
  revisão guarda a chave (`RAPIDO`, `VPAR`).
- **Resultado guardado:** `DemandReview.result` (JSON, ~600 KB por dia) guarda as contagens automáticas
  por linha, sentido e hora, as viagens do dia e os blocos com os embarques de cada um. A tela e a
  confirmação trabalham sobre ele, sem ler as fontes de novo; só o "Conciliar" lê.
- **Decisão por código de linha** (`lineCode`), resolvido para a linha do nyx na confirmação. Linha sem
  cadastro no nyx (E02 e E03 em 2026-12-17) fica fora e é avisada.
- **Pré-marcada:** confiança ≥ 70 (o `confiancaAutoSelecionavel` do pax_consolidar), ou omissão com
  motivo `#01`–`#04` no próprio carro. A regra de densidade do `omissoesComPax` não foi feita: o
  carro + horário + linha já dá 85 pontos.
- **Blocos:** além do intervalo de 10 min, um bloco também quebra quando a sugestão muda de viagem, para
  cada bloco ser uma decisão só. Dividir um bloco corta no maior intervalo; ao recarregar, o bloco é
  redividido conforme as decisões salvas.
- **Confirmar com pendências:** permitido; os embarques sem decisão ficam fora, e o aviso diz quantos.

**Carro trocado** (`swappedVehicles()` no motor). Um carro com embarques e sem viagem que os explique
fez as viagens de outro, que a Cittati mantém como omitidas no carro programado. Uma tabela (linha +
`posicao`, uma por turno: 02A, 02C…) é candidata quando o carro programado não embarcou ninguém *naquela
linha* durante as viagens omitidas (embarcando em outra linha, ele estava em outro lugar). Escolha
gulosa sobre todos os pares carro × tabela: ganha o par com mais embarques dentro das viagens omitidas,
se forem pelo menos 5 e pelo menos 60 % dos embarques que sobraram do carro naquela linha no horário da
tabela. Uma tabela vai para um carro só; um carro pode assumir várias, nunca duas ao mesmo tempo nem por
cima de uma viagem que ele de fato fez. A sugestão vem pré-marcada e a tela mostra "troca do <carro>".

**Rodada com dados reais (2026-12-17)**

| | Rápido | Vpar |
|---|---|---|
| Embarques do dia | 34.070 | 40.897 |
| Automático (A + B + sem GPS) | 64 % | 79 % |
| + blocos pré-marcados | 95 % | 98 % |
| Carro trocado | 7.606 embarques, 28 carros | 4.086 embarques, 21 carros |
| Blocos sem pré-marcação | 112 (1.603 embarques) | 61 (716 embarques) |
| Linha divergente | 202 | 808 |

Antes do carro trocado, a Rápido ficava em 75 % com 499 blocos sem pré-marcação: a 721 e a 380 tinham
manhãs e tardes inteiras omitidas na Cittati, rodadas por carros que não aparecem lá (2152, 2187, 2188).

---

## Evoluções (depois da primeira versão)

- **Completar viagens omitidas** com a demanda de um dia parecido (mesmo tipo de dia, mesma linha,
  sentido e horário). A demanda alimenta o planejamento, e dado completo importa mais que dado só
  observado. Os contadores por linha de omitidas e cortadas no resultado do dia (seção 2) já preparam
  isso.
- **Validar viagens cortadas** contra um dia parecido: a viagem cortada recebe os passageiros, mas não
  é 100 % confiável. Comparar o que ela carregou com a mesma viagem de outro dia mostra se a demanda
  ficou baixa.
- **Blocos por vales sem demanda** no lugar dos 10 min fixos (seção 3).

---

## Perguntas em aberto

1. **Estabilidade do `idResumoViagem`** da Cittati entre atualizações do BI (seção 4). Não bloqueia
   (a decisão guarda também a chave natural da viagem). Em teste:
   primeira leitura de 15/12 em 2026-12-18 (6.589 viagens, todas com id único; Rápido 1.095, Vpar
   1.599). Ler o mesmo dia de novo depois da atualização da madrugada de 19/12 e comparar os ids,
   incluindo se uma viagem corrigida no meio-tempo manteve o id.
2. **Carro trocado:** conferir na tela alguns casos detectados (a sugestão diz "troca do <carro>") antes
   de aceitar as pré-marcadas em lote. Se acertarem, a regra pode virar automática (etapa B'), sem
   passar pela revisão.