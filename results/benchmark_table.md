# SkillLedger Benchmark Results (Deterministic Relate v1.6.0 Run)

- **Tasks evaluated**: 30 (25 multi-hop + 5 single-step edge cases)
- **Fault audit scenarios**: 15 (TP=10, FP=0, FN=0, TN=5)
- **Embedding model**: `BAAI/bge-small-en-v1.5` (384-d local CPU ONNX, zero paid API keys)

| Strategy | Avg Prompt Tokens | Token Savings vs Flat | Prerequisite Closure Recall (%) | Drift / Contradiction F1 (%) | Avg Query Latency (ms) |
|---|---:|---:|---:|---:|---:|
| A. Flat Whole-Skill Markdown Injection | 2808.0 | 0.0% | 100.0% | 0.0% | 0.0 |
| B. Vector-Only Top-k Retrieval (k=4, no graph) | 416.8 | 85.16% | 63.34% | 0.0% | 1.21 |
| C. SkillLedger Hybrid RRF + DEPENDS_ON*0..5 + Topo Sort + Audit | 813.6 | 71.03% | 100.0% | 100.0% | 6.27 |
| D. SkillLedger Hybrid RRF + DEPENDS_ON*0..5 + Topo Sort + TOON Packet | 531.3 | 81.08% | 100.0% | 100.0% | 6.51 |

## Honest Edge-Case Breakdown

| Subset | Tasks | Vector-Only Recall (%) | SkillLedger Recall (%) | Vector-Only Avg Tokens | SkillLedger Avg Tokens |
|---|---:|---:|---:|---:|---:|
| Single-step (0 prerequisites) | 5 | 100.0% | 100.0% | 396.2 | 594.0 |
| Multi-hop prerequisite chains | 25 | 56.0% | 100.0% | — | — |

> On single-step tasks with zero prerequisites, Vector-Only (k=4) matches SkillLedger recall without graph expansion; SkillLedger's graph closure primarily drives gains on multi-hop prerequisite chains and contract drift detection.
