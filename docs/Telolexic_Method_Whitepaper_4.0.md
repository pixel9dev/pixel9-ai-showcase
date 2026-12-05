# The Telolexic Method 4.0: Inverse-Recursive Code Property Graph Verification and Closed-Loop Self-Healing for Autonomous Software Synthesis

**Udimudi Naga Raju**, *Pixel9 Studios*  
*Principal Architect & Research Director, Pixel9 AI / Telolexic Audit Protocol (TAP)*  
*Technical Report Series · Email: studios@pixel9.in | Web: www.pixel9.in*  
*DOI: 10.5281/zenodo.19555956 · December 2026*

---

### **Abstract**

Autoregressive code synthesis models generate programs in forward chronological order:

$$P(S) = \prod_{t=1}^n P(s_t \mid s_{<t})$$

While syntactically fluent, forward decoding frequently emits ungrounded identifiers, orphaned helper subgraphs, static type errors, unbounded loops, and unsafe dynamic code execution (`eval`/`new Function`). Syntax-only parsers accept all of these defects silently, while naive regex heuristics reject clean modern language constructs at prohibitive false-positive rates.

This technical report formalizes **The Telolexic Method 4.0 (TAP-4.0)**, a pre-commit verification and self-healing architecture for software synthesis implemented in **Pixel9 AI**. Rather than checking identifiers in isolation, TAP-4.0 models a program as an attributed Code Property Graph $\mathcal{G}_{\text{CPG}} = (V, E_{\text{ddg}}, E_{\text{cdg}}, E_{\text{inherit}}, V_{\text{term}}, \tau)$, anchors terminal sinks $V_{\text{term}}$ (exported declarations, return/throw sinks, and external side-effect calls), and traverses backward via reverse Breadth-First Search to compute the exact **Backward Reachability Cone** $\mathcal{R}^-(V_{\text{term}})$. Paired with brace-scoped static contract checking (`verifyFormalContracts`), optional TypeScript Compiler API `TypeChecker` diagnostics, and a runtime test oracle (`TerminalTestRunnerValidator`), TAP-4.0 separates decidable static grounding from semantic runtime verification without claiming unattainable "zero-hallucination" guarantees.

On a published, reproducible **80-module evaluation corpus** (`benchmarks/dataset/tap_eval_corpus.json`: 40 clean idiomatic controls + 40 injected defect modules), **TAP-4.0 Full (+ TypeChecker)** achieves **100.0% accuracy, 100.0% precision, 100.0% recall, and 0.0% False Rejection Rate** at `2.91 ms` mean latency (`6.48 ms` p95), while **TAP-4.0 Fast-Path** achieves **96.3% accuracy and 0.0% False Rejection Rate** at `0.29 ms` mean latency (`0.60 ms` p95)—outperforming a SyntaxOnly baseline (`0.0%` recall), a naive regex baseline (`100.0%` false rejection rate), and a local ref-count AST ablation (`50.0%` vs `100.0%` node-level dead-subgraph recall).

*Index Terms*—Telolexic Audit Protocol (TAP-4.0), Inverse-Recursive Auditing, Backward Reachability Cone, Code Property Graph (CPG), Exigenesis Subgraph Pruning, Formal Loop Termination Contracts, Closed-Loop Self-Healing.

---

## I. INTRODUCTION & EXPLICIT SOUNDNESS BOUNDARIES

### A. Why Forward Generation Breaks & Why Unqualified "Zero-Hallucination" Claims Fail
Autoregressive transformers generate code left-to-right conditioned on prior tokens. A single ungrounded symbol or unreachable helper early in generation can propagate into downstream expressions. However, **static program verification cannot solve arbitrary domain semantics**: a syntactically and type-valid function returning `a - b` where requirements ask for `a + b` will pass any static symbol or type check.

