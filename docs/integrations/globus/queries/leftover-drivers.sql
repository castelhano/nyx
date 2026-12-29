-- Drivers left out of the daily roster on a day (the "sobra"), as in the Globus report
-- "Funcionarios fora da escala diaria". Checked 2026-12-29: company 9, 2027-01-04, 15 / 15 with the
-- same reason. Set the company and the day in `p`.
-- The day's roster must have been generated already (see the second query): before that, everyone
-- comes out as left over.

with p as (select 9 empresa, date '2027-01-04' dia from dual),
drivers as (
  select f.codintfunc, f.chapafunc, f.nomefunc
  from p
  join globus45.flp_funcionarios f on f.codigoempresa = p.empresa and f.situacaofunc <> 'D'
  join globus45.flp_historicosalarial h
    on h.codintfunc = f.codintfunc and h.statushistsal = 'N' and h.codfuncao = 240
   and h.dthistsal = (select max(z.dthistsal) from globus45.flp_historicosalarial z
                      where z.codintfunc = f.codintfunc and z.statushistsal = 'N' and z.dthistsal <= sysdate)
),
-- read once: checked per driver, VW_FOLGAS makes the query take minutes
unavailable as (
  select /*+ materialize */ s.cod_motorista codintfunc
  from p join globus45.t_esc_servicodiaria s on s.dat_escala = p.dia where s.cod_motorista is not null
  union all
  select v.cod_func from p join globus45.vw_folgas v on v.data = p.dia
  union all
  select x.codintfunc from p join globus45.flp_ferias x
    on x.statusferias = 'N' and p.dia between x.gozoinifer and x.gozofinfer
  union all
  select x.codintfunc from p join globus45.flp_afastados x
    on x.dtafast <= p.dia and (x.dtretafast is null or x.dtretafast >= p.dia)
  union all
  select x.cod_funcafastado from p join globus45.t_esc_afastamento x
    on x.dat_inicio <= p.dia and (x.dat_fim is null or x.dat_fim >= p.dia)
)
select d.chapafunc, d.nomefunc,
       case when t.flg_turno1 = 'S' then '1P' when t.flg_turno2 = 'S' then '2P'
            when t.flg_turno3 = 'S' then '3P' when t.flg_turno4 = 'S' then '4P' end turno,
       case when exists (select 1 from globus45.t_esc_servicopadrao s where s.cod_motorista = d.codintfunc)
              or exists (select 1 from globus45.t_esc_servicopadrao s where s.cod_folgamot = d.codintfunc)
            then 'SEM ESCALA DIARIA' else 'SEM ESCALA PADRAO' end motivo
from drivers d
left join globus45.t_esc_paramfunc t on t.cod_func = d.codintfunc
where d.codintfunc not in (select u.codintfunc from unavailable u where u.codintfunc is not null)
order by d.chapafunc;

-- Is the day generated, and which of its services have no driver yet
select l.codigolinha, s.cod_servdiaria, s.cod_intturno, s.hor_inicio_servico, s.hor_fim_servico, s.cod_motorista, s.cod_veic
from globus45.t_esc_servicodiaria s
join globus45.t_esc_escaladiaria e on e.dat_escala = s.dat_escala and e.cod_intescala = s.cod_intescala
join globus45.bgm_cadlinhas l on l.codintlinha = e.cod_intlinha
where s.dat_escala = date '2027-01-04' and l.codigoempresa = 9 and s.cod_motorista is null
order by s.hor_inicio_servico;
