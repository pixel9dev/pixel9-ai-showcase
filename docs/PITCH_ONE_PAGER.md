# TAP — Executive Architecture & Evaluation Summary

**Telolexic Audit Protocol (TAP-4.0)** | **Udimudi Naga Raju (Pixel9 Studios)** | December 2026

---

## The Problem

Conventional AI coding workflows generate code strictly **forward**. When an assistant emits syntactically valid code containing ungrounded symbols, orphaned helper subgraphs, type errors, or infinite loops, simple syntax linters fail to catch structural defects while naive regex heuristics reject clean idiomatic code.

---

## The Pixel9 AI Architecture

**TAP-4.0 combines inverse-recursive Code Property Graph (CPG) reachability with static execution contracts and closed-loop runtime test repair:**

1. **Terminal Sink Anchoring ($V_{\text{term}}$)** — Locks exports, returns, throws, and side-effect sinks.
2. **Transitive Backward Reachability Cone ($\mathcal{R}^-(V_{\text{term}})$)** — Traverses backward via reverse BFS across data-dependence, heritage `extends`, and control-dependence edges to catch ungrounded identifiers (`PhysicsViolation`) and transitive disconnected dead subgraphs / mutual cycles (`ExigenesisAnomaly`).
3. **Static Execution Contracts + Compiler `TypeChecker`** — Verifies brace-scoped loop termination (`while(true)`/`for(;;)`), forbids dynamic `eval`/`new Function`, checks static zero-division, and runs TypeScript semantic type diagnostics.
4. **Runtime Test Oracle Pairing (`TerminalTestRunnerValidator`)** — Executes real test suites across Jest/Mocha, TypeScript, Pytest, Go, and Cargo, mapping stack traces into deterministic `IRepairVector` coordinates with baseline snapshot rollback on regressive thrashing.

---

## Reproducible Benchmark Evidence (Open 80-Module Corpus)

Every figure below is reproducible in seconds via `node benchmarks/tap_benchmark.mjs`:

| Configuration | Accuracy | Precision | Recall | False Rejection Rate (FPR) | Dead-Subgraph Recall | Mean Latency |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| SyntaxOnly Baseline | 50.0% | 0.0% | 0.0% | 0.0% | — | 0.33 ms |
| TAP-2.0 Regex Heuristic | 50.0% | 50.0% | 100.0% | 100.0% | — | 0.03 ms |
| Local Ref-Count AST Ablation | 83.8% | 96.6% | 70.0% | 2.5% | 50.0% (9/18) | 0.54 ms |
| **Pixel9 TAP-4.0 Fast-Path** | **96.3%** | **100.0%** | **92.5%** | **0.0%** | **100.0% (18/18)** | **0.29 ms** |
| **Pixel9 TAP-4.0 Full (+ TypeChecker)** | **100.0%** | **100.0%** | **100.0%** | **0.0%** | **100.0% (18/18)** | **2.91 ms** |

*(Domain semantic bugs outside static CPG bounds—4/4 probes—pass static verification cleanly and are caught by the paired runtime test oracle.)*

---

## Enterprise Security & Sovereignty

- **100% Air-Gapped Local Deployment**: Supports local inference engines and private VPC HTTP endpoints with zero external telemetry.
- **Zero-Leakage Guardrail**: Blocks path traversal, destructive shell commands, and indirect prompt injection while scrubbing API keys, VCS tokens, JWTs, database URIs, and private keys.
- **Verifiable Integrity**: Emits `.tap-receipt.json` certificates verified with **NIST FIPS 180-4 SHA-256 Merkle trees** and **RFC 2104 HMAC-SHA256 signatures** (`hashAlgorithm: 'SHA-256/HMAC-SHA256'`).

---

## Evaluation & Pilot Access

- **Public Reference Verifier & Benchmark Repository**: [github.com/pixel9dev/pixel9-ai-showcase](https://github.com/pixel9dev/pixel9-ai-showcase)
- **Full Workbench Repository**: [github.com/pixel9dev/pixel9-ai](https://github.com/pixel9dev/pixel9-ai)
- **Contact**: Udimudi Naga Raju ([studios@pixel9.in](mailto:studios@pixel9.in))

---

*© 2026 Udimudi Naga Raju (Pixel9 Studios).*
