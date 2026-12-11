/**
 * Deterministic Kahn's topological sort for DAG steps.
 * Edge convention in SkillLedger: (downstream)-[:DEPENDS_ON]->(prerequisite).
 * Therefore prerequisites must execute BEFORE downstream steps.
 */
export function topologicalOrderSteps<T extends { stepId: string; prereqIds: string[]; score?: number }>(
  steps: T[]
): Array<T & { topoOrder: number }> {
  const byId = new Map<string, T>();
  for (const s of steps) {
    byId.set(s.stepId, s);
  }

  // inDegree[id] = number of prerequisites inside `steps` that `id` depends on
  const inDegree = new Map<string, number>();
  // dependents[prereqId] = list of downstream stepIds that depend on prereqId
  const dependents = new Map<string, string[]>();

  for (const s of steps) {
    inDegree.set(s.stepId, 0);
    dependents.set(s.stepId, []);
  }

  for (const s of steps) {
    const seen = new Set<string>();
    for (const prereq of s.prereqIds) {
      if (prereq !== s.stepId && byId.has(prereq) && !seen.has(prereq)) {
        seen.add(prereq);
        inDegree.set(s.stepId, (inDegree.get(s.stepId) ?? 0) + 1);
        dependents.get(prereq)!.push(s.stepId);
      }
    }
  }

  const queue: string[] = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(id);
  }
  queue.sort((a, b) => {
    const sa = byId.get(a)?.score ?? 0;
    const sb = byId.get(b)?.score ?? 0;
    if (sb !== sa) return sb - sa;
    return a.localeCompare(b);
  });

  const ordered: Array<T & { topoOrder: number }> = [];
  const visited = new Set<string>();

  while (queue.length > 0) {
    const current = queue.shift()!;
    if (visited.has(current)) continue;
    visited.add(current);

    const item = byId.get(current);
    if (item) {
      ordered.push({ ...item, topoOrder: ordered.length + 1 });
    }

    for (const dep of dependents.get(current) ?? []) {
      const nextDeg = (inDegree.get(dep) ?? 1) - 1;
      inDegree.set(dep, nextDeg);
      if (nextDeg <= 0 && !visited.has(dep)) {
        queue.push(dep);
      }
    }
  }

  // Fallback for any nodes left (only if an unexpected cycle exists)
  for (const s of steps) {
    if (!visited.has(s.stepId)) {
      ordered.push({ ...s, topoOrder: ordered.length + 1 });
    }
  }

  return ordered;
}
