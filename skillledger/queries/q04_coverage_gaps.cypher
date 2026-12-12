CALL {
  MATCH (st:Step)
  WHERE coalesce(st.deprecated, false) = false
  WITH st,
       EXISTS { MATCH (st)-[:EXEMPLIFIED_BY]->(:Example) } AS has_example,
       EXISTS { MATCH (st)-[:GROUNDED_IN]->(:TraceRun) } AS has_trace
  WHERE NOT has_example OR NOT has_trace
  RETURN
    'COVERAGE_GAP' AS audit_kind,
    CASE
      WHEN NOT has_example AND NOT has_trace THEN 'MISSING_BOTH'
      WHEN NOT has_example THEN 'MISSING_EXAMPLE'
      ELSE 'MISSING_TRACE'
    END AS gap_type,
    st.skill_id AS skill_id,
    st.id AS step_id,
    st.title AS step_title,
    st.kind AS step_kind,
    has_example,
    has_trace,
    null AS conflict_step_id,
    null AS conflict_skill_id,
    null AS severity,
    CASE
      WHEN NOT has_example AND NOT has_trace THEN 'Step has no runnable Example and no TraceRun grounding'
      WHEN NOT has_example THEN 'Step has no runnable Example'
      ELSE 'Step has no TraceRun grounding'
    END AS reason
  LIMIT 100
  UNION ALL
  MATCH (st:Step)-[cw:CONFLICTS_WITH]->(other:Step)
  WHERE coalesce(st.deprecated, false) = false
    AND coalesce(other.deprecated, false) = false
    AND (st.id < other.id OR NOT EXISTS { MATCH (other)-[:CONFLICTS_WITH]->(st) })
  RETURN
    'CONFLICT_PAIR' AS audit_kind,
    'CONFLICT_PAIR' AS gap_type,
    st.skill_id AS skill_id,
    st.id AS step_id,
    st.title AS step_title,
    st.kind AS step_kind,
    EXISTS { MATCH (st)-[:EXEMPLIFIED_BY]->(:Example) } AS has_example,
    EXISTS { MATCH (st)-[:GROUNDED_IN]->(:TraceRun) } AS has_trace,
    other.id AS conflict_step_id,
    other.skill_id AS conflict_skill_id,
    cw.severity AS severity,
    cw.reason AS reason
  LIMIT 100
}
RETURN
  audit_kind,
  gap_type,
  skill_id,
  step_id,
  step_title,
  step_kind,
  has_example,
  has_trace,
  conflict_step_id,
  conflict_skill_id,
  severity,
  reason
ORDER BY audit_kind ASC, gap_type ASC, skill_id ASC, step_id ASC
LIMIT 100
