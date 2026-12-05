# TAP-4.0 Reproducible Verification Benchmark Report

Generated automatically by `node benchmarks/tap_benchmark.mjs` on `2026-12-05T06:04:33.944Z` across **80 annotated TypeScript/JavaScript modules** (40 clean idiomatic controls + 40 injected defect modules across `physics_violation`, `exigenesis_anomaly`, `type_mismatch`, and `contract_violation`).

## I. Overall Comparison & Ablation Table (N = 80 Modules)

| System / Configuration | Accuracy | Precision | Recall | F1 Score | False Rejection Rate (FPR) | TP / FP / TN / FN | Mean Latency | p95 Latency |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Baseline 1: SyntaxOnly Parser** | 50% | 0% | 0% | 0% | 0% | 0 / 0 / 40 / 40 | 0.38 ms | 1.23 ms |
| **Baseline 2: TAP-2.0 Regex Heuristic** | 50% | 50% | 100% | 66.7% | 100% | 40 / 40 / 0 / 0 | 0.04 ms | 0.05 ms |
| **Ablation: Local Ref-Count AST (No Transitive Cone)** | 83.8% | 96.6% | 70% | 81.2% | 2.5% | 28 / 1 / 39 / 12 | 0.42 ms | 1.06 ms |
| **Pixel9 TAP-4.0 Fast-Path (Transitive Cone + Contracts)** | 96.3% | 100% | 92.5% | 96.1% | 0% | 37 / 0 / 40 / 3 | 0.31 ms | 0.66 ms |
| **Pixel9 TAP-4.0 Full (+ TypeScript TypeChecker)** | 100% | 100% | 100% | 100% | 0% | 40 / 0 / 40 / 0 | 3.63 ms | 8.19 ms |

## II. Category-Level Breakdown (File-Level Accuracy per Evaluation Slice)

| System / Configuration | Clean Valid (40) | PhysicsViolation (12) | ExigenesisAnomaly (12) | TypeMismatch (8) | ContractViolation (8) |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **Baseline 1: SyntaxOnly Parser** | 100% (40/40) | 0% (0/12) | 0% (0/12) | 0% (0/8) | 0% (0/8) |
| **Baseline 2: TAP-2.0 Regex Heuristic** | 0% (0/40) | 100% (12/12) | 100% (12/12) | 100% (8/8) | 100% (8/8) |
| **Ablation: Local Ref-Count AST (No Transitive Cone)** | 97.5% (39/40) | 100% (12/12) | 75% (9/12) | 62.5% (5/8) | 25% (2/8) |
| **Pixel9 TAP-4.0 Fast-Path (Transitive Cone + Contracts)** | 100% (40/40) | 100% (12/12) | 100% (12/12) | 62.5% (5/8) | 100% (8/8) |
| **Pixel9 TAP-4.0 Full (+ TypeScript TypeChecker)** | 100% (40/40) | 100% (12/12) | 100% (12/12) | 100% (8/8) | 100% (8/8) |

## III. Node-Level Transitive Dead-Subgraph Ablation (18 Unreachable Symbols across 12 Exigenesis Cases)

| Analyzer | Exact Dead Symbols Identified | Node-Level Recall | Significance |
| :--- | :---: | :---: | :--- |
| **Local Ref-Count AST** (`usedAt.length == 0`) | 9 / 18 | 50% | Misses mutual-recursion dead cycles (`deadEven <-> deadOdd`), self-mutations (`+=`), and intermediate dead chains (`step1 -> step2`). |
| **TAP-4.0 Transitive Cone** ($\mathcal{R}^-(V_{\text{term}})$) | 18 / 18 | 100% | Traces backward from terminal exports/returns/side-effects to prune entire unreachable subgraphs in one pass. |

## IV. Out-of-Scope Semantic Boundary Probes (Why Static CPG Pairs with Runtime Tests)

To avoid overclaiming "zero-hallucination" beyond formal static bounds, this probe tests 4 semantically buggy yet syntactically/statically valid programs:

| Probe ID | Semantic Fault | Static TAP-4.0 CPG Verdict | Runtime Test Oracle (`TerminalTestRunnerValidator`) | Combined System Verdict |
| :--- | :--- | :---: | :---: | :---: |
| `sem-01` | Wrong arithmetic operator (returns a - b instead of a + b) | Verified (Static Pass) | Failed (Fault Caught) | **Rejected by Runtime Test Oracle** |
| `sem-02` | Inverted comparison predicate (isAdult checks age < 18 instead of >= 18) | Verified (Static Pass) | Failed (Fault Caught) | **Rejected by Runtime Test Oracle** |
| `sem-03` | Off-by-one boundary condition (returns undefined on last element access) | Verified (Static Pass) | Failed (Fault Caught) | **Rejected by Runtime Test Oracle** |
| `sem-04` | Dynamic runtime division by zero via zero parameter (static unknown) | Verified (Static Pass) | Failed (Fault Caught) | **Rejected by Runtime Test Oracle** |
