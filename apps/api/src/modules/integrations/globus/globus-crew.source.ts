import { Injectable } from '@nestjs/common'
import type { ContractType } from '@prisma/client'
import { GlobusDbService } from './globus-db.service'
import type { CrewSource, SourceBoardRow, SourceCrewRecord } from '../../transit/crew/crew-sync/crew-sync.source'
import { maskCpf, normalizeName } from '../../transit/crew/crew-sync/crew-sync.normalize'

// Globus's staff register as a crew source. Tables and rules: docs/integrations/globus/employees.md;
// what the sync does with it: employee-sync.md. A value missing from a map is never guessed.

// company (CTR_CADEMP.CODIGOEMPRESA) → nyx Branch.name
export const COMPANY_BRANCH: Record<number, string> = { 7: 'RC Jd Vitoria', 9: 'VP Rod Parque' }
// crew functions (FLP_FUNCAO.CODFUNCAO) → nyx JobTitle.name
export const FUNCTION_JOB_TITLE: Record<number, string> = { 240: 'Motorista' }
// employment bond (FLP_FUNCIONARIOS.CODVINC) → nyx ContractType
const CONTRACT_TYPE: Record<number, ContractType> = { 10: 'CLT', 55: 'APPRENTICE' }
// T_ESC_PARAMFUNC.FLG_TURNO1..3 → nyx CrewShift.code
const SHIFT_CODE = ['1P', '2P', '3P'] as const
const STATUS = { A: 'ACTIVE', F: 'ON_LEAVE', D: 'TERMINATED' } as const

interface Row {
  EMPRESA: number; CHAPA: string; NOME: string | null; NOME_CURTO: string | null; SITUACAO: keyof typeof STATUS
  ADMISSAO: string; NASCIMENTO: string | null; SEXO: string | null; VINCULO: number | null
  FUNCAO: number | null; FUNCAO_DESC: string | null; FUNCAO_DESDE: string | null; SALARIO: number | null; HORAS: number | null
  DESLIGAMENTO: string | null; MOTIVO_DESLIG: string | null
  AFAST_INICIO: string | null; AFAST_PREV: string | null; AFAST_MOTIVO: string | null
  CPF: string | null; T1: string | null; T2: string | null; T3: string | null
}

// Everything in one read (~1k rows for companies 7 and 9). Dates as text, so no time zone moves
// them; the current function is the latest valid FLP_HISTORICOSALARIAL row up to today.
const SQL = (companies: number[]) => `
select f.codigoempresa empresa, f.chapafunc chapa, f.nomecompletofunc nome, f.nomefunc nome_curto, f.situacaofunc situacao,
       to_char(f.dtadmfunc, 'YYYY-MM-DD') admissao, to_char(f.dtnasctofunc, 'YYYY-MM-DD') nascimento, f.sexofunc sexo, f.codvinc vinculo,
       h.codfuncao funcao, trim(fn.descfuncao) funcao_desc, to_char(h.dthistsal, 'YYYY-MM-DD') funcao_desde, h.salbase salario, fn.hrsemfuncao horas,
       to_char(q.dtdesligquita, 'YYYY-MM-DD') desligamento, trim(m.descmtdeslig) motivo_deslig,
       to_char(a.dtafast, 'YYYY-MM-DD') afast_inicio, to_char(a.dtprevretorno, 'YYYY-MM-DD') afast_prev, trim(c.desccondi) afast_motivo,
       cpf.nrdocto cpf, p.flg_turno1 t1, p.flg_turno2 t2, p.flg_turno3 t3
from globus45.flp_funcionarios f
left join globus45.flp_historicosalarial h
       on h.codintfunc = f.codintfunc and h.statushistsal = 'N'
      and h.dthistsal = (select max(z.dthistsal) from globus45.flp_historicosalarial z
                         where z.codintfunc = f.codintfunc and z.statushistsal = 'N' and z.dthistsal <= sysdate)
left join globus45.flp_funcao fn on fn.codfuncao = h.codfuncao
left join globus45.flp_quitacao q on q.codintfunc = f.codintfunc and q.statusquita = 'N'
left join globus45.flp_motivodeslig m on m.codmtdeslig = q.codmtdeslig
left join globus45.flp_afastados a
       on a.codintfunc = f.codintfunc and a.dtretafast is null
      and a.dtafast = (select max(x.dtafast) from globus45.flp_afastados x where x.codintfunc = f.codintfunc and x.dtretafast is null)
left join globus45.flp_condicao c on c.codcondi = a.codcondi
left join globus45.flp_documentos cpf on cpf.codintfunc = f.codintfunc and cpf.tipodocto = 'CPF'
left join globus45.t_esc_paramfunc p on p.cod_func = f.codintfunc
where f.codigoempresa in (${companies.join(', ')})`

