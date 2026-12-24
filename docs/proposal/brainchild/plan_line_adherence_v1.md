# Plano — Aderência (oferta × demanda por linha)

**Status: etapas 0 a 3 implementadas** (com a revisão da passagem para a meta e da tela). Falta a etapa 4 (opcional) e, ao fechar, a documentação de
arquitetura.

Convenções: comentários em snippets TS em inglês; texto em pt-BR; horas decimais nas faixas, como no
`goal-analysis`. Este plano é removido após a implementação: o código não o referencia.

---

## Objetivo

Para o plano em foco, listar as linhas cuja oferta está acima da demanda, da maior para a menor sobra,
e levar as escolhidas direto ao Planejar por meta para o ajuste.

A análise mede só **oferta × demanda**: quanto a faixa oferece e quanto precisa. Carros e km
liberáveis são **consequência**, o que se ganharia ajustando a linha. Aparecem como colunas, não como
critério da medição.

## Decisões

| Tema | Decisão |
|---|---|
| Nome | **Aderência** (tooltip e subtítulo: "Aderência à demanda"), ícone `Scale` |
| Escopo | Só o plano em foco (o tipo de dia dele). Sem visão de rede na v1 |
| Relação com a meta | Recurso próprio, mesmo motor (`goal-analysis`). A meta continua sendo onde o ajuste é feito |
| Status do plano | A tela abre em qualquer status. **Ajustar** só em `DRAFT` |
| Medição | Sobra por faixa = oferta atual − oferta necessária pela demanda, em veículo-hora |
| Referência do necessário | **Intensidade** escolhida na tela: Leve (80% pico / 60% fora), Moderada (85% / 70%, padrão), Intensa (90% / 80%) |
| Picos | Padrão 5h–8h e 15h–19h; ajustáveis por tipo de dia no botão **Picos** da topbar (modal), guardados no navegador (`localStorage`), não no servidor — o sábado tem só o pico da manhã |
| Medição da oferta | Pela **frequência real** do plano (ciclo × partidas ÷ minutos, fracionária), a mesma do resumo por hora da meta. A proposta é em carros inteiros; uma proposta que tira menos de 0,3 carro da frequência real é descartada |
| Faixas na meta | O Ajustar envia os limites de faixa da Aderência (`splits` da meta), e as faixas das duas telas ficam iguais |
| Faixa | A janela de frequência (mesma frota e ciclo), como na meta. Sem medir por hora na v1 |
| Sentido | O mais carregado de cada hora da faixa (ida de manhã, volta à tarde saem naturalmente) |
| Empresas | Filtro múltiplo, como o `branchIds` da meta |
| Linha base e variantes | Opção na tela, **ligada por padrão**: a família cadastrada (`parentLineId`) é analisada em conjunto (seção 2.1). Sem inferir tronco pelas paradas |
| Detalhe | Cada linha da lista expande para o ajuste proposto faixa a faixa e, na família, linha a linha |
| Ordenação | `sobra × peso da confiança` |
| Linhas pequenas | Rebaixadas pela confiança (porte é um dos fatores), nunca excluídas |
| Demanda emprestada | Linha sem demanda no dia do plano (férias → Útil) usa a do dia base, com badge e rebaixamento. Vale mesmo quando a linha tem janelas próprias no dia, diferente da meta, que só lê o dia base quando a linha não tem dado nenhum próprio |
| Textos | Sem frases descritivas. Badge de confiança; no tooltip só os fatores (`aprov. 25% · 1 carro`) |
| Limites e pesos | Constantes no módulo puro. Sem `settings-planning` por enquanto |
| Persistência | Nenhuma. Calculado sob demanda, sem migração |
| Linhas sem demanda | Sem badge, no fim da lista |

## Fora deste plano

- Visão de rede (vários planos e tipos de dia juntos).
- Idade e origem da demanda na confiança: depende de registrar os metadados da medição no JSON da
  demanda (item do `TODO.md`).
- Tronco entre linhas sem relação de família (`GoalTrunk`, paradas em comum): hoje não dá para
  separar com confiança a demanda própria da linha da demanda do trecho compartilhado.
