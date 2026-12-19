-- Boardings of the given operators in a time range, for the line demand review.
-- Checked 2026-12-18 against Rápido (22) and Vpar (23), 2026-12-17.
--
-- Differences from the outside extractor (prodata_extractor/extrator_utilizacçoes.py):
--   * returns CUVP_ID (the validation's key) and ids instead of descriptions;
--   * operator filter in SQL;
--   * dates in and out as text, so the Node process time zone doesn't matter (access.md → Time zone);
--   * no join with APPLICATIONS / BOARDINGSTATUS / TRANSPORTPROVIDERS: their values are in schema/domains.md.
--
-- Binds: :from, :to as 'YYYY-MM-DD HH24:MI:SS' (to is exclusive). The operator list goes in the SQL
-- as numbers built by the code (node-oracledb has no array bind for IN).

select h.CUVP_ID                                         as id,
       to_char(h.CU_DATETIME, 'YYYY-MM-DD HH24:MI:SS')  as validated_at,
       h.CU_TPID                                         as operator_id,
       h.CU_VEHID                                        as vehicle,
       dt.LD_DESCSHORT                                   as line,
       u.LDR_ID                                          as direction,  -- 0 IDA, 1 VOLTA
       h.UDTM_ID                                         as validator_trip,
       h.BS_ID                                           as boarding_status,
       h.APP_ID                                          as application
  from CUIABA.CARDUSAGEVALIDPASSENGERS h
  join CUIABA.LINEDETAILS dt     on dt.LD_ID   = h.LD_ID
  join CUIABA.USAGEDATATRIPMT u  on u.UDTM_ID  = h.UDTM_ID
 where h.CUT_ID  = 1
   and h.BS_ID  in (0, 1, 6)
   and h.CU_TPID in (22, 23)
   and h.CU_DATETIME >= to_date(:from, 'YYYY-MM-DD HH24:MI:SS')
   and h.CU_DATETIME <  to_date(:to,   'YYYY-MM-DD HH24:MI:SS')
 order by h.CU_VEHID, h.CU_DATETIME