interface BoardRow { EMPRESA: number; CHAPA: string; NOME: string; TURNO: string | null; FOLGA: number | null }

// The active crew with the day-off code in force on :day: T_ESC_SEQUENCIAFOLGAFUNC is dated and
// holds changes scheduled ahead, so the latest row is not always the current one
const BOARD_SQL = (companies: number[]) => `
select f.codigoempresa empresa, f.chapafunc chapa, trim(nvl(f.nomecompletofunc, f.nomefunc)) nome,
       case when p.flg_turno1 = 'S' then '1P' when p.flg_turno2 = 'S' then '2P'
            when p.flg_turno3 = 'S' then '3P' when p.flg_turno4 = 'S' then '4P' end turno,
       (select max(s.cod_seq_folga) keep (dense_rank last order by s.dtseqflgfunc)
        from globus45.t_esc_sequenciafolgafunc s
        where s.codintfunc = f.codintfunc and s.dtseqflgfunc <= to_date(:day, 'YYYY-MM-DD')) folga
from globus45.flp_funcionarios f
join globus45.flp_historicosalarial h
       on h.codintfunc = f.codintfunc and h.statushistsal = 'N'
      and h.dthistsal = (select max(z.dthistsal) from globus45.flp_historicosalarial z
                         where z.codintfunc = f.codintfunc and z.statushistsal = 'N' and z.dthistsal <= to_date(:day, 'YYYY-MM-DD'))
left join globus45.t_esc_paramfunc p on p.cod_func = f.codintfunc
where f.codigoempresa in (${companies.join(', ')}) and f.situacaofunc = 'A'
  and h.codfuncao in (${Object.keys(FUNCTION_JOB_TITLE).join(', ')})
order by nome`

@Injectable()
export class GlobusCrewSource implements CrewSource {
  readonly key = 'GLOBUS'
  readonly label = 'Globus'
  readonly branchNames = Object.values(COMPANY_BRANCH)

  constructor(private readonly db: GlobusDbService) {}

  async fetch(branchNames: string[]): Promise<SourceCrewRecord[]> {
    const companies = companiesOf(branchNames)
    if (!companies.length) return []
    const rows = await this.db.query<Row>(SQL(companies))
    return rows.map(toRecord)
  }

  async board(branchNames: string[], day: string): Promise<SourceBoardRow[]> {
    const companies = companiesOf(branchNames)
    if (!companies.length) return []
    const rows = await this.db.query<BoardRow>(BOARD_SQL(companies), { day })
    return rows.map(r => ({
      code: codeOf(r.CHAPA), branchName: COMPANY_BRANCH[r.EMPRESA], fullName: r.NOME, shiftCode: r.TURNO, restCode: r.FOLGA,
    }))
  }
}

export const companiesOf = (branchNames: string[]) =>
  Object.entries(COMPANY_BRANCH).filter(([, b]) => branchNames.includes(b)).map(([c]) => Number(c))

export const codeOf = (chapa: string) => chapa.replace(/^0+/, '')

function toRecord(r: Row): SourceCrewRecord {
  const shiftIndex = [r.T1, r.T2, r.T3].findIndex(f => f === 'S')
  const status = STATUS[r.SITUACAO]
  return {
    code:              codeOf(r.CHAPA),
    branchName:        COMPANY_BRANCH[r.EMPRESA],
    taxId:             maskCpf(r.CPF),
    fullName:          normalizeName(r.NOME || r.NOME_CURTO || ''),
    dateOfBirth:       r.NASCIMENTO,
    gender:            r.SEXO === 'M' ? 'MALE' : r.SEXO === 'F' ? 'FEMALE' : null,
    status,
    hireDate:          r.ADMISSAO,
    terminationDate:   status === 'TERMINATED' ? r.DESLIGAMENTO : null,
    terminationReason: status === 'TERMINATED' ? r.MOTIVO_DESLIG : null,
    leave:             status === 'ON_LEAVE' && r.AFAST_INICIO ? { start: r.AFAST_INICIO, expectedReturn: r.AFAST_PREV, reason: r.AFAST_MOTIVO ?? '' } : null,
    functionLabel:     r.FUNCAO_DESC ?? '',
    functionSince:     r.FUNCAO_DESDE,
    jobTitleName:      r.FUNCAO != null ? FUNCTION_JOB_TITLE[r.FUNCAO] ?? null : null,
    contract:          {
      type:        r.VINCULO != null ? CONTRACT_TYPE[r.VINCULO] ?? null : null,
      salary:      r.SALARIO,
      weeklyHours: r.HORAS,
    },
    shiftCode:         shiftIndex >= 0 ? SHIFT_CODE[shiftIndex] : null,
  }
}
