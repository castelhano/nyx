# Plano — Sincronizar operadores com o Globus

**Status: proposta. Nada foi implementado.** Apagar este arquivo depois de implementado; as regras ficam em
`docs/integrations/globus/employee-sync.md` (especificação) e `employees.md` (mapa dos dados).

**Produção existe:** a única migração é um valor novo no enum `EmployeeChangeOrigin` (`SYNC`); o primeiro sync
em produção deve mostrar ~35 turnos, ~5 status e ~6 novos (conferência de 2026-12-03).

Base: o modelo atual (`EmployeeStatus` com `ON_LEAVE`, desligamento = status + data) e o que foi decidido
na conversa de 2026-12-03. Não depende de outros planos.

Convenções: comentários em snippets Prisma/TS em inglês; texto em pt-BR.

---

## Objetivo

Botão **Sincronizar** na lista de operadores: escolhe a fonte (Globus), consulta, mostra as diferenças
(novos, status, turno) com o quadro antes/depois, e aplica só o que o usuário confirmar.

## Decisões

| Tema | Decisão |
|---|---|
| Disparo | Manual, pela lista de operadores. Sem agendamento |
| Referência | Globus, para novos, status e turno |
| Casamento | Só pela matrícula. Recontratação: o usuário atualiza a matrícula antes; o sync bloqueia CPF repetido |
| Status | Globus `A`/`F`/`D` → `ACTIVE`/`ON_LEAVE`/`TERMINATED`. Só status (+ data de desligamento e observação); contrato, turno e escala não mudam |
| `INACTIVE` | Aparece em todo sync, em seção própria destacada; sugestão segue o Globus (`A`/`F` → manter, `D` → desligar) |
| Mudou de função | Sem status novo: sugere desligar, com a função na observação |
| Observação | Linha nova antes do texto atual, separada por `--` |
| Normalização | Só em registros novos, na criação: nomes sem acento, title case com partículas minúsculas (`Joao da Silva`); CPF com máscara. Nada é comparado depois |
| Contrato novo | `workDaysPerWeek = 5` (5x2 a partir de 16/12/2026) |
| Nome preferido | Primeiro + último nome, sem partículas; o usuário ajusta depois |
| "A partir de" do turno | Por filial: o maior entre hoje e o dia seguinte à última escala gerada (`RosterGeneration.toDate`) |
| Mapeamentos | Empresa→filial, função→cargo, vínculo→tipo de contrato, flag→turno: no código, junto da fonte |
| Fonte | Interface comum; o diff não conhece o Globus |

---

## 1. Backend

### 1.1 Conexão Globus

`apps/api/src/modules/integrations/globus/`

- `GlobusDbService`: `oracledb` em modo thick, pool pequeno criado no primeiro uso, `query<T>(sql, binds)`
  com timeout. Sem Instant Client → erro claro, a API segue de pé. Requisitos em `access.md#running-in-the-api`.
- `GlobusCrewSource`: as consultas de `queries/employees.sql` (cadastro, afastamentos, turno), já com a
  normalização, devolvendo `SourceCrewRecord[]`.

### 1.2 Fonte comum

```ts
// one person as any source sees it, already normalized to nyx's formats
interface SourceCrewRecord {
  code: string
  taxId: string
  fullName: string
  dateOfBirth?: string        // YYYY-MM-DD
  gender?: 'MALE' | 'FEMALE'
  branchName: string
  status: 'ACTIVE' | 'ON_LEAVE' | 'TERMINATED'
  hireDate: string
  terminationDate?: string
  terminationReason?: string
  leave?: { start: string; expectedReturn?: string; reason: string }
  jobTitleName?: string       // null = function outside the map
  jobFunctionLabel: string    // as the source names it, for notes
  contract?: { type: ContractType; salary: string; weeklyHours: number }
  shiftCode?: string
}

interface CrewSource {
  key: 'GLOBUS'
  label: string
  fetch(branchIds: string[]): Promise<SourceCrewRecord[]>
}
```

Registro das fontes: um array no código.

### 1.3 Endpoints

| Rota | Faz |
|---|---|
| `GET /transit/crew-member/sync/sources` | Fontes disponíveis |
| `POST /transit/crew-member/sync/preview` | `{ source, branchIds, scopes }` → `{ items, board: { before, after } }`. Não grava |
| `POST /transit/crew-member/sync/apply` | `{ source, branchIds, shiftFrom: { [branchId]: date }, items: [{ id, choice? }] }` |