- Lista de falta de oferta (linhas subdimensionadas). O cálculo já sai de graça, então fica como etapa
  opcional (etapa 4), não na v1.

---

## 1. O que já existe

| Recurso | Onde | Uso aqui |
|---|---|---|
| Faixas da linha (ciclo, partidas, frota, demanda de pico) | `buildGoalContext` em `goal-analysis.ts` | Base da medição |
| Cortes de faixa em horas fixas | parâmetro `splits` do `buildGoalContext` | Nenhuma faixa atravessa o limite do pico |
| Ocupação da faixa com N carros | `bandOccupancy` | Oferta necessária e ocupação atual |
| Intervalo com N carros | `bandHeadway`, `integerHeadwayCycle` | Limite do corte possível |
| Custo e tier do corte | `cutCost` (tier 1 = dentro da ocupação ideal) | Ganho possível |
| Linha base e variantes | `TransitLine.parentLineId` (sem cadeias: variante não tem variante) | Família analisada em conjunto |
| Alertas da linha | `GoalLineAlert` (`NO_DEMAND`, `IRREGULAR`, `DRIFTED`, `LOCKED`…) | Fator de qualidade da confiança |
| Critérios | `settings-planning`: `demandMatch` (teto 130%), `maxGap` (teto 180') | Limite de ocupação e de intervalo do corte |
| Montagem do contexto a partir do plano | `VehiclePlanGoalService.loadContext` (privado) | Reaproveitado pela API nova |
| Demanda por tipo de dia com fallback | `lineDemandFor` (`fromFallback`) | Badge e fator de qualidade |
| Filtro de empresas | `GET :id/goal/options` (`branches`) e o seletor da página da meta | Mesmo filtro aqui |

## 2. Medição

Faixas do `buildGoalContext` com `splits = [5, 8, 15, 19]`, para que nenhuma faixa atravesse o limite
do pico. A ocupação de referência de cada faixa vem dela estar dentro ou fora do pico.

Os picos daqui (5h–8h, 15h–19h) **não são** os `GOAL_PEAK_HOURS` da meta (5h30–8h, 15h30–18h), que
espelham a pontuação do plano. Ficam como constante própria do módulo.

Para cada faixa:

- **Oferta atual:** `band.fleet` carros.
- **Oferta necessária:** a frota contínua (não arredondada) que leva a ocupação da hora mais
  carregada da faixa, no sentido mais carregado dessa hora, a 90% (pico) ou 80% (fora do pico). Fica
  contínua de propósito: uma sobra de 0,6 carro precisa aparecer, mesmo que não dê para cortar.
- **Sobra da faixa:** `max(0, atual − necessária) × horas da faixa` (veículo-hora).
- **Sobra da linha:** soma das faixas. É a medição pura e a base da ordenação.

```ts
// one band of one line, as measured
interface AdherenceBand {
  from: number; to: number
  fleet: number           // the plan's
  neededFleet: number     // continuous, the band's demand at its reference occupancy
  occupancy: number | null
  slackVehHours: number   // max(0, fleet - neededFleet) × band hours
  cutFleet: number        // fleet after the possible cuts (section 3)
}
```

### 2.1 Linha base e variantes

Com a opção ligada, a linha base e as variantes do plano (`parentLineId`) formam uma unidade:

- **Faixas:** os limites de faixa de todas as linhas da família juntos, além dos `splits` do pico.
  Assim, em cada faixa, cada linha tem uma frota só.
- **Oferta:** soma das frotas das linhas na faixa.
- **Demanda:** soma das demandas das linhas **por hora e por sentido**; o sentido mais carregado de cada
  hora vem dessa soma. Somar sem respeitar o sentido misturaria a ida de uma com a volta da outra.
- **Necessária e sobra:** sobre as somas, como na seção 2.
- **Empresas:** a família entra se alguma das linhas é de uma empresa do filtro; conta só a frota das
  linhas dessas empresas (uma linha com viagens de mais de uma empresa entra inteira).
- **Variante sem demanda ou sem oferta medida:** fica de fora da família e aparece sozinha. Sem demanda,
  somá-la aumentaria a oferta sem os passageiros; sem faixa que o ciclo meça (`NO_CYCLE`), somaria os
  passageiros sem os ônibus.
- **Alertas:** a família recebe os alertas de todas as linhas. Uma variante `ONE_WAY` deixa a família em
  Baixa (caso da 308 + 308B no plano Útil).
- **Ocupação:** demanda somada ÷ soma dos lugares/hora de cada linha (frota, ciclo, capacidade e
  renovação de cada uma). Na linha isolada é a mesma conta do `bandOccupancy` da meta.

Com a opção desligada, cada linha é uma unidade, como uma linha sem variantes.

## 3. Ganho possível (consequência)

Para cada faixa, simular cortes de 1 carro enquanto a ocupação depois do corte ficar dentro da
referência (90% / 80%), o intervalo dentro do `idealMax` do `maxGap` (60′; o teto de 180′ deixava a
madrugada e a noite com 1 carro) e com pelo menos 1 carro por linha.
Não há alvo: a unidade corta tudo o que pode.

Na família, cada corte sai da linha com mais carros na faixa (empate: a linha base). A variante, que
costuma ter poucos carros, só perde carro quando a base já está no mesmo tamanho. A distribuição é só a
proposta mostrada no detalhe; o ajuste final é feito na meta.

Saídas por linha:

- **Ganho possível:** `Σ (fleet − cutFleet) × horas` (veículo-hora).
- **Aproveitamento:** ganho possível ÷ sobra. Mostra quanto da sobra vira corte real.
- **Carros liberáveis:** redução da frota de pico da linha (só os cortes na faixa que define o pico).
- **Km/dia liberável:** partidas removidas × `roundKm`.

## 4. Confiança

O pior de dois fatores; uma linha com sobra mas sem nenhum corte possível é Baixa.

| Fator | Alta | Média | Baixa |
|---|---|---|---|
| Porte (frota de pico arredondada) | ≥ 3 carros | 2 carros | 1 carro |
| Qualidade do dado | sem ocorrências | 1 ocorrência: `ASYMMETRIC`, `DRIFTED`, `NO_CYCLE` ou demanda emprestada | 2 ou mais, ou `LOCKED` / `BUNDLED` / `ONE_WAY` |

- O aproveitamento (ganho ÷ sobra) é mostrado, não pesa: mede a perda por carros inteiros, não dúvida
  sobre o dado.
- `IRREGULAR` (frota dos blocos diferente da frequência) é só badge: diz respeito a como a meta regenera a
  linha.
- A sobra exclui o piso de serviço (1 carro e o intervalo máximo de 60′ por linha): oferta até ele é
  serviço. Uma linha de 1 carro fica sem sobra.
- Sem sobra ou `NO_DEMAND`: sem badge. Peso na ordenação: Alta 1,0 · Média 0,7 · Baixa 0,4.
- A intensidade também limita o corte por faixa: Leve até ⅓ da frequência real, Moderada até metade,
  Intensa sem limite.

## 5. Tela

Rota `/transit/vehicle-plan/[id]/adherence`. A entrada fica no overflow do plano, logo antes de
**Planejar por meta** (Aderência › Planejar por meta), com ícone `Scale`, habilitada em qualquer status.

Barra de filtros: **Empresas** (múltiplo) e **Analisar linha base e variantes em conjunto** (ligada).

Cada linha da lista ocupa duas alturas:

1. Seleção, expandir, código (ou `308 + 308B` na família), nome e empresa, badge de confiança, badges de
   alerta e de demanda emprestada; à direita, a sobra em destaque.
2. Frota pico, ocupação pico / entrepico, carros liberáveis, km/dia liberável e a curva.

**Expandido:** tabela do ajuste proposto, uma linha por faixa (e, na família, por linha dentro da
faixa): faixa (com marca de pico), frota, necessária, ocupação / referência, corte, frota proposta e
intervalo atual → proposto. Faixas com corte ficam destacadas. É só leitura: serve para conferir a
proposta antes de levar à meta.

- **Curva:** por meia hora, oferta (linha) contra a necessária (área), sobra destacada entre as duas,
  picos sombreados e marcas de hora.
- **Seleção** de linhas (checkbox) e ação de topbar **Ajustar** (seção 6).
- **Atalhos:** a página não edita nada, então só `alt+v` (voltar ao plano). `alt+g` e `alt+l` não se
  aplicam.
- `Scale` ainda não está em `lib/icons.ts`: importar e registrar no map `Icons`.


## 6. Passagem para a meta

**Ajustar** (só em `DRAFT`) leva à meta os **cortes da Aderência, faixa a faixa**, não só um alvo. Um
alvo só ("reduzir 1 carro") fazia a meta cortar o mínimo no pico do plano, e a proposta se perdia.

- Os cortes vão pelo `sessionStorage` (`adherenceCutsStorageKey`), longos demais para a URL. A URL leva
  `?cuts=adherence&lines=&branches=&maxHeadway=` e um `kind`/`amount` provisório.
- A meta analisa ao chegar e troca a própria sugestão pelos cortes (`mapAdherenceCuts`): cada faixa da
  meta recebe o menor corte das faixas da Aderência dentro dela. A Aderência também corta nos limites de
  pico da meta (5h30, 8h, 15h30, 18h), então cada faixa sua cabe inteira numa faixa da meta.
- A meta vira o que os cortes alcançam: `FLEET_REDUCE` com os carros que saem do pico do plano, se o
  pico cai; senão `KM_REDUCE` com a % de km (arredondada para baixo no passo de 0,5 do form).
- Um aviso na meta diz que os cortes vieram da Aderência; analisar de novo troca pela sugestão da meta.

---

## Etapas

**Etapa 0 — cálculo puro.** `packages/schemas/transit/goal/adherence-analysis.ts`:
`analyzeAdherence(context, criteria, options) → AdherenceLine[]`, com as seções 2, 3 e 4. Reaproveita
`bandOccupancy`, `bandHeadway` e `integerHeadwayCycle` sem alterar o comportamento da meta. Testes com
contextos montados à mão, cobrindo: sobra sem corte possível, linha de 1 carro, `NO_DEMAND`, demanda
emprestada, faixa abaixo do necessário (sobra 0), referência 90% / 80% nos dois lados do pico,
família (faixas alinhadas, soma por sentido, corte na linha com mais carros, 1 carro por linha).

**Etapa 1 — API. Feita.** `GET /transit/vehicle-plan/:id/adherence?branches=<id>,<id>&families=false`
(ambos opcionais; `families` ligado por padrão), com a permissão de leitura do plano. `GoalContextLoader`
(em `goal/`) substitui o `loadContext` privado da meta e traz também `baseCode` e `parentOf`. A resposta:
`options` (plano, linhas com nome e empresas, empresas do escopo: o mesmo `options()` da meta),
`reference` (picos, 90/80), a consulta aplicada, `units` e `dayTypeNames` (nome do dia da demanda
emprestada).

**Etapa 2 — tela. Feita.** `app/transit/vehicle-plan/[id]/adherence/page.tsx`: lista em duas alturas,
detalhe expandido, filtros, badge e tooltip, curva, seção "Sem dados de demanda", entrada no overflow do
plano (desabilitada com alterações pendentes, porque a análise lê o plano salvo), ícone `Scale`. Seleção
e Ajustar ficam para a etapa 3.

**Etapa 3 — passagem para a meta. Feita.** Seleção (só em rascunho e em linhas com ganho), ação
Ajustar na topbar e a página da meta lendo `?kind=&amount=&lines=&branches=&maxHeadway=`, com janela de
km o dia todo e análise automática ao chegar.

**Etapa 4 (opcional) — falta de oferta.** Filtro Excesso / Falta na mesma tela. A falta é
`necessária − atual`, e a passagem usa `FLEET_INCREASE`.

Ao terminar: `docs/architecture/transit/adherence.md` e remover este plano.
