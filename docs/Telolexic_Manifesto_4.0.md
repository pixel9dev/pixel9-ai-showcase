# The Telolexic Manifesto 4.0: Inverse-Causal Verification and Reproducible Engineering for Autonomous Agents

**Udimudi Naga Raju**, *Pixel9 Studios*  
*Principal Architect & Research Director, Pixel9 AI / Telolexic Audit Protocol (TAP)*  
*Technical Position Paper · Email: studios@pixel9.in | Web: www.pixel9.in*  
*December 2026*

---

### **Abstract**

Forward autoregressive language models produce fluent code that often contains hidden structural defects: ungrounded symbol references, orphaned dead subgraphs, static type errors, non-terminating loops, and unsafe dynamic code execution. This Manifesto articulates **The Telolexic Method 4.0 (TAP-4.0)** as a transparent, reproducible verification discipline for autonomous software engineering. Instead of overclaiming "zero-hallucination AI," we separate **decidable pre-commit static reachability and contract verification** (backward reachability cones $\mathcal{R}^-(V_{\text{term}})$ over Code Property Graphs) from **runtime semantic test oracles**, and we publish our complete reference verifier, annotated corpus, ablation results, and false-rejection metrics for independent replication.

---

## I. FIVE CORE ENGINEERING PRINCIPLES

1. **Terminal Sink Grounding ($V_{\text{term}}$)**: Anchor exports, returns, throws, and side-effect sinks before validating upstream helpers.
2. **Transitive Backward Reachability ($\mathcal{R}^-(V_{\text{term}})$)**: Traverse reverse data-dependence, heritage (`extends`), and control-dependence edges to catch multi-hop dead chains and mutually recursive dead cycles missed by local 1-hop reference counting.
3. **Explicit Soundness Boundaries**: Static CPG checks prove lexical grounding, subgraph reachability, static type assignability, and syntactic loop/execution contracts; domain semantics are verified orthogonally by automated runtime test oracles (`TerminalTestRunnerValidator`).
4. **Reproducible Empirical Validation**: Every claim must be backed by runnable code, public test datasets, explicit baselines, false-rejection rates (FPR), and transparent failure boundary probes.
5. **Cryptographic Provenance & Zero-Trust Containment**: Bind verified states to NIST FIPS 180-4 SHA-256 Merkle roots and RFC 2104 HMAC-SHA256 receipts under strict path, shell, prompt-injection, and credential-redaction guardrails.

---

## II. VERIFIED BENCHMARK SUMMARY ($N = 80$ CORPUS)

Reproducible via `node benchmarks/tap_benchmark.mjs`:

| Configuration | Accuracy | Precision | Recall | F1 Score | False Rejection Rate | Dead-Subgraph Node Recall | Mean Latency |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| SyntaxOnly Parser | 50.0% | 0.0% | 0.0% | 0.0% | 0.0% | — | 0.33 ms |
| TAP-2.0 Regex Heuristic | 50.0% | 50.0% | 100.0% | 66.7% | 100.0% | — | 0.03 ms |
| Ablation: Local Ref-Count AST | 83.8% | 96.6% | 70.0% | 81.2% | 2.5% | 50.0% (`9/18`) | 0.54 ms |
| **TAP-4.0 Fast-Path (Transitive Cone + Contracts)** | **96.3%** | **100.0%** | 92.5% | 96.1% | **0.0%** | **100.0% (`18/18`)** | **0.29 ms** |
| **TAP-4.0 Full (+ Compiler `TypeChecker`)** | **100.0%** | **100.0%** | **100.0%** | **100.0%** | **0.0%** | **100.0% (`18/18`)** | **2.91 ms** |

---

## III. SCOPE SEPARATION: IMPLEMENTED SOFTWARE STACK VS. FUTURE RESEARCH

- **Production-Verified Software Verification Engine (`AI-IDE` + `pixel9-ai-showcase`)**: Transitive backward CPG slicing, TypeScript `TypeChecker` integration, brace-scoped contract checks, SHA-256/HMAC-SHA256 receipts, Hierarchical Sub-Goal DAG swarm scheduling, and Zero-Trust guardrails.
- **Experimental / Future Theoretical Proposals (Non-Production)**: Conceptual extensions to video temporal continuity (*Viloma-Video*) and custom cryptographic stream primitives (*Viloma-Cryptography*) are future research proposals and are not asserted as validated production systems without independent domain datasets and formal cryptanalysis.

---

## IV. CLOSING STATEMENT

$$\text{“Do not trust opaque assertions. Anchor the terminal state, run the proof, publish the confusion matrix, and invite replication.”}$$

---

**© 2026 Udimudi Naga Raju (Pixel9 Studios). Released under MIT License.**
