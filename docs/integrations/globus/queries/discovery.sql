-- Globus catalog discovery (Oracle 19c). Read-only queries over the data dictionary,
-- used to find and map tables (docs/integrations/globus/schema/README.md).
-- ALL_* views show only what the connected user can read.
-- Replace :owner, :table, :pattern before running; patterns are upper case with % wildcards.

-- 1. Schemas the user can see, by number of tables
select owner, count(*) tables
from all_tables
group by owner
order by tables desc;

-- 2. Tables of a schema, with the optimizer's row estimate and comment
select t.table_name, t.num_rows, t.last_analyzed, c.comments
from all_tables t
left join all_tab_comments c on c.owner = t.owner and c.table_name = t.table_name
where t.owner = :owner
order by t.table_name;

-- 3. Find tables by name or comment
select t.owner, t.table_name, t.num_rows, c.comments
from all_tables t
left join all_tab_comments c on c.owner = t.owner and c.table_name = t.table_name
where t.table_name like :pattern
   or upper(c.comments) like :pattern
order by t.owner, t.table_name;

-- 4. Find columns by name or comment (e.g. '%LINHA%')
select c.owner, c.table_name, c.column_name, c.data_type, cc.comments
from all_tab_columns c
left join all_col_comments cc
  on cc.owner = c.owner and cc.table_name = c.table_name and cc.column_name = c.column_name
where c.column_name like :pattern
   or upper(cc.comments) like :pattern
order by c.owner, c.table_name, c.column_id;

-- 5. Columns of one table
select c.column_id, c.column_name, c.data_type, c.data_length, c.data_precision, c.data_scale,
       c.nullable, cc.comments
from all_tab_columns c
left join all_col_comments cc
  on cc.owner = c.owner and cc.table_name = c.table_name and cc.column_name = c.column_name
where c.owner = :owner and c.table_name = :table
order by c.column_id;

-- 6. Primary and unique keys of one table
select k.constraint_name, k.constraint_type, kc.column_name, kc.position
from all_constraints k
join all_cons_columns kc on kc.owner = k.owner and kc.constraint_name = k.constraint_name
where k.owner = :owner and k.table_name = :table and k.constraint_type in ('P', 'U')
order by k.constraint_name, kc.position;

-- 7. Foreign keys going out of one table
select fk.constraint_name, fc.column_name, pk.owner ref_owner, pk.table_name ref_table, pc.column_name ref_column
from all_constraints fk
join all_cons_columns fc on fc.owner = fk.owner and fc.constraint_name = fk.constraint_name
join all_constraints pk on pk.owner = fk.r_owner and pk.constraint_name = fk.r_constraint_name
join all_cons_columns pc on pc.owner = pk.owner and pc.constraint_name = pk.constraint_name and pc.position = fc.position
where fk.owner = :owner and fk.table_name = :table and fk.constraint_type = 'R'
order by fk.constraint_name, fc.position;

-- 8. Foreign keys coming into one table
select fk.owner, fk.table_name, fk.constraint_name, fc.column_name
from all_constraints pk
join all_constraints fk on fk.r_owner = pk.owner and fk.r_constraint_name = pk.constraint_name
join all_cons_columns fc on fc.owner = fk.owner and fc.constraint_name = fk.constraint_name
where pk.owner = :owner and pk.table_name = :table and fk.constraint_type = 'R'
order by fk.table_name, fk.constraint_name, fc.position;

-- 9. Views (Globus may expose data through them)
select owner, view_name
from all_views
where owner = :owner
order by view_name;

-- 10. Sample rows, always limited (names can't be binds: write OWNER.TABLE in place)
select * from OWNER.TABLE fetch first 20 rows only;
