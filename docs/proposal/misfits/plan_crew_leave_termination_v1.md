# Plano — Afastamento sem data de retorno, desligamento e resumo do quadro

**Status: proposta. Nada foi implementado.**

**Produção existe:** as migrações precisam converter os dados que já estão lá (funcionários `ON_LEAVE`
e funcionários `TERMINATED` que ainda têm escala futura).

Convenções: comentários em snippets Prisma/TS em inglês; texto em pt-BR.

---

## Objetivo

1. Registrar afastamento sem data de retorno (INSS, por exemplo) como ocorrência do operador, e não pelo
   status do funcionário.
2. Desligar um funcionário por uma ação própria, que encerra o contrato e limpa tudo o que o operador
   tem daqui para frente, sem apagar o histórico.
3. Gerar, a partir do console de escala, um PDF curto para o RH: quadro atual × necessário, pendência de
   contratação e lista de operadores inativos ou afastados.

A ordem importa: as etapas 1 e 2 deixam os dados corretos, a 2b tira desligados e inativos da lista
de operadores e do CSV, e a etapa 3 só lê.

## Decisões

| Tema | Decisão |
|---|---|
| Fonte do afastamento | `CrewOccurrence` (tipo com `effect = ABSENCE`). `Employee.status` deixa de representar afastamento |
| Afastamento sem data de retorno | `CrewOccurrence.endDate` passa a ser opcional. `null` = "sem previsão" |
| Quem pode ficar sem data de fim | Só tipos marcados com `allowOpenEnd` no `CrewAbsenceType` |
| Tipo do INSS | Novo `CrewAbsenceType` "Afastamento INSS", criado pela migração, sem `systemKey` |
| `ON_LEAVE` | Sai do enum `EmployeeStatus`. Os registros atuais são convertidos na migração |
| `INACTIVE` | Fica: parado por decisão administrativa, sem ligação com o transit |
| Desligar | Ação própria com prévia do impacto. `TERMINATED` sai do select de status |
| Apagar o operador | Não. Só é permitido quando ele não tem nenhum histórico (cadastro feito por engano) |
| Situação do operador na lista | Campo calculado na consulta (`Employee.status` + ocorrência vigente), sem coluna nova. Filtro com padrão "Ativo" |
| Regra de "afastado" | Uma só, compartilhada entre a lista de operadores e o console |
| CSV das listas | Passa a respeitar os filtros, a busca e a ordenação da tela (vale para todas as listas genéricas) |
| Formato do resumo | PDF gerado no navegador com `@react-pdf/renderer` |

## Fora deste plano

- Afastamento de quem não é operador (mecânico, administrativo): continua sem registro próprio. Na
  conversão, quem estiver `ON_LEAVE` sem perfil de operador vira `INACTIVE`.
- Cálculo de rescisão: o desligamento mostra o saldo do banco de horas, mas não calcula nem zera nada.
- Readmissão: segue o fluxo atual (novo contrato e status `ACTIVE`).

---

## 1. Situação atual

Hoje um afastamento pode ser registrado em dois lugares que não se falam:

| | `Employee.status = ON_LEAVE` | `CrewOccurrence` (ausência longa) |
|---|---|---|
| Período | não tem | `startDate` / `endDate` (obrigatório) |
| Motivo | não tem | `absenceType.name` |
| Volta sozinho ao quadro | não, alguém precisa mudar o status | sim, quando passa o `endDate` |
| No console | some de tudo (o console só carrega `ACTIVE`) | aparece em "Afastados (fora do quadro)" |
| Na escala | some | o gerador respeita o período |

O console considera o operador afastado quando ele tem uma ocorrência `APPROVED` vigente, de tipo com
`effect = ABSENCE`, que não seja férias e que termine depois de `awayMinDays` (15 dias por padrão)
(`console.input.ts`, cálculo de `away`).

Afastamentos do INSS não têm data de retorno conhecida, por isso não cabem na ocorrência como ela é
hoje. Usar `INACTIVE` para eles faria o operador sumir do console sem motivo nem data de início, e o
inativo passaria a significar duas coisas.

