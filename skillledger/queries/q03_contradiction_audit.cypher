MATCH (st:Step)-[gr:GROUNDED_IN]->(tr:TraceRun)
WHERE st.deprecated = false
  AND st.expect_status = 'PASS'
  AND tr.observed_status = 'FAIL'
OPTIONAL MATCH (downstream:Step)-[:DEPENDS_ON*1..4]->(st)
WHERE downstream.deprecated = false
OPTIONAL MATCH (st)-[rf:REQUIRES_FLAG]->(f:Flag)
WITH st, tr,
     [x IN collect(DISTINCT downstream.id) WHERE x IS NOT NULL] AS downstream_step_ids,
     min(rf.line_no) AS source_line
RETURN
  'CONTRADICTION_DRIFT' AS audit_type,
  st.skill_id AS skill_id,
  st.id AS step_id,
  st.title AS step_title,
  st.expect_status AS expect_status,
  tr.id AS trace_id,
  tr.observed_status AS observed_status,
  tr.exit_code AS exit_code,
  tr.error_code AS error_code,
  tr.command AS command,
  tr.notes AS notes,
  tr.executed_at AS executed_at,
  source_line,
  downstream_step_ids,
  size(downstream_step_ids) AS downstream_count
ORDER BY downstream_count DESC, st.skill_id ASC, st.id ASC, tr.executed_at DESC
LIMIT 100
