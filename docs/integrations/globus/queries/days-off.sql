-- Globus days off and absences, checked 2026-12-28 (docs/integrations/globus/days-off.md).
-- Companies 7 (RC Jd Vitoria) and 9 (VP Rod Parque). Set the period in each query's `p`.

-- 1. Days off per employee and day, with where each one comes from and the absence covering it, if any.
--    Same rule as VW_FOLGAS. For the days really off the roster by day off, keep `absence is null`.
with p as (select date '2026-12-16' ini, date '2026-12-31' fim from dual),
seq as (
  select s.codintfunc, s.cod_seq_folga, s.dtseqflgfunc ini,
         lead(s.dtseqflgfunc) over (partition by s.codintfunc order by s.dtseqflgfunc) next_ini
  from globus45.t_esc_sequenciafolgafunc s
),
off as (
  -- entered per employee: extra day off, or the new date of a swap
  select b.cod_func codintfunc, b.dat_novafolga day, nvl2(b.dat_subst, 'SWAP', 'ENTERED') origin,
         b.cod_tiposubtfolga type, b.dat_subst swapped_from
  from globus45.t_esc_substfolga b cross join p
  where b.dat_novafolga between p.ini and p.fim
  union all
  -- calendar of the sequence in force, minus days swapped away, removed or already entered above
  select s.codintfunc, c.data_folga, 'CALENDAR', c.cod_tpsubstfolga, null
  from seq s
  join globus45.t_esc_calendariofolga c
    on c.seq_folga = s.cod_seq_folga and c.data_folga >= s.ini and (s.next_ini is null or c.data_folga < s.next_ini)
  cross join p
  where c.data_folga between p.ini and p.fim
    and not exists (select 1 from globus45.t_esc_substfolga b
                    where b.cod_func = s.codintfunc and c.data_folga in (b.dat_subst, b.dat_novafolga))
    and not exists (select 1 from globus45.t_esc_retirafolga r
                    where r.cod_func = s.codintfunc and r.data_folga = c.data_folga)
)
select f.codigoempresa,
       ltrim(f.chapafunc, '0') code,
       to_char(o.day, 'YYYY-MM-DD') day,
       o.origin,
       t.desc_tpsubstfolga type,              -- null on ordinary calendar days
       to_char(o.swapped_from, 'YYYY-MM-DD') swapped_from,
       case when exists (select 1 from globus45.flp_ferias fe
                         where fe.codintfunc = o.codintfunc and fe.statusferias = 'N'
                           and o.day between fe.gozoinifer and fe.gozofinfer) then 'VACATION'
            when exists (select 1 from globus45.flp_afastados a
                         where a.codintfunc = o.codintfunc
                           and o.day >= a.dtafast and (a.dtretafast is null or o.day <= a.dtretafast)) then 'LEAVE'
            when exists (select 1 from globus45.t_esc_afastamento e
                         where e.cod_funcafastado = o.codintfunc
                           and o.day >= e.dat_inicio and (e.dat_fim is null or o.day <= e.dat_fim)) then 'OFF_ROSTER'
       end absence
from off o
join globus45.flp_funcionarios f on f.codintfunc = o.codintfunc
left join globus45.t_esc_tiposubstfolga t on t.cod_tpsubstfolga = o.type
where f.codigoempresa in (7, 9)
  and f.situacaofunc <> 'D'
  and exists (select 1 from globus45.flp_historicosalarial h     -- drivers only (function 240)
              where h.codintfunc = f.codintfunc and h.statushistsal = 'N' and h.codfuncao = 240
                and h.dthistsal = (select max(z.dthistsal) from globus45.flp_historicosalarial z
                                   where z.codintfunc = f.codintfunc and z.statushistsal = 'N' and z.dthistsal <= sysdate))
order by f.codigoempresa, f.chapafunc, o.day;

-- 2. Absences touching the period: vacations, HR leaves, scheduling-side absences. Both ends inclusive, null end = open.
with p as (select date '2026-12-16' ini, date '2026-12-31' fim from dual),
x as (
  select fe.codintfunc, 'VACATION' kind, fe.gozoinifer d1, fe.gozofinfer d2, cast(null as varchar2(60)) reason
  from globus45.flp_ferias fe where fe.statusferias = 'N'
  union all
  select a.codintfunc, 'LEAVE', a.dtafast, a.dtretafast, c.desccondi
  from globus45.flp_afastados a left join globus45.flp_condicao c on c.codcondi = a.codcondi
  union all
  select e.cod_funcafastado, 'OFF_ROSTER', e.dat_inicio, e.dat_fim, t.desc_tipoafast
  from globus45.t_esc_afastamento e left join globus45.t_esc_tipoafastamento t on t.cod_tipo_afast = e.cod_tipo_afast
)
select f.codigoempresa, ltrim(f.chapafunc, '0') code, x.kind,
       to_char(x.d1, 'YYYY-MM-DD') starts, to_char(x.d2, 'YYYY-MM-DD') ends, x.reason, f.situacaofunc
from x
join globus45.flp_funcionarios f on f.codintfunc = x.codintfunc
cross join p
where f.codigoempresa in (7, 9) and f.situacaofunc <> 'D'
  and x.d1 <= p.fim and (x.d2 is null or x.d2 >= p.ini)
order by f.codigoempresa, f.chapafunc, x.d1;
