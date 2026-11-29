# Plano — Revisão contratual em lote

**Status: plano fechado, nada implementado** (posição de 2026-11-28).

**Com produção:** o banco local vira o de produção, então já existem contratos reais (394 ativos).
A migração deste plano só adiciona colunas e tabelas nulas/novas e não reescreve contratos.

Convenções: comentários em snippets Prisma/TS em inglês; texto em pt-BR.

---

## Objetivo

Aplicar uma mesma revisão a muitos contratos de uma vez: data-base (reajuste salarial), mudança de
jornada (o caso que motivou o plano é o fim da 6x2, em que a jornada vai para 8h24 com 42h em 5 dias),
troca de cargo. Hoje isso só é possível contrato a contrato.

## Decisões

| Tema | Decisão |
|---|---|
| Como uma revisão é gravada | **Contrato novo** com data de início = vigência, fechando o anterior. É o modelo atual: cada revisão de cargo, salário ou jornada vira um contrato. Não haverá uma tabela separada de condições do contrato |
| Rastreabilidade | `Contract.revisionBatchId`: diferencia o contrato fechado por revisão do encerrado de verdade (os dois ficam `EXPIRED`) e permite estornar o lote |
| Vigência futura | Permitida. Os efeitos antes da vigência estão na seção "Vigência futura" e são aceitos |
| Leitura por data | Os consumidores devem ler o contrato vigente na data, não "o ACTIVE mais recente". É uma etapa própria (etapa 3), fora do lote |
| `CrewMember.weeklyHours` | Era uma cópia do contrato (393 de 394 com 42h). **Limpo em 2026-11-28** (todos `null`): o contrato é a fonte. O campo fica só para exceções raras. Avaliar remover de vez |
| Custo de pessoal (`transit.crewCost`) | Fora do lote: é só para simulação de custo e continua ajustado à mão |
| Banco de horas | Não é preocupação: ainda não é controlado no sistema, e a lei obriga a quitar os saldos antes de uma mudança de carga horária |

## Modelo

```prisma
// A batch of contract revisions applied together (data-base, journey change, job title change).
model ContractRevisionBatch {
  id            String   @id @default(uuid())
  name          String
  // new contracts start on this date; the previous ones end the day before
  effectiveDate DateTime @db.Date
  // DRAFT → APPLIED → REVERTED
  status        ContractRevisionBatchStatus @default(DRAFT)
  // who is in: { branchIds?, jobTitleIds?, contractTypes?, employeeIds? }
  scope         Json
  // what changes: { salary?: { mode: 'PERCENT' | 'VALUE' | 'FLOOR', value }, weeklyHours?,
  //                 workDaysPerWeek?, jobTitleId? }
  operations    Json
  notes         String?
  appliedAt     DateTime?
  appliedById   String?
  revertedAt    DateTime?
  revertedById  String?
  createdAt     DateTime @default(now())
  updatedAt     DateTime @updatedAt

  contracts Contract[]

  @@map("contract_revision_batches")
}

model Contract {
  // ...
  // set when the contract was created by a revision batch — null for contracts made by hand
  revisionBatchId String?
  revisionBatch   ContractRevisionBatch? @relation(fields: [revisionBatchId], references: [id])
}
```

Não usar `onDelete: Cascade` no `revisionBatch`: apagar o lote não pode apagar contratos. O estorno é
explícito (ver abaixo).

## Fluxo

1. **Rascunho**: nome, vigência, escopo, operações. Pode ser editado à vontade.
2. **Prévia**: tabela por funcionário com o contrato vigente na data e o resultado, "antes → depois"
   em cada campo alterado. Lista também os excluídos com o motivo:
   - já tem contrato com início igual ou posterior à vigência (`assertNoConflict`);
   - sem contrato vigente na data;
   - a operação não muda nada (por exemplo, o piso abaixo do salário atual).
3. **Aplicar**: uma transação só. Para cada funcionário do escopo:
   - copia o contrato vigente (cargo, tipo, salário, horas, dias);
   - aplica as operações;
   - cria o contrato novo com `startDate` = vigência, `status` = `ACTIVE` e `revisionBatchId` = o lote;
   - fecha o anterior pelas regras de contrato que já existem (`closeOpenContract`, `assertSingleActive`).

   O lote vai para `APPLIED`.