Accordingly, TAP-4.0 replaces broad marketing claims with an **explicit two-tier verification boundary**:
1. **Tier 1 — Decidable Static CPG & Execution Contract Verification (`TelolexicAuditorAST` + `verifyFormalContracts`)**: Proves lexical/import symbol grounding, absence of disconnected dead subgraphs outside $\mathcal{R}^-(V_{\text{term}})$, static type assignability, and absence of static infinite-loop / `eval` / zero-division hazards.
2. **Tier 2 — Closed-Loop Runtime Test Oracle (`TerminalTestRunnerValidator` + `SelfHealingService`)**: Executes workspace test suites (Jest/Mocha, TypeScript, Pytest, Go, Cargo), converts compiler and test tracebacks into deterministic repair coordinates (`IRepairVector`), and reverts regressive thrashing via workspace snapshots.

---

## II. PRECISE MATHEMATICAL FORMULATION OF TAP-4.0

### Definition 1: Program Dependence & Causal Graph ($\mathcal{G}_{\text{CPG}}$)
Given a parsed TypeScript/JavaScript source file $S$, TAP-4.0 constructs a directed dependency graph:

$$\mathcal{G}_{\text{CPG}} = (V, E_{\text{ddg}}, E_{\text{cdg}}, E_{\text{inherit}}, V_{\text{term}}, \tau)$$

where:
- **$V$ (Declaration Vertices)**: Every variable, destructured pattern element, parameter, function, class, enum, catch binding, and runtime import in the hierarchical lexical scope tree $\mathcal{T}_{\text{scope}}$ (each tagged with byte span `[start, end]`, unique ID `name@line:col:idx`, and optional `isTypeOnly` / `isIgnoredUnused` flags).
- **$E_{\text{ddg}}$ (Data Dependence Edges)**: A directed edge $(u, v) \in E_{\text{ddg}}$ exists iff declaration $u$ is read inside:
  1. the initializer of declaration $v$,
  2. an assignment or mutation targeting $v$ (`v = expr`, `v += expr`, `v.push(u)`), or
  3. a `return`, `throw`, concise arrow body, or external side-effect call inside enclosing function/method owner $v$.
- **$E_{\text{cdg}}$ (Control Dependence Edges)**: A directed edge $(u, v) \in E_{\text{cdg}}$ exists iff identifier $u$ appears in the header/condition/iterable expression of an `if`, `while`, `for`, `for..of`, `for..in`, or `switch` statement whose controlled subtree mutates $v$ (`v = ...`, `v += ...`, `v++`) or contains a terminal `return`/`throw`/external call inside enclosing owner $v$. Furthermore, in `for (const x of iter)`, `iter` connects to loop binding `x`.
- **$E_{\text{inherit}}$ (Inheritance Edges)**: A directed edge $(u, v) \in E_{\text{inherit}}$ exists iff class $v$ extends base class $u$ (`class v extends u`).
- **$V_{\text{term}} \subseteq V$ (Terminal Anchors)**: Seeded with all `export` declarations (`export`, `export default`, `export { ... }`, `module.exports`), top-level external side-effect expressions, and (when an export-free utility module declares top-level functions/classes) top-level entry declarations.

### Definition 2: Backward Reachability Cone ($\mathcal{R}^-(V_{\text{term}})$)
Let $E = E_{\text{ddg}} \cup E_{\text{cdg}} \cup E_{\text{inherit}}$. Traversing in **reverse** along incoming edges $E^T = \{(v, u) \mid (u, v) \in E\}$ via Breadth-First Search rooted at $V_{\text{term}}$ yields:

$$\mathcal{R}^-(V_{\text{term}}) = \left\{ u \in V \;\middle|\; \exists \text{ path } (u = w_0, w_1, \dots, w_k \in V_{\text{term}}) \text{ with } (w_i, w_{i+1}) \in E \right\}$$