Sobre o desligamento: o status `TERMINATED` já tira o operador do console, do gerador, do solver, do
banco de horas e do portal (todos filtram por `ACTIVE`). O que falta é limpar o que olha para frente:
escalas futuras, turno vigente, carro fixo, férias agendadas e a cobertura de férias de outros.

Apagar o `CrewMember` não é uma opção, porque todas as tabelas filhas estão com `onDelete: Cascade`.
A exclusão levaria junto, sem aviso:

- `RosterEntry`: o histórico das escalas publicadas;
- `HourBankEntry` / `HourBankLot`: o banco de horas, que entra na rescisão;
- `CrewTimesheetDay`: o ponto;
- `CrewOccurrence`: o histórico de férias e afastamentos. As férias que ele cobria como ferista ficam
  sem ninguém (`coverCrewMemberId` é `SetNull`).

---

## 2. Etapa 1 — Afastamento sem data de retorno

### 2.1 Modelo

```prisma
model CrewAbsenceType {
  // ...
  // may be entered with no end date ("sem previsão") — afastamento INSS, licenças longas
  allowOpenEnd Boolean @default(false)
}

model CrewOccurrence {
  // ...
  // inclusive; null = no expected return (only for types with allowOpenEnd)
  endDate DateTime? @db.Date
}

enum EmployeeStatus {
  ACTIVE
  INACTIVE
  TERMINATED
}
```

### 2.2 O tipo "Afastamento INSS"

Sim, é preciso um tipo para ele: a ocorrência guarda o motivo pelo tipo, e o resumo do RH mostra esse
nome.

- **Sem `systemKey`.** O código não precisa reconhecer o INSS. O que importa para o sistema é o
  `allowOpenEnd`. Assim o usuário pode criar outros tipos sem data de fim pelo cadastro (licença não
  remunerada, por exemplo) sem mexer em código.
- **Criado pela migração, não pelo seed.** O seed não roda em produção, e a conversão dos funcionários
  `ON_LEAVE` (2.3) precisa do tipo já existente. É o mesmo padrão dos tipos de sistema (Folga semanal,
  Folga compensada e Férias), que foram inseridos pela migração inicial.
- Antes de rodar em produção, confirmar que o código escolhido (sugestão: `AI`) não está em uso em
  `transit_crew_absence_types`.

### 2.3 Migração

Uma migração só, nesta ordem:

1. `ALTER` em `transit_crew_absence_types`: adiciona `allowOpenEnd`.
2. `INSERT` do tipo "Afastamento INSS" (`effect = ABSENCE`, `allowOpenEnd = true`,
   `requestable = false`).
3. `ALTER` em `transit_crew_occurrences`: `endDate` deixa de ser `NOT NULL`. Os dados atuais continuam
   válidos.
4. Conversão dos funcionários `ON_LEAVE`:
   - com perfil de operador: cria uma ocorrência `ABSENCE` / `APPROVED` / origem `STAFF` com o novo
     tipo, `startDate` = data da migração, `endDate = null`, `notes` = "Convertido do status Afastado";
     o funcionário volta para `ACTIVE`;
   - sem perfil de operador: vira `INACTIVE`.
5. Remove `ON_LEAVE` do enum (recriar o tipo no Postgres, como o Prisma gera).

Antes da migração, listar em produção quem está `ON_LEAVE` (só leitura) para conferir a conversão.

### 2.4 Código que lê `endDate`

Todos os pontos abaixo passam a tratar `null` como "sem fim". Nas consultas de sobreposição,
`endDate: { gte: x }` vira `OR: [{ endDate: null }, { endDate: { gte: x } }]`. Nos cálculos que
recortam o período pela janela, `null` vale "até o fim da janela".

