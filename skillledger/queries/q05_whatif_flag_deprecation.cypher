MATCH (f:Flag {id: $flag_id})
MATCH (direct:Step)-[rf:REQUIRES_FLAG]->(f)
WHERE direct.deprecated = false
MATCH p = (affected:Step)-[:DEPENDS_ON*0..5]->(direct)
WHERE affected.deprecated = false
WITH f, affected,
     min(length(p)) AS hop_distance,
     collect(DISTINCT direct.id) AS direct_step_ids,
     min(rf.line_no) AS source_line,
     head(collect(DISTINCT rf.documented_syntax)) AS documented_syntax
RETURN
  CASE WHEN hop_distance = 0 THEN 'DIRECT_PATCH_REQUIRED' ELSE 'TRANSITIVE_REVIEW' END AS impact_tier,
  affected.id AS step_id,
  affected.skill_id AS skill_id,
  affected.title AS step_title,
  head(direct_step_ids) AS direct_step_id,
  direct_step_ids,
  f.id AS flag_id,
  coalesce(f.flag_name, f.name) AS flag_name,
  f.live_status AS flag_live_status,
  f.replacement_flag AS replacement_flag,
  documented_syntax,
  source_line,
  hop_distance
ORDER BY hop_distance ASC, affected.skill_id ASC, affected.id ASC
LIMIT 100