### Definition 3: Formal Anomaly Classification Theorems
1. **`PhysicsViolation` (Ungrounded Dependency or Unsafe Contract)**:
   - A non-type identifier reference $r$ fails lexical resolution in $\mathcal{T}_{\text{scope}}$ and $r \notin \text{RuntimeGlobals}$; **OR**
   - Static contract verifier detects an unbounded `while(true)`/`for(;;)` brace-matched loop body lacking `break`/`return`/`throw`, forbidden `eval`/`new Function`, or literal zero-denominator division.
2. **`ExigenesisAnomaly` (Unreachable Subgraph Detection)**:
   - A non-exported, non-type-only, non-`_`-ignored binding $u \in V$ satisfies $u \notin \mathcal{R}^-(V_{\text{term}})$.
   - **Key Distinction vs. Local Ref-Counting (`usedAt.length == 0`)**: In a chain `a -> b -> c` or mutually recursive pair `deadEven <-> deadOdd` unreachable from $V_{\text{term}}$, local ref-counting sees non-zero usage counts on `a`, `b`, `deadEven`, and `deadOdd`, missing all of them as live nodes; backward reachability from $V_{\text{term}}$ flags **100% of unreachable nodes in one pass**.
3. **`TypeMismatch` (Static & Compiler Type Diagnostics)**:
   - Explicit annotation vs. initializer literal conflict, return statement literal mismatch, or TypeScript Compiler API semantic diagnostic (`TS2322`, `TS2345`, `TS2365`, `TS2554`, `TS2355`).

---

## III. SYSTEM ARCHITECTURE & AGENT ORCHESTRATION

1. **Hierarchical Sub-Goal DAG Wave Scheduler (`executeDagWorkflow`)**: Topologically sorts sub-goals via Kahn's algorithm, rejects cyclic dependencies as `PhysicsViolation` errors, and executes independent waves in parallel across isolated Git worktrees (`.pixel/worktrees/agent-*`).
2. **Adaptive Compute-Optimal Scaling (`computeOptimalBudget`) & Neuro-Symbolic T-PRM (`evaluateProcessStepReward`)**: Dynamically allocates rollout width $K \in [1, 5]$ (`fast-direct`, `balanced-tree`, `deep-formal-mcts`) based on prompt complexity and multi-file coupling, pruning regressive branches early.
3. **SHA-256 Merkle + HMAC-SHA256 Attestation Receipts (`generateTapAttestationReceipt`)**: Emits verifiable JSON receipts computed with pure layer-safe NIST FIPS 180-4 SHA-256 binary Merkle roots (`merkleWorkspaceRoot`) and RFC 2104 HMAC-SHA256 signatures.
4. **Sovereign Security Guardrails (`SecurityGuardrailEngine`)**: Blocks directory traversal, null-byte path injection, destructive shell commands, and indirect prompt injection while redacting API keys, VCS tokens, cloud credentials, JWTs, database URIs, and PEM private keys.

---

## IV. REPRODUCIBLE EXPERIMENTAL EVALUATION (`N = 80`)

All metrics below are generated directly by `node benchmarks/tap_benchmark.mjs` ([tap_benchmark.mjs](../benchmarks/tap_benchmark.mjs)) on the public 80-module dataset ([tap_eval_corpus.json](../benchmarks/dataset/tap_eval_corpus.json)) containing **40 clean idiomatic TS/JS controls** (stress-testing false rejections across destructuring, arrow callbacks, hoisting, `async/await`, classes, labeled breaks, string decoys) and **40 defect modules** (12 `physics_violation`, 12 `exigenesis_anomaly`, 8 `type_mismatch`, 8 `contract_violation`).

### Table I: Overall Verification Comparison & Ablation