- `id` do item é determinístico (`<code>:<group>`), então o apply **consulta a fonte de novo**, refaz o diff
  e aplica só os ids selecionados que continuam iguais; os que mudaram voltam como "mudou, consulte de novo".
- Cada item numa transação própria: um erro não derruba os outros. Resposta: aplicados, ignorados, erros.
- Permissão: a mesma de editar operador. Respeita o escopo de filiais do usuário.

### 1.4 O que cada grupo aplica

Ver a tabela "Differences and suggestions" da especificação. Pontos de implementação:

- Novo: `Employee` + `Contract` + `CrewMember` + `CrewMemberShift` numa transação.
- Status (desligado, saiu do quadro, afastado, retorno): `Employee.status`, `terminationDate` quando desliga,
  e a linha na observação. Nada mais.
- Reativação: `ACTIVE`, `terminationDate = null`, contrato novo.
- Turno: fecha a vigência atual no dia anterior ao `shiftFrom` da filial e abre a nova nele. O preview devolve o padrão de cada filial.
- Auditoria: `EmployeeChange` com `origin = SYNC` (novo valor no enum) para matrícula, status e turno.

## 2. Frontend

Modal na lista de operadores (`useTopbarActions`, ação "Sincronizar"). Componentes próprios, sem libs.

**Etapa 1 — fonte:** fonte, filiais, o que comparar → Consultar.

**Etapa 2 — revisão:**

```
┌─ Sincronizar operadores · Globus · consultado 14:32 ───────────────────┐
│ Quadro        1P    2P    3P   Total                                   │
│ Atual        161   156    58    375                                    │
│ Após sync    158   163    57    378                                    │
│                                                                        │
│ ▌Inativos no nyx (3) — confirme cada um                     [âmbar]    │
│ ▌30026  Beltrano…   Globus: Ativo       (•) manter  ( ) ajustar        │
│ ▌30101  …           Globus: Desligado   ( ) manter  (•) desligar       │
│                                                                        │
│ [Novos 6] [Desligados 1] [Afastados 5] [Turno 35] [Outros 2] [Todos]   │
│ [x] Mat.   Nome            Campo    nyx       Globus      Obs.         │
│ [x] 10521  Jose Ikaro…     novo     —         Ativo · 2P  adm 03/11    │
│ [x] 30004  Ciclano…        turno    1P        2P                       │
│                                                                        │
│ Turno a partir de  RC [ 05/01/2027 ]   VP [ 29/12/2026 ]               │
│ 41 de 50 selecionados          [ Voltar ]  [ Aplicar 41 alterações ]   │
└────────────────────────────────────────────────────────────────────────┘
```

- O quadro "após" recalcula conforme a seleção.
- Linhas bloqueadas (sem mapeamento, possível recontratação) aparecem sem checkbox, com o motivo.
- **Etapa 3:** resultado por linha (aplicado / mudou / erro).
- Atalhos: `alt+g` aplica, `alt+v` volta uma etapa / fecha.

## 3. Ordem de entrega

| Etapa | Entrega | Depende de |
|---|---|---|
| 1 | `GlobusDbService` + `GlobusCrewSource` + preview (sem apply), testado contra produção só leitura | Instant Client no servidor |
| 2 | Modal: etapas 1 e 2 (só leitura) | 1 |
| 3 | Apply: turno e status | 2 |
| 4 | Apply: novos | 3 |

## 4. Desenvolvimento sem acesso ao Globus

O acesso ao Oracle depende do IP (allowlist). Fora da empresa:

- A comparação (registros da fonte × nyx → itens e quadro) é uma função pura, coberta por testes com dados
  sintéticos. É a maior parte da lógica e não precisa do Globus.
- Em dev, uma fonte `FILE` (só com `NODE_ENV !== 'production'`) lê um JSON de `SourceCrewRecord[]`, fora do
  repositório, gerado pela própria `GlobusCrewSource` numa máquina com acesso. Serve para desenvolver o modal.
- A `GlobusCrewSource` (consultas e normalização) é validada quando houver acesso.

## 5. Em aberto

- nyx `TERMINATED` e Globus `A` sem admissão nova (caso 10101): proposta, ir para a seção "Decisão", com a
  sugestão "manter" e confirmação a cada sync, como o `INACTIVE`.
- Instant Client no servidor de produção: já instalado? A etapa 1 não roda em produção sem ele.
