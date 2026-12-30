import { Injectable } from '@nestjs/common'
import { GlobusDbService } from './globus-db.service'
import { codeOf, COMPANY_BRANCH, companiesOf, FUNCTION_JOB_TITLE } from './globus-crew.source'

// Drivers' days off, absences and attendance as Globus has them. Tables and rules:
// docs/integrations/globus/days-off.md. Dates as text (YYYY-MM-DD), so no time zone moves them.

export interface DayOffPerson {
  code: string; branchName: string; fullName: string; shiftCode: string | null
  // COD_SEQ_FOLGA of the day-off sequence in force on the day asked
  sequence: number | null
  hireDate: string
}
// BASE: the sequence's own weekly day off, even when it falls on a holiday. HOLIDAY: the extra day
// off a holiday gives. ENTERED: given one by one. A swapped day keeps the kind of the day given up.
export type DayOffKind = 'BASE' | 'HOLIDAY' | 'ENTERED'
export interface DayOffRow     { code: string; day: string; kind: DayOffKind }
export interface AbsenceRow    { code: string; kind: 'VACATION' | 'LEAVE' | 'OFF_ROSTER'; start: string; end: string | null; expectedReturn: string | null }
// what the attendance has for a day. recorded: something was entered, worked or not; certificate: a medical one
export interface AttendanceRow { code: string; day: string; plannedWork: boolean; recorded: boolean; worked: boolean; givenOff: boolean; certificate: boolean }
// a driver's piece of work on the daily roster; branchName: the company the line belongs to
export interface ServiceRow    { code: string; branchName: string; day: string; line: string; start: string; end: string }
export interface DayOffData    { people: DayOffPerson[]; daysOff: DayOffRow[]; absences: AbsenceRow[]; attendance: AttendanceRow[] }

const DRIVERS = (companies: number[]) => `drivers as (
  select f.codintfunc, f.codigoempresa, f.chapafunc, trim(nvl(f.nomecompletofunc, f.nomefunc)) nome, f.dtadmfunc
  from globus45.flp_funcionarios f
  join globus45.flp_historicosalarial h
    on h.codintfunc = f.codintfunc and h.statushistsal = 'N'
   and h.dthistsal = (select max(z.dthistsal) from globus45.flp_historicosalarial z
                      where z.codintfunc = f.codintfunc and z.statushistsal = 'N' and z.dthistsal <= sysdate)
  where f.codigoempresa in (${companies.join(', ')}) and f.situacaofunc <> 'D'
    and h.codfuncao in (${Object.keys(FUNCTION_JOB_TITLE).join(', ')})
)`
const D = (bind: string) => `to_date(:${bind}, 'YYYY-MM-DD')`
const T = (column: string) => `to_char(${column}, 'YYYY-MM-DD')`

const PEOPLE_SQL = (c: number[]) => `with ${DRIVERS(c)}
select d.codigoempresa empresa, d.chapafunc chapa, d.nome, ${T('d.dtadmfunc')} admissao,
       case when p.flg_turno1 = 'S' then '1P' when p.flg_turno2 = 'S' then '2P'
            when p.flg_turno3 = 'S' then '3P' when p.flg_turno4 = 'S' then '4P' end turno,
       (select max(s.cod_seq_folga) keep (dense_rank last order by s.dtseqflgfunc)
        from globus45.t_esc_sequenciafolgafunc s
        where s.codintfunc = d.codintfunc and s.dtseqflgfunc <= ${D('day')}) sequencia
from drivers d
left join globus45.t_esc_paramfunc p on p.cod_func = d.codintfunc
order by d.codigoempresa, d.nome`