| Arquivo | Uso |
|---|---|
| `apps/api/src/modules/transit/console/console.input.ts` | `away` (`null` conta como afastado) |
| `apps/api/src/modules/transit/crew/crew-member/crew-occurrence.service.ts` | validação, sobreposição, `allowOpenEnd` |
| `apps/api/src/modules/transit/crew/vacation/vacation.service.ts` | sobreposição com férias |
| `apps/api/src/modules/transit/crew/vacation/vacation-release.service.ts` | liberação de férias |
| `apps/api/src/modules/transit/daily/daily-checks.ts` | `CREW_ABSENT` |
| `apps/api/src/modules/transit/daily/daily-operation.service.ts` | ausências do dia |
| `apps/api/src/modules/transit/daily/roster/roster-board.service.ts` | quadro da escala |
| `apps/api/src/modules/transit/daily/roster/roster-generator.input.ts` | disponibilidade no gerador |
| `apps/api/src/modules/transit/hour-bank/timesheet-import.service.ts` | férias no período do ponto |
| `apps/api/src/modules/transit/portal/portal.service.ts` | ocorrências no portal |
| `packages/schemas/transit/crew-member.schema.ts` | `endDate` opcional |
| `packages/schemas/transit/vacation.schema.ts` | férias continuam com fim obrigatório |
| `apps/web/src/app/transit/crew-occurrence/page.tsx` | campo "Sem previsão de retorno" (só com `allowOpenEnd`) |
| `apps/web/src/app/transit/vacation/page.tsx` | exibição |
| `apps/web/src/app/portal/sections.tsx` | exibição |

Regras:

- Sem `endDate` só com tipo `allowOpenEnd` e `kind = ABSENCE`. Pedidos pelo portal sempre têm fim.
- Encerrar o afastamento = preencher o `endDate`. O operador volta ao quadro sozinho a partir do dia
  seguinte.
- No console: "Afastamento INSS — sem previsão".
- `packages/schemas/hr/employee.schema.ts`: tirar `ON_LEAVE` do enum e dos exemplos.

---

## 3. Etapa 2 — Desligamento

### 3.1 Fluxo

Botão **Desligar** na página do funcionário (`apps/web/src/app/hr/employee/[id]/page.tsx`), visível
para quem não está `TERMINATED`. Abre um modal com:

- data do desligamento (obrigatória) e observação;
- prévia do impacto, calculada pelo backend: escalas futuras, férias ou ausências agendadas, férias de
  outros que ele cobre como ferista, solicitações abertas, carro fixo e saldo do banco de horas.

O select de status deixa de oferecer `TERMINATED`.

### 3.2 Endpoints

| Rota | Função |
|---|---|
| `GET /hr/employee/:id/termination-preview?date=` | Impacto, sem gravar nada |
| `POST /hr/employee/:id/terminate` | `{ date, notes? }` — aplica tudo numa transação |

O `EmployeeService` (RH) chama um serviço do transit (`CrewMemberService.terminate(tx, crewMemberId,
date)`), em vez de escrever direto nas tabelas do transit. Quando não há perfil de operador, só a parte
do RH roda.

### 3.3 O que a ação faz

| Item | Ação |
|---|---|
| Funcionário | `status = TERMINATED`, `terminationDate = date` |
| Contrato aberto | `endDate = date`, `status = TERMINATED` |
| Turno vigente (`CrewMemberShift`) | fecha com `validTo = date`; vínculos que começariam depois são apagados |
| Carro fixo | `preferredVehicleId = null` |
| Escalas futuras (`RosterEntry` com data > `date`) | removidas. Dias publicados recebem a pendência normal de tabela sem operador |
| Ocorrências dele depois da data | futuras: `CANCELLED`; em curso: `endDate = date` |
| Férias que ele cobre como ferista | `coverCrewMemberId = null` e um alerta de férias sem ferista |
| Solicitações abertas (`CrewChangeRequest`) | canceladas |
| Acesso ao portal | revogado (incrementa `tokenVersion`) |
| Banco de horas, ponto, histórico | intocados. O saldo aparece na prévia como informação para a rescisão |

