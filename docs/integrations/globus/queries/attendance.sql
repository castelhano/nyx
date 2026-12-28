-- Globus attendance (frequência) against the planned day, checked 2026-12-28 (docs/integrations/globus/days-off.md).
-- Companies 7 (RC Jd Vitoria) and 9 (VP Rod Parque), drivers. Always filter DTDIGIT: the table has ~16M rows.

-- 1. Days where plan and attendance disagree about the day off:
--    WORKED_DAY_OFF = planned off, worked;  GIVEN_DAY_OFF = planned to work, got the day off.
with p as (select date '2026-12-01' ini, date '2026-12-31' fim from dual),
drivers as (
  select f.codintfunc, f.codigoempresa, ltrim(f.chapafunc, '0') code
  from globus45.flp_funcionarios f
  join globus45.flp_historicosalarial h
    on h.codintfunc = f.codintfunc and h.statushistsal = 'N' and h.codfuncao = 240
   and h.dthistsal = (select max(z.dthistsal) from globus45.flp_historicosalarial z
                      where z.codintfunc = f.codintfunc and z.statushistsal = 'N' and z.dthistsal <= sysdate)
  where f.codigoempresa in (7, 9) and f.situacaofunc <> 'D'
),
days as (
  select d.codigoempresa, d.code, m.dtdigit,
         max(case when m.tipodigit = 'P' and m.codocorr in (27, 28, 31, 65) then 1 else 0 end) planned_off,
         max(case when m.tipodigit = 'P' and m.codocorr = 40 then 1 else 0 end) planned_work,
         max(case when m.tipodigit = 'F' and m.codocorr in (2, 33, 40) then 1 else 0 end) worked,
         max(case when m.tipodigit = 'F' and m.codocorr = 28 then 1 else 0 end) had_day_off,
         min(case when m.tipodigit = 'F' and m.codocorr in (2, 33, 40) then m.entradigit end) starts,
         max(case when m.tipodigit = 'F' and m.codocorr in (2, 33, 40) then m.saidadigit end) ends
  from globus45.frq_digitacaomovimento m
  join drivers d on d.codintfunc = m.codintfunc
  cross join p
  where m.dtdigit between p.ini and p.fim
    and m.statusdigit = 'N' and m.tipodigit in ('P', 'F')
  group by d.codigoempresa, d.code, m.dtdigit
)
select codigoempresa, code, to_char(dtdigit, 'YYYY-MM-DD') day,
       case when planned_off = 1 then 'WORKED_DAY_OFF' else 'GIVEN_DAY_OFF' end kind,
       to_char(starts, 'YYYY-MM-DD HH24:MI') starts, to_char(ends, 'YYYY-MM-DD HH24:MI') ends
from days
where (planned_off = 1 and worked = 1) or (planned_work = 1 and had_day_off = 1 and worked = 0)
order by codigoempresa, code, dtdigit;