4. **Estornar**: só para os funcionários sem contrato posterior ao do lote. Apaga o contrato do lote e
   reabre o anterior (`endDate` = null, `status` = `ACTIVE`, remove a nota do engine). O lote vai para
   `REVERTED`. Se alguém tiver contrato posterior, o estorno lista essas pessoas e não mexe nelas.

### Operações

- **Salário**: percentual (`+x%`), valor fixo, ou piso (`max(atual, piso)`). Arredondar a 2 casas.
- **Jornada**: horas semanais e/ou dias por semana.
- **Cargo**: novo cargo para todos do escopo.

Mais de uma operação no mesmo lote é permitido (data-base com reajuste e mudança de jornada juntos).

## Consumidores do contrato

Todos leem hoje "o contrato `ACTIVE` com `startDate` mais recente", sem olhar a data. Crew solver e
DOP não leem contrato: a jornada deles vem de `transit.crew` e o custo de `transit.crewCost`.

| Consumidor | Lê | Para quê |
|---|---|---|
| Banco de horas (`hour-bank.service.ts`, `members`) | horas semanais, dias por semana, salário | jornada diária (semanal ÷ dias) e valor da hora |
| Geração da escala diária (`roster-generator.input.ts`) | horas semanais, dias por semana | carga-alvo do período (só horas semanais) e desconto da folga compensatória (jornada) |
| Painel de escala (`console.input.ts`) | horas semanais, dias por semana; cargo | jornada exibida; lista de funcionários sem perfil de tripulante pelo cargo |
| Cadastro do tripulante (`crew-member.service.ts`, `suggestRole`) | cargo | sugere a função ao criar o perfil |

## Vigência futura

`closeOpenContract` fecha o contrato anterior assim que o novo é gravado. Até a etapa 3, todos os
consumidores passam a ler o contrato novo **antes** da vigência:

- **Geração da escala diária**: dias gerados (ou regerados) depois de aplicar o lote usam a jornada
  nova, mesmo os anteriores à vigência. **Procedimento:** gerar a escala até o dia anterior à virada e
  só então aplicar o lote. Numa mudança que mantém as horas semanais (o fim da 6x2: 42h), o efeito
  fica só no desconto da folga compensatória.
- **Painel de escala**: mostra a jornada nova antes da hora. É só visual.
- **Banco de horas**: os meses abertos são recalculados ao vivo com o contrato novo. Aceito (ver
  Decisões).
- **Cadastro do tripulante e lista sem perfil**: só importam num lote que troque cargo, e o efeito é
  cosmético.

## Etapas

0. **Migração**: `ContractRevisionBatch`, o enum de status e `Contract.revisionBatchId`. Sem
   preenchimento de dados.
1. **Backend do lote**: CRUD do rascunho, prévia, aplicar e estornar. A aplicação reusa
   `contract.rules.ts`. Testes da prévia (excluídos e motivos), da aplicação e do estorno parcial.
2. **Tela**: lista de lotes e editor (escopo, vigência, operações), prévia em tabela, aplicar e
   estornar com confirmação. Atalhos `alt+g` / `alt+v` / `alt+l` no editor.
3. **Leitura por data**: um helper `contractAt(employeeId, date)` (o contrato com
   `startDate <= date` e `endDate` nulo ou `>= date`, desconsiderando `SUSPENDED`/`TERMINATED`
   conforme o caso). Trocar os quatro consumidores. O banco de horas e a geração da escala resolvem
   **por dia**, para uma vigência no meio do período sair certa dos dois lados. Depois disso, a
   vigência futura deixa de ter efeitos antecipados.

## Em aberto

- Piso salarial: fica no cargo (`JobTitle`) ou só como valor da operação do lote?
- `CrewMember.weeklyHours`: manter como exceção ou remover o campo?
- Estorno: o lote estornado pode voltar a rascunho para ser corrigido e reaplicado, ou é final?