**Exclusão do operador:** o `DELETE` do `CrewMember` passa a recusar quando existe qualquer
`RosterEntry`, ocorrência, lançamento de banco de horas ou dia de ponto. Sem histórico, a exclusão
continua permitida.

### 3.4 Dados existentes

Script único (`apps/api/prisma/`, no padrão dos scripts de lá) que aplica a mesma limpeza a quem já
está `TERMINATED`, usando `terminationDate` (ou a data do script, se estiver vazia). Rodar primeiro em
modo de leitura para listar o impacto.

---

## 4. Etapa 2b — Situação na lista de operadores e CSV

### 4.1 Problema

A lista de operadores (`/transit/crew-member`) mostra todos os cadastros, inclusive desligados e
inativos, e o CSV sai com todos eles. Desligar pela ação da etapa 2 não muda isso, porque o
`CrewMember` continua existindo.

Além disso, o CSV das listas genéricas ignora os filtros da tela: o botão de exportar
(`apps/web/src/app/[domain]/[resource]/page.tsx`, `handleDownloadCsv`) busca
`page=1&pageSize=9999` sem filtros, porque eles ficam só no estado interno do `AutoList`. Isso já
acontece hoje na lista de funcionários: ela filtra `ACTIVE` por padrão, mas o CSV traz todos.

### 4.2 Campo `status` calculado

Sem coluna nova. A situação é derivada do status do funcionário e da ocorrência vigente, como já é
feito com `code` e `fullName`:

| Valor | Rótulo | Regra |
|---|---|---|
| `ACTIVE` | Ativo | funcionário `ACTIVE` e não afastado. Férias e ausências curtas continuam ativas (contam no quadro) |
| `AWAY` | Afastado | funcionário `ACTIVE` com afastamento vigente, pela mesma regra do console |
| `INACTIVE` | Inativo | funcionário `INACTIVE` |
| `TERMINATED` | Desligado | funcionário `TERMINATED` |

**Regra de afastado** (hoje só no console, em `console.input.ts`): ocorrência `ABSENCE` /
`APPROVED`, vigente hoje, de tipo com `effect = ABSENCE` que não seja férias, terminando depois de
`awayMinDays` ou sem data de fim. Essa regra vai para um único lugar (sugestão:
`apps/api/src/modules/transit/crew/crew-status.ts`), que devolve o `where` do Prisma. O console e a
lista usam o mesmo código, então os dois nunca discordam.

Consequência da regra: um afastamento longo entra como "Ativo" nos últimos `awayMinDays` dias antes
do retorno previsto, como já acontece no console. Afastamento sem data de fim fica "Afastado" até
alguém preencher o retorno.

### 4.3 Filtro

O filtro é traduzido em `where` no `buildFilterWhere` do `CrewMemberService`, igual ao de
`f_code` / `f_fullName`. A paginação continua no banco:

- `ACTIVE`: `employee.status = ACTIVE` e `occurrences: { none: <afastado> }`
- `AWAY`: `employee.status = ACTIVE` e `occurrences: { some: <afastado> }`
- `INACTIVE` / `TERMINATED`: só `employee.status`

O valor de cada linha é preenchido em `withComputed` (uma consulta a mais pelas ocorrências da
página).

Em `packages/schemas/transit/crew-member.schema.ts`:

```ts
// derived from the Employee's status and the current absence — see crew-status.ts
status: z.enum(['ACTIVE', 'AWAY', 'INACTIVE', 'TERMINATED']).optional().meta({
  label: 'Situação', widget: 'select', listVisibility: 'visible', showInForm: false,
  sortable: false, computed: true, filter: true,
  optionLabels: { ACTIVE: 'Ativo', AWAY: 'Afastado', INACTIVE: 'Inativo', TERMINATED: 'Desligado' },
}),
```

E no `withMeta`: `defaultFilters: { status: 'ACTIVE' }`.

### 4.4 CSV respeitando a tela

