CALL {
  MATCH (st:Step)-[rf:REQUIRES_FLAG]->(f:Flag)
  WHERE st.deprecated = false
    AND (f.live_status <> 'active' OR (rf.documented_syntax <> coalesce(f.syntax, f.flag_name, f.name) AND rf.documented_syntax <> coalesce(f.flag_name, f.name)))
  OPTIONAL MATCH (t:Tool {id: f.tool_id})
  RETURN
    'FLAG_DRIFT' AS drift_type,
    st.skill_id AS skill_id,
    st.id AS step_id,
    st.title AS step_title,
    t.id AS tool_id,
    f.id AS flag_id,
    coalesce(f.flag_name, f.name) AS flag_name,
    f.live_status AS live_status,
    f.replacement_flag AS replacement_flag,
    rf.documented_syntax AS documented_syntax,
    rf.line_no AS source_line,
    CASE
      WHEN f.live_status <> 'active' THEN 'Flag live_status is ' + f.live_status
      ELSE 'Documented syntax ' + rf.documented_syntax + ' differs from canonical syntax ' + coalesce(f.syntax, f.flag_name, f.name)
    END AS reason
  LIMIT 100
  UNION ALL
  MATCH (st:Step)-[:USES_TOOL]->(t:Tool)-[:HAS_FLAG]->(f:Flag)
  WHERE st.deprecated = false
    AND f.required = true
    AND f.live_status = 'active'
    AND NOT EXISTS {
      MATCH (st)-[:REQUIRES_FLAG]->(f)
    }
  RETURN
    'UNDOCUMENTED_REQUIRED_FLAG' AS drift_type,
    st.skill_id AS skill_id,
    st.id AS step_id,
    st.title AS step_title,
    t.id AS tool_id,
    f.id AS flag_id,
    coalesce(f.flag_name, f.name) AS flag_name,
    f.live_status AS live_status,
    f.replacement_flag AS replacement_flag,
    null AS documented_syntax,
    null AS source_line,
    'Required active flag ' + coalesce(f.flag_name, f.name) + ' on tool ' + t.id + ' is omitted in step ' + st.id AS reason
  LIMIT 100
}
RETURN
  drift_type,
  skill_id,
  step_id,
  step_title,
  tool_id,
  flag_id,
  flag_name,
  live_status,
  replacement_flag,
  documented_syntax,
  source_line,
  reason
ORDER BY drift_type ASC, skill_id ASC, step_id ASC, flag_id ASC
LIMIT 100
