# Pixel AI & TAP-4.0: Architecture, Optimizations & Reproducible Evaluation Guide

**Document Version:** 4.1  
**Date:** December 2026  
**Author:** Udimudi Naga Raju (Pixel9 Studios)  
**Target:** Core Verification Engine, Security Guardrails, and Reproducible Benchmarks

---

## I. Executive Overview

This engineering specification documents the exact implementation architecture, performance optimizations, security hardening, and reproducible verification benchmarks of the **Pixel9 AI** autonomous workbench and **TAP-4.0** verification engine.

---

## II. Engineering & Performance Optimizations

### 1. Transitive Backward Reachability Cone & Scope Lookup (`TelolexicAuditorAST`)
- **File**: `extensions/telolexic-supervisor/src/telolexia-ast.ts`
- **Architecture**: Pre-sorts enclosing lexical scopes (`(end - start)` ascending) for fast resolution, constructs explicit edges across variable initializers, LHS mutations, heritage `extends`, `return`/`throw`/side-effect sinks, and control-dependency (`if`/`for`/`while`/`switch`) branches, then runs reverse BFS from $V_{\text{term}}$ to compute $\mathcal{R}^-(V_{\text{term}})$.
- **Impact**: Catches single dead declarations, intermediate dead chains, `+=` orphan accumulators, and mutually recursive dead cycles in a single traversal (`0.29 ms` mean latency in Fast-Path mode; `2.91 ms` mean latency with TypeScript Compiler `TypeChecker` enabled).

### 2. Brace-Scoped Execution Contract Verifier (`SelfHealingService` / `contractVerifier.ts`)
- Neutralizes single/double/template string literals and comments line-by-line to eliminate string/comment false positives.
- Extracts exact brace-matched `{ ... }` loop bodies for `while(true)` and `for(;;)` constructs so post-loop `return` statements are never mistaken for internal termination guards.

### 3. Collision-Resistant SHA-256 Merkle & HMAC-SHA256 Receipts (`SelfHealingService`)
- Replaced non-cryptographic 32-bit FNV-1a / djb2 hashes with pure layer-safe TypeScript **NIST FIPS 180-4 SHA-256** binary Merkle tree roots and **RFC 2104 HMAC-SHA256** signatures (`hashAlgorithm: 'SHA-256/HMAC-SHA256'`), validated against NIST and RFC 4231 test vectors across Browser, Worker, and Node targets.

### 4. Pre-Indexed Hybrid BM25 + AST GraphRAG & Episodic Memory
- Pre-computes term frequencies, imported symbols, inheritance sets, and exported symbols at index time with an LRU cap (`MAX_INDEXED_DOCUMENTS = 2000`), eliminating query-time regex compilation and regex-injection vectors.

### 5. ViewContainersRegistry $O(1)$ Reverse Lookup & Single-Pass Filtering
- Replaced repeated `Array.filter` scans with a `_viewContainerToLocation` reverse map and single-pass iteration in `deregisterViewContainer`.

### 6. Sovereign Security Guardrails & Webview Hardening
- `SecurityGuardrailEngine` enforces workspace path sandboxing, destructive shell command blocking, indirect prompt-injection shielding, and automatic redaction of API keys, VCS tokens, cloud keys, JWT Bearer tokens, database connection URIs, and PEM private keys.
- Sanitized HTML rendering and disposable event delegation prevent DOM XSS and listener leaks in `AgentManagerView` and `CausalAuditVisualizer`.

---

## III. Reproducible Benchmark & Ablation Summary (`npm run benchmark:tap`)

Evaluated across `benchmarks/dataset/tap_eval_corpus.json` ($N = 80$: 40 clean controls + 40 defect modules):

| Configuration | Accuracy | Precision | Recall | F1 Score | False Rejection Rate (FPR) | Dead-Subgraph Node Recall | Mean Latency |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Baseline 1: SyntaxOnly Parser** | 50.0% | 0.0% | 0.0% | 0.0% | 0.0% | — | 0.33 ms |
| **Baseline 2: TAP-2.0 Regex Heuristic** | 50.0% | 50.0% | 100.0% | 66.7% | 100.0% | — | 0.03 ms |
| **Ablation: Local Ref-Count AST** | 83.8% | 96.6% | 70.0% | 81.2% | 2.5% | 50.0% (`9/18`) | 0.54 ms |
| **TAP-4.0 Fast-Path (Transitive Cone + Contracts)** | **96.3%** | **100.0%** | 92.5% | 96.1% | **0.0%** | **100.0% (`18/18`)** | **0.29 ms** |
| **TAP-4.0 Full (+ Compiler `TypeChecker`)** | **100.0%** | **100.0%** | **100.0%** | **100.0%** | **0.0%** | **100.0% (`18/18`)** | **2.91 ms** |

- **Semantic Boundary Probes (`4/4`)**: Semantic logic faults with valid syntax/symbols/types pass static TAP-4.0 and are caught 4/4 by the paired runtime test oracle (`TerminalTestRunnerValidator`), confirming why Pixel9 couples static CPG checks with test-driven repair.

---

**© 2026 Udimudi Naga Raju (Pixel9 Studios). All Rights Reserved.**
