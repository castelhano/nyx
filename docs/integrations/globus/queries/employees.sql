-- Globus staff queries, checked 2026-12-03 (docs/integrations/globus/employees.md).
-- Companies 7 (RC Jd Vitoria) and 9 (VP Rod Parque). nyx Employee.code = ltrim(CHAPAFUNC, '0').

-- 1. Staff register with status, current function and termination: the whole sync source (~1k rows)
select f.codintfunc,
       f.codigoempresa,
       ltrim(f.chapafunc, '0')  code,
       f.nomecompletofunc,
       f.situacaofunc,                       -- A active, F on leave, D terminated
       f.dtadmfunc,
       q.dtdesligquita,                      -- D only
       q.codmtdeslig,
       h.codfuncao,                          -- 240 = MOTORISTA
       fn.descfuncao,
       cpf.nrdocto              cpf
from globus45.flp_funcionarios f
left join globus45.flp_historicosalarial h
       on h.codintfunc = f.codintfunc and h.statushistsal = 'N'
      and h.dthistsal = (select max(z.dthistsal) from globus45.flp_historicosalarial z
                         where z.codintfunc = f.codintfunc and z.statushistsal = 'N' and z.dthistsal <= sysdate)
left join globus45.flp_funcao fn on fn.codfuncao = h.codfuncao
left join globus45.flp_quitacao q on q.codintfunc = f.codintfunc and q.statusquita = 'N'
left join globus45.flp_documentos cpf on cpf.codintfunc = f.codintfunc and cpf.tipodocto = 'CPF'
where f.codigoempresa in (7, 9);

-- 2. Open leaves (the reason behind SITUACAOFUNC = 'F')
select f.codigoempresa, ltrim(f.chapafunc, '0') code, a.dtafast, a.dtprevretorno, a.codcondi, c.desccondi
from globus45.flp_afastados a
join globus45.flp_funcionarios f on f.codintfunc = a.codintfunc
left join globus45.flp_condicao c on c.codcondi = a.codcondi
where f.codigoempresa in (7, 9) and a.dtretafast is null
order by a.dtafast;

-- 3. Work shift (1P / 2P / 3P) from the scheduling module
select ltrim(f.chapafunc, '0') code,
       case when p.flg_turno1 = 'S' then '1P'
            when p.flg_turno2 = 'S' then '2P'
            when p.flg_turno3 = 'S' then '3P'
            when p.flg_turno4 = 'S' then '4P' end shift
from globus45.t_esc_paramfunc p
join globus45.flp_funcionarios f on f.codintfunc = p.cod_func
where f.codigoempresa in (7, 9) and f.situacaofunc <> 'D';

-- 4. Driving licence and collective-transport course (DTDOCTO read as expiry, unconfirmed)
select ltrim(f.chapafunc, '0') code, d.tipodocto, d.nrdocto, d.cnhcatdocto, d.dtdocto
from globus45.flp_documentos d
join globus45.flp_funcionarios f on f.codintfunc = d.codintfunc
where f.codigoempresa in (7, 9) and f.situacaofunc <> 'D' and d.tipodocto in ('CNH', 'VEIC');

-- 5. Vacations from 30 days ago on (valid rows only)
select ltrim(f.chapafunc, '0') code, fe.gozoinifer, fe.gozofinfer, fe.diasgozofer
from globus45.flp_ferias fe
join globus45.flp_funcionarios f on f.codintfunc = fe.codintfunc
where f.codigoempresa in (7, 9) and fe.statusferias = 'N' and fe.gozofinfer >= sysdate - 30
order by fe.gozoinifer;
