MATCH (c:Claim)
WHERE ($scope = 'all' OR $scope = '' OR c.scope = $scope)
OPTIONAL MATCH (st:Step)-[:ASSERTS]->(c)
OPTIONAL MATCH (newer:Claim)-[sup:SUPERSEDES]->(c)
WITH c,
     [x IN collect(DISTINCT st.id) WHERE x IS NOT NULL] AS asserted_by_steps,
     [x IN collect(DISTINCT st.skill_id) WHERE x IS NOT NULL] AS asserted_skill_ids,
     head([x IN collect(DISTINCT newer.id) WHERE x IS NOT NULL]) AS superseded_by,
     head([x IN collect(DISTINCT sup.at) WHERE x IS NOT NULL]) AS superseded_at,
     (c.valid_from <= $as_of AND (c.valid_to IS NULL OR $as_of < c.valid_to)) AS actually_valid_on,
     (c.recorded_at <= $as_of AND (c.closed_at IS NULL OR $as_of < c.closed_at)) AS agent_believed_on
RETURN
  c.id AS claim_id,
  c.scope AS scope,
  c.text AS text,
  c.valid_from AS valid_from,
  c.valid_to AS valid_to,
  c.recorded_at AS recorded_at,
  c.closed_at AS closed_at,
  c.grounding_score AS grounding_score,
  actually_valid_on,
  agent_believed_on,
  (actually_valid_on <> agent_believed_on) AS belief_gap,
  superseded_by,
  superseded_at,
  asserted_by_steps,
  asserted_skill_ids
ORDER BY belief_gap DESC, c.recorded_at ASC, c.id ASC
LIMIT 100
