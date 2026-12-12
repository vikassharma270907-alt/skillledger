MATCH (st:Step {id: $step_id})
MATCH (sk:Skill {id: st.skill_id})
OPTIONAL MATCH (st)-[dep:DEPENDS_ON*1..4]->(pr:Step)
WHERE coalesce(pr.deprecated, false) = false
OPTIONAL MATCH (down:Step)-[:DEPENDS_ON*1..3]->(st)
WHERE coalesce(down.deprecated, false) = false
OPTIONAL MATCH (st)-[ut:USES_TOOL]->(t:Tool)
OPTIONAL MATCH (st)-[rf:REQUIRES_FLAG]->(f:Flag)
OPTIONAL MATCH (st)-[:EXEMPLIFIED_BY]->(ex:Example)
OPTIONAL MATCH (st)-[gr:GROUNDED_IN]->(tr:TraceRun)
OPTIONAL MATCH (st)-[:ASSERTS]->(c:Claim)
OPTIONAL MATCH (newer:Claim)-[sup:SUPERSEDES]->(c)
OPTIONAL MATCH (st)-[cw:CONFLICTS_WITH]-(other:Step)
RETURN
  st.id AS step_id,
  st.skill_id AS skill_id,
  sk.name AS skill_name,
  st.title AS title,
  st.kind AS kind,
  st.expect_status AS expect_status,
  coalesce(st.deprecated, false) AS deprecated,
  st.token_cost AS token_cost,
  [x IN collect(DISTINCT CASE WHEN pr IS NOT NULL THEN {
    step_id: pr.id,
    skill_id: pr.skill_id,
    title: pr.title,
    kind: pr.kind,
    expect_status: pr.expect_status
  } END) WHERE x IS NOT NULL] AS prerequisites,
  [x IN collect(DISTINCT CASE WHEN down IS NOT NULL THEN {
    step_id: down.id,
    skill_id: down.skill_id,
    title: down.title,
    kind: down.kind
  } END) WHERE x IS NOT NULL] AS downstream_dependents,
  [x IN collect(DISTINCT CASE WHEN t IS NOT NULL THEN {
    id: t.id,
    binary: t.binary,
    subcommand: t.subcommand,
    live_status: t.live_status,
    role: ut.role
  } END) WHERE x IS NOT NULL] AS tools,
  [x IN collect(DISTINCT CASE WHEN f IS NOT NULL THEN {
    id: f.id,
    name: f.name,
    syntax: f.syntax,
    live_status: f.live_status,
    replacement_flag: f.replacement_flag,
    documented_syntax: rf.documented_syntax,
    line_no: rf.line_no
  } END) WHERE x IS NOT NULL] AS flags,
  [x IN collect(DISTINCT CASE WHEN ex IS NOT NULL THEN {
    id: ex.id,
    title: ex.title,
    command: ex.command,
    exit_code: ex.exit_code
  } END) WHERE x IS NOT NULL] AS examples,
  [x IN collect(DISTINCT CASE WHEN tr IS NOT NULL THEN {
    id: tr.id,
    observed_status: tr.observed_status,
    exit_code: tr.exit_code,
    error_code: tr.error_code,
    command: tr.command,
    notes: tr.notes,
    executed_at: tr.executed_at
  } END) WHERE x IS NOT NULL] AS traces,
  [x IN collect(DISTINCT CASE WHEN c IS NOT NULL THEN {
    id: c.id,
    scope: c.scope,
    text: c.text,
    valid_to: c.valid_to,
    closed_at: c.closed_at,
    superseded_by: newer.id,
    superseded_at: sup.at
  } END) WHERE x IS NOT NULL] AS claims,
  [x IN collect(DISTINCT CASE WHEN other IS NOT NULL THEN {
    step_id: other.id,
    skill_id: other.skill_id,
    title: other.title,
    reason: cw.reason,
    severity: cw.severity
  } END) WHERE x IS NOT NULL] AS conflicts
LIMIT 1