// Same days as VW_FOLGAS, with their kind. The calendar is read 60 days around the period: a swap's
// original day may be outside it.
const DAYS_SQL = (c: number[]) => `with ${DRIVERS(c)},
seq as (
  select s.codintfunc, s.cod_seq_folga, s.dtseqflgfunc ini,
         lead(s.dtseqflgfunc) over (partition by s.codintfunc order by s.dtseqflgfunc) prox
  from globus45.t_esc_sequenciafolgafunc s join drivers d on d.codintfunc = s.codintfunc
),
cal as (
  select s.codintfunc, k.data_folga dia, max(case when k.cod_tpsubstfolga = 3 then 'HOLIDAY' else 'BASE' end) tipo
  from seq s
  join globus45.t_esc_calendariofolga k
    on k.seq_folga = s.cod_seq_folga and k.data_folga >= s.ini and (s.prox is null or k.data_folga < s.prox)
  where k.data_folga between ${D('ini')} - 60 and ${D('fim')} + 60
  group by s.codintfunc, k.data_folga
),
sub as (
  select b.cod_func codintfunc, b.dat_novafolga dia, b.dat_subst de, b.cod_tiposubtfolga tipo
  from globus45.t_esc_substfolga b join drivers d on d.codintfunc = b.cod_func
  where b.dat_novafolga between ${D('ini')} - 60 and ${D('fim')} + 60
     or b.dat_subst between ${D('ini')} and ${D('fim')}
),
folgas as (
  select s.codintfunc, s.dia,
         case when s.tipo = 3 then 'HOLIDAY' else coalesce(origem.tipo, mesmo.tipo, 'ENTERED') end tipo
  from sub s
  left join cal origem on origem.codintfunc = s.codintfunc and origem.dia = s.de
  left join cal mesmo  on mesmo.codintfunc  = s.codintfunc and mesmo.dia  = s.dia
  union all
  select k.codintfunc, k.dia, k.tipo
  from cal k
  where not exists (select 1 from sub s where s.codintfunc = k.codintfunc and k.dia in (s.de, s.dia))
    and not exists (select 1 from globus45.t_esc_retirafolga r where r.cod_func = k.codintfunc and r.data_folga = k.dia)
)
select d.chapafunc chapa, ${T('x.dia')} dia, x.tipo
from folgas x join drivers d on d.codintfunc = x.codintfunc
where x.dia between ${D('ini')} and ${D('fim')}`

const ABSENCES_SQL = (c: number[]) => `with ${DRIVERS(c)},
x as (
  select fe.codintfunc, 'VACATION' tipo, fe.gozoinifer ini, fe.gozofinfer fim, cast(null as date) prev
  from globus45.flp_ferias fe where fe.statusferias = 'N'
  union all
  select a.codintfunc, 'LEAVE', a.dtafast, a.dtretafast, a.dtprevretorno from globus45.flp_afastados a
  union all
  select e.cod_funcafastado, 'OFF_ROSTER', e.dat_inicio, e.dat_fim, null from globus45.t_esc_afastamento e
)
select d.chapafunc chapa, x.tipo, ${T('x.ini')} ini, ${T('x.fim')} fim, ${T('x.prev')} prev
from x join drivers d on d.codintfunc = x.codintfunc
where x.ini <= ${D('fim')} and (x.fim is null or x.fim >= ${D('ini')})
order by x.ini`

// F rows the roster generated (IE) are written ahead of the day: only typed ones tell a day off given
const ATTENDANCE_SQL = (c: number[]) => `with ${DRIVERS(c)}
select d.chapafunc chapa, ${T('m.dtdigit')} dia,
       max(case when m.tipodigit = 'P' and m.codocorr = 40 then 1 else 0 end) previsto,
       max(case when m.tipodigit = 'F' then 1 else 0 end) lancado,
       max(case when m.tipodigit = 'F' and m.codocorr in (2, 33, 40) then 1 else 0 end) trabalhou,
       max(case when m.tipodigit = 'F' and m.codocorr = 28 and m.geradordigit <> 'IE' then 1 else 0 end) folgou,
       max(case when m.tipodigit = 'F' and m.codocorr in (7, 21, 62) then 1 else 0 end) atestado
from globus45.frq_digitacaomovimento m
join drivers d on d.codintfunc = m.codintfunc
where m.dtdigit between ${D('ini')} and ${D('fim')} and m.statusdigit = 'N' and m.tipodigit in ('P', 'F')
group by d.chapafunc, m.dtdigit`

