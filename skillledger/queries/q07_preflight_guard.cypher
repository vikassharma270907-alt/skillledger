MATCH (t:Tool)
WHERE ($tool_id <> '' AND t.id = $tool_id)
   OR (
        $binary <> ''
        AND toLower(t.binary) = toLower($binary)
        AND ($subcommand = '' OR toLower(coalesce(t.subcommand, '')) = toLower($subcommand))
      )
OPTIONAL MATCH (t)-[:HAS_FLAG]->(f:Flag)
OPTIONAL MATCH (st:Step)-[:USES_TOOL]->(t)
WHERE coalesce(st.deprecated, false) = false
OPTIONAL MATCH (st)-[gr:GROUNDED_IN]->(tr:TraceRun)
OPTIONAL MATCH (st)-[d:DEPENDS_ON*1..3]->(pr:Step)
WHERE coalesce(pr.deprecated, false) = false
WITH t,
     [x IN collect(DISTINCT CASE WHEN f IS NOT NULL THEN {
       id: f.id,
       name: f.name,
       short_name: f.short_name,
       syntax: f.syntax,
       value_type: f.value_type,
       required: coalesce(f.required, false),
       live_status: f.live_status,
       replacement_flag: f.replacement_flag,
       description: f.description
     } END) WHERE x IS NOT NULL] AS tool_flags,
     [x IN collect(DISTINCT CASE WHEN st IS NOT NULL THEN {
       step_id: st.id,
       skill_id: st.skill_id,
       title: st.title,
       kind: st.kind,
       expect_status: st.expect_status
     } END) WHERE x IS NOT NULL] AS linked_steps,
     [x IN collect(DISTINCT CASE WHEN tr IS NOT NULL THEN {
       trace_id: tr.id,
       step_id: st.id,
       observed_status: tr.observed_status,
       exit_code: tr.exit_code,
       error_code: tr.error_code,
       command: tr.command,
       notes: tr.notes,
       executed_at: tr.executed_at
     } END) WHERE x IS NOT NULL] AS trace_runs,
     [x IN collect(DISTINCT CASE WHEN pr IS NOT NULL THEN {
       step_id: pr.id,
       skill_id: pr.skill_id,
       title: pr.title,
       kind: pr.kind
     } END) WHERE x IS NOT NULL] AS upstream_gates
RETURN
  t.id AS tool_id,
  t.binary AS binary,
  t.subcommand AS subcommand,
  t.live_status AS tool_live_status,
  t.summary AS tool_summary,
  tool_flags,
  linked_steps,
  trace_runs,
  upstream_gates
ORDER BY t.id ASC
LIMIT 25
