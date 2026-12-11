CALL {
  WITH $q_vec AS q_vec, $k AS k
  MATCH (st:Step)
  SEARCH st IN (VECTOR INDEX step_embedding FOR q_vec WHERE st.deprecated = false LIMIT k)
  SCORE AS v_score
  WITH st, v_score
  ORDER BY v_score DESC
  LIMIT 50
  WITH collect({node: st, score: v_score}) AS v_nodes
  UNWIND range(0, size(v_nodes) - 1) AS idx
  RETURN v_nodes[idx].node AS seed, 1.0 / (60 + idx + 1) AS rrf_part
  LIMIT 50
  UNION ALL
  WITH $q_text AS q_text, $k AS k
  MATCH (st:Step)
  SEARCH st IN (FULLTEXT INDEX step_fulltext FOR q_text LIMIT k)
  SCORE AS f_score
  WHERE st.deprecated = false
  WITH st, f_score
  ORDER BY f_score DESC
  LIMIT 50
  WITH collect({node: st, score: f_score}) AS f_nodes
  UNWIND range(0, size(f_nodes) - 1) AS idx
  RETURN f_nodes[idx].node AS seed, 1.0 / (60 + idx + 1) AS rrf_part
  LIMIT 50
}
WITH seed, sum(rrf_part) AS rrf_score
ORDER BY rrf_score DESC
LIMIT $top_seeds
MATCH (seed)-[:DEPENDS_ON*0..5]->(req:Step)
WHERE req.deprecated = false
WITH req, max(rrf_score) AS seed_score, collect(DISTINCT seed.id) AS matched_by_seeds
MATCH (sk:Skill {id: req.skill_id})
OPTIONAL MATCH (req)-[d:DEPENDS_ON]->(dep:Step)
WHERE dep.deprecated = false
OPTIONAL MATCH (req)-[ut:USES_TOOL]->(t:Tool)
OPTIONAL MATCH (req)-[rf:REQUIRES_FLAG]->(f:Flag)
OPTIONAL MATCH (req)-[:EXEMPLIFIED_BY]->(ex:Example)
RETURN
  req.id AS step_id,
  req.skill_id AS skill_id,
  sk.name AS skill_name,
  sk.total_tokens AS skill_total_tokens,
  req.title AS title,
  req.kind AS kind,
  req.order AS step_order,
  req.instruction AS instruction,
  req.done_criteria AS done_criteria,
  req.expect_status AS expect_status,
  req.token_cost AS token_cost,
  seed_score,
  matched_by_seeds,
  [x IN collect(DISTINCT CASE WHEN dep IS NOT NULL THEN {from: req.id, to: dep.id, kind: d.kind, reason: d.reason} END) WHERE x IS NOT NULL] AS prereqs,
  [x IN collect(DISTINCT CASE WHEN t IS NOT NULL THEN {id: t.id, binary: t.binary, subcommand: t.subcommand, live_status: t.live_status, role: ut.role} END) WHERE x IS NOT NULL] AS tools,
  [x IN collect(DISTINCT CASE WHEN f IS NOT NULL THEN {id: f.id, name: f.name, short_name: f.short_name, live_status: f.live_status, replacement_flag: f.replacement_flag, documented_syntax: rf.documented_syntax, line_no: rf.line_no} END) WHERE x IS NOT NULL] AS flags,
  [x IN collect(DISTINCT CASE WHEN ex IS NOT NULL THEN {id: ex.id, title: ex.title, command: ex.command, expected_output: ex.expected_output, exit_code: ex.exit_code} END) WHERE x IS NOT NULL] AS examples
ORDER BY seed_score DESC, req.skill_id ASC, req.order ASC
LIMIT 60
