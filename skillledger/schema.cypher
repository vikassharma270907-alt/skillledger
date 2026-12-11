// SkillLedger — Relate v1.6.0 Cypher 25 Schema DDL
// 7 node labels, 7 uniqueness constraints, 3 range indexes, 1 vector index, 1 fulltext index

CREATE CONSTRAINT skill_id IF NOT EXISTS FOR (s:Skill) REQUIRE s.id IS UNIQUE;
CREATE CONSTRAINT step_id IF NOT EXISTS FOR (st:Step) REQUIRE st.id IS UNIQUE;
CREATE CONSTRAINT tool_id IF NOT EXISTS FOR (t:Tool) REQUIRE t.id IS UNIQUE;
CREATE CONSTRAINT flag_id IF NOT EXISTS FOR (f:Flag) REQUIRE f.id IS UNIQUE;
CREATE CONSTRAINT example_id IF NOT EXISTS FOR (e:Example) REQUIRE e.id IS UNIQUE;
CREATE CONSTRAINT claim_id IF NOT EXISTS FOR (c:Claim) REQUIRE c.id IS UNIQUE;
CREATE CONSTRAINT trace_id IF NOT EXISTS FOR (tr:TraceRun) REQUIRE tr.id IS UNIQUE;

CREATE INDEX step_skill IF NOT EXISTS FOR (st:Step) ON (st.skill_id);
CREATE INDEX flag_status IF NOT EXISTS FOR (f:Flag) ON (f.live_status);
CREATE INDEX trace_status IF NOT EXISTS FOR (tr:TraceRun) ON (tr.observed_status);

CREATE VECTOR INDEX step_embedding IF NOT EXISTS FOR (st:Step) ON (st.embedding) WITH [st.deprecated] OPTIONS {indexConfig: {`vector.dimensions`: 384, `vector.similarity_function`: 'cosine'}};
CREATE FULLTEXT INDEX step_fulltext IF NOT EXISTS FOR (st:Step) ON EACH [st.title, st.instruction, st.done_criteria] OPTIONS {indexConfig: {`fulltext.analyzer`: 'standard-no-stop-words'}};