| System / Configuration | Accuracy | Precision | Recall | F1 Score | False Rejection Rate (FPR) | TP / FP / TN / FN | Mean Latency | p95 Latency |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Baseline 1: SyntaxOnly Parser** | 50.0% | 0.0% | 0.0% | 0.0% | 0.0% | 0 / 0 / 40 / 40 | 0.33 ms | 1.07 ms |
| **Baseline 2: TAP-2.0 Regex Heuristic** | 50.0% | 50.0% | 100.0% | 66.7% | 100.0% | 40 / 40 / 0 / 0 | 0.03 ms | 0.09 ms |
| **Ablation: Local Ref-Count AST** | 83.8% | 96.6% | 70.0% | 81.2% | 2.5% | 28 / 1 / 39 / 12 | 0.54 ms | 1.69 ms |
| **Pixel9 TAP-4.0 Fast-Path** | **96.3%** | **100.0%** | 92.5% | 96.1% | **0.0%** | 37 / 0 / 40 / 3 | **0.29 ms** | **0.60 ms** |
| **Pixel9 TAP-4.0 Full (+ TypeChecker)** | **100.0%** | **100.0%** | **100.0%** | **100.0%** | **0.0%** | **40 / 0 / 40 / 0** | 2.91 ms | 6.48 ms |

### Table II: Node-Level Dead-Subgraph Recall Ablation (18 Unreachable Symbols across 12 Cases)

| Method | Dead Symbols Identified | Node-Level Recall |
| :--- | :---: | :---: |
| Local Ref-Count AST (`usedAt.length == 0`) | 9 / 18 | 50.0% |
| **TAP-4.0 Transitive Backward Cone ($\mathcal{R}^-(V_{\text{term}})$)** | **18 / 18** | **100.0%** |

### Table III: Semantic Boundary Probes (Static CPG vs. Runtime Test Oracle)
Across 4 semantically faulty programs (`a - b` vs `a + b`, inverted conditional `age < 18`, off-by-one array indexing, runtime zero parameter), all 4 cleanly pass static TAP-4.0 (`Verified`) and **4 / 4** are caught and rejected by the paired runtime test oracle (`TerminalTestRunnerValidator`).

---

## V. FUTURE RESEARCH PROPOSALS (EXPERIMENTAL / NON-PRODUCTION)

The following modality extensions are conceptual research agendas under exploratory investigation and are **explicitly not claimed as production-validated systems**:
- **Viloma-Video Temporal Continuity**: Frame-to-frame object permanence auditing — requires benchmark video datasets, precision/recall measurement against baselines, and false-positive profiling.
- **Viloma-Cryptography**: Conceptual retro-causal hash chains — requires formal security proofs and public third-party cryptanalysis prior to any production deployment. (Note: Pixel9 AI's shipping attestation mechanism uses standard **NIST FIPS 180-4 SHA-256** and **RFC 2104 HMAC-SHA256**.)

---

## VI. CONCLUSION & REPRODUCIBILITY

By replacing rhetorical claims with an explicit mathematical formulation over $\mathcal{R}^-(V_{\text{term}})$, strict separation of static bounds from runtime semantic oracles, SHA-256/HMAC-SHA256 Merkle attestation, and an open reproducible benchmark harness, TAP-4.0 establishes a transparent, falsifiable engineering foundation for verifiable autonomous coding agents.

---

## REFERENCES

[1] A. Vaswani et al., "Attention is all you need," in *NeurIPS*, vol. 30, 2017.  
[2] F. Yamaguchi, N. Golde, D. Arp, and K. Rieck, "Modeling and discovering vulnerabilities with code property graphs," in *IEEE Symposium on Security and Privacy (S&P)*, pp. 590–604, 2014.  
[3] M. Weiser, "Program slicing," in *IEEE Transactions on Software Engineering*, vol. SE-10, no. 4, pp. 352–357, 1984.  
[4] National Institute of Standards and Technology, "Secure Hash Standard (SHS) — FIPS PUB 180-4," 2015.  
[5] European Parliament, "Regulation (EU) 2024/1689 (Artificial Intelligence Act)," *Official Journal of the EU*, 2024.  
[6] U. Naga Raju, "The Telolexic Manifesto 4.0: Inverse-Causal Determinism in Sovereign Software Engineering," *Pixel9 Studios Technical Report*, 2026.

---

**© 2026 Udimudi Naga Raju (Pixel9 Studios). Released under MIT License for independent verification and replication.**