O `AutoList` passa a informar à página os filtros, a busca e a ordenação ativos (callback ou estado
levantado para a página), e `handleDownloadCsv` envia os mesmos parâmetros. A correção é genérica:
vale para todas as listas, inclusive a de funcionários.

### 4.5 Seleção de operador em outras telas

Os combobox que escolhem operador (ferista, troca na escala, etc.) usam a mesma rota e hoje também
listam desligados. Na primeira versão, os que escolhem alguém para trabalhar passam
`f_status=ACTIVE`. Os de consulta histórica continuam sem filtro.

---

## 5. Etapa 3 — Resumo do quadro em PDF

### 5.1 Onde

Ícone de download no card "Falta/Sobra no quadro" do `KpiStrip`
(`apps/web/src/app/transit/console/sections.tsx`), logo abaixo do selo "necessário". Gera o PDF da
filial, da função e da janela que estão na tela.

### 5.2 Biblioteca: `@react-pdf/renderer`

| Opção | Por que sim / não |
|---|---|
| **`@react-pdf/renderer`** (escolhida) | É a lib de PDF mais usada no ecossistema React. Os componentes são declarativos (`Document`, `Page`, `View`, `Text`), no mesmo estilo dos componentes feitos à mão no projeto. Roda no navegador, onde o `snapshot` do console já está, então não precisa de endpoint de PDF nem de dependência no NestJS. Gera texto vetorial e selecionável. Suporta React 19 (v4) |
| `pdfmake` | Bom, mas o documento é um JSON grande, sem componentes, e fica fora do estilo do projeto |
| `pdfkit` (no NestJS) | API de baixo nível (posicionar cada linha). Obrigaria a montar o `snapshot` de novo no servidor |
| Puppeteer / Playwright | Imprime HTML com Tailwind, mas exige Chromium no servidor de produção. Pesado para uma página |
| `html-to-image` (PNG) | Simples, mas a imagem perde nitidez e é pior para anexar e imprimir |

Cuidados:

- Importar só no clique, com `import()` dinâmico: a lib é grande e não deve entrar no bundle do
  console.
- O estilo é próprio da lib (objeto, sem Tailwind). Usar Helvetica, a fonte padrão, para não embutir
  arquivo de fonte.
- O componente do PDF fica em `apps/web/src/app/transit/console/report/`.

### 5.3 Conteúdo (uma página A4)

1. **Cabeçalho:** empresa/filial, função, data de geração, janela analisada.
2. **Quadro:** atual, necessário (operacional + reserva de férias), saldo. Banco de horas em linha à
   parte, como o console mostra.
3. **Pendência de contratação:** `max(0, −balance)`, com a divisão por turno (`sizing.shifts`), para o
   RH saber para qual horário contratar.
4. **Afastados:** operador, motivo, desde quando e retorno previsto ou "sem previsão". Fonte:
   `crewData.away`. Precisa incluir a data de início da ocorrência, que o `snapshot` não tem hoje.
5. **Inativos:** funcionários `INACTIVE` com perfil de operador da função na filial. O console não
   carrega esses hoje (filtra `ACTIVE`): incluir no `snapshot` uma lista `crewData.inactive` com
   código, nome e data da última alteração.

Desligados não entram.

### 5.4 Em aberto

- Incluir ou não os operadores "fora do gerador" (`isRosterable = false`), que também ficam fora do
  quadro.
- Uma função por PDF (como o console) ou todas as funções num documento só.

---

## 6. Ordem de entrega

| Etapa | Entrega | Depende de |
|---|---|---|
| 1 | `endDate` opcional, `allowOpenEnd`, tipo INSS, conversão do `ON_LEAVE` | — |
| 2 | Ação de desligamento, bloqueio do `DELETE`, script para os já desligados | — |
| 2b | Situação calculada e filtro na lista de operadores; CSV respeitando os filtros | 1 (afastado sem previsão) |
| 3 | PDF do resumo do quadro | 1 (afastado sem previsão), 2 (dados limpos) |