// The daily roster: docs/integrations/globus/daily-roster.md
const SERVICES_SQL = (c: number[]) => `select f.chapafunc chapa, l.codigoempresa empresa, ${T('s.dat_escala')} dia, trim(l.codigolinha) linha,
       to_char(s.hor_inicio_servico, 'HH24:MI') ini, to_char(s.hor_fim_servico, 'HH24:MI') fim
from globus45.t_esc_servicodiaria s
join globus45.t_esc_escaladiaria e on e.dat_escala = s.dat_escala and e.cod_intescala = s.cod_intescala
join globus45.bgm_cadlinhas l on l.codintlinha = e.cod_intlinha
join globus45.flp_funcionarios f on f.codintfunc = s.cod_motorista
where s.dat_escala between ${D('ini')} and ${D('fim')} and l.codigoempresa in (${c.join(', ')})
order by s.dat_escala, s.hor_inicio_servico`

@Injectable()
export class GlobusDayOffSource {
  readonly branchNames = Object.values(COMPANY_BRANCH)

  constructor(private readonly db: GlobusDbService) {}

  // from..to: the days read; day: the one the sequence is taken on
  async fetch(branchNames: string[], from: string, to: string, day: string): Promise<DayOffData> {
    const c = companiesOf(branchNames)
    if (!c.length) return { people: [], daysOff: [], absences: [], attendance: [] }
    const range = { ini: from, fim: to }
    const [people, daysOff, absences, attendance] = await Promise.all([
      this.db.query<{ EMPRESA: number; CHAPA: string; NOME: string; ADMISSAO: string; TURNO: string | null; SEQUENCIA: number | null }>(PEOPLE_SQL(c), { day }),
      this.db.query<{ CHAPA: string; DIA: string; TIPO: DayOffKind }>(DAYS_SQL(c), range),
      this.db.query<{ CHAPA: string; TIPO: AbsenceRow['kind']; INI: string; FIM: string | null; PREV: string | null }>(ABSENCES_SQL(c), range),
      this.db.query<{ CHAPA: string; DIA: string; PREVISTO: number; LANCADO: number; TRABALHOU: number; FOLGOU: number; ATESTADO: number }>(ATTENDANCE_SQL(c), range),
    ])
    return {
      people:     people.map(r => ({ code: codeOf(r.CHAPA), branchName: COMPANY_BRANCH[r.EMPRESA], fullName: r.NOME, shiftCode: r.TURNO, sequence: r.SEQUENCIA, hireDate: r.ADMISSAO })),
      daysOff:    daysOff.map(r => ({ code: codeOf(r.CHAPA), day: r.DIA, kind: r.TIPO })),
      absences:   absences.map(r => ({ code: codeOf(r.CHAPA), kind: r.TIPO, start: r.INI, end: r.FIM, expectedReturn: r.PREV })),
      attendance: attendance.map(r => ({ code: codeOf(r.CHAPA), day: r.DIA, plannedWork: !!r.PREVISTO, recorded: !!r.LANCADO, worked: !!r.TRABALHOU, givenOff: !!r.FOLGOU, certificate: !!r.ATESTADO })),
    }
  }

  // Nothing on a day: its roster hasn't been generated in Globus yet
  async services(branchNames: string[], from: string, to: string): Promise<ServiceRow[]> {
    const c = companiesOf(branchNames)
    if (!c.length) return []
    const rows = await this.db.query<{ CHAPA: string; EMPRESA: number; DIA: string; LINHA: string; INI: string; FIM: string }>(SERVICES_SQL(c), { ini: from, fim: to })
    return rows.map(r => ({ code: codeOf(r.CHAPA), branchName: COMPANY_BRANCH[r.EMPRESA], day: r.DIA, line: r.LINHA, start: r.INI, end: r.FIM }))
  }
}
