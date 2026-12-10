# Pixel9 AI: Open Reference Verifier & Reproducible TAP-4.0 Benchmark Suite

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE.txt)
[![Version](https://img.shields.io/badge/Version-4.0.1--reproducible-success.svg)](docs/Telolexic_Method_Whitepaper_4.0.md)
[![Protocol](https://img.shields.io/badge/Protocol-Vilomapatha--4.0-blueviolet.svg)](docs/Telolexic_Manifesto_4.0.md)
[![Technical Report PDF](https://img.shields.io/badge/Report-Technical_PDF-orange.svg)](docs/Telolexic_Method_Whitepaper_4.0.pdf)
[![Benchmark](https://img.shields.io/badge/Benchmarks-Reproducible_N%3D80-brightgreen.svg)](benchmarks/RESULTS.md)
[![Live Showcase](https://img.shields.io/badge/Web-Interactive%20Showcase-0ea5e9.svg)](index.html)
[![LLM Indexing](https://img.shields.io/badge/AI%20Indexing-llms.txt-10b981.svg)](llms.txt)
[![Full LLM Spec](https://img.shields.io/badge/LLM%20Corpus-llms--full.txt-8b5cf6.svg)](llms-full.txt)

> **“Do not trust opaque assertions. Anchor the terminal state, run the proof, publish the confusion matrix, and invite replication.”**

---

<p align="center">
  <img src="docs/PIXEL_AI_SYSTEM_ARCHITECTURE.jpg" alt="Pixel9 AI System Design Architecture Diagram" width="100%" />
</p>

---

## Independent Verification & Reproducible Quick Start

This repository contains the **MIT-licensed open-source TAP-4.0 reference verifier** (single-file AST/CPG, multi-file `TelolexicProjectAuditor` + backward program slicer, and Python verifier), a **standalone model-agnostic MCP stdio server & CLI (`tap-audit`)**, an **annotated 80-module single-file + 12-case multi-file + 8-case Python benchmark suite**, and a **15-task Best-of-N live inference evaluation harness**:

```bash
git clone https://github.com/pixel9dev/pixel9-ai-showcase.git
cd pixel9-ai-showcase
npm install
npm test
```

Run the standalone CLI (`tap-audit`) or start the 10-tool stdio MCP verification server (`tap_verify_code`, `tap_verify_project`, `tap_extract_causal_slice`, `tap_verify_python`, `tap_verify_polyglot`, `tap_probe_rtx_hardware`, `tap_audit_cuda_kernel`, `tap_score_rlvr`, etc.):

```bash
npm run tap:audit -- path/to/project
node mcp-server/cli.mjs rtx-probe --json
npm run mcp:tap
```

Optional live inference Best-of-N vs. TAP-4.0 evaluation against any local or private `chat/completions` HTTP endpoint:

```bash
npm run eval:live -- --endpoint http://127.0.0.1:11434/v1/chat/completions --model <your-model-id> --compare-best-of-n 3
```

---

## Measured & Reproducible Benchmark Results (`N = 80` Corpus + Multi-File + Python)

Executed by [`benchmarks/tap_benchmark.mjs`](benchmarks/tap_benchmark.mjs) across **80 annotated TypeScript/JavaScript modules** ([`benchmarks/dataset/tap_eval_corpus.json`](benchmarks/dataset/tap_eval_corpus.json): **40 clean idiomatic controls** stress-testing false rejections + **40 defect modules** across `physics_violation`, `exigenesis_anomaly`, `type_mismatch`, and `contract_violation`), plus [`benchmarks/multifile_benchmark.mjs`](benchmarks/multifile_benchmark.mjs). Full single-file tables: [`benchmarks/RESULTS.md`](benchmarks/RESULTS.md) | [`benchmarks/results.json`](benchmarks/results.json).

| System / Configuration | Accuracy | Precision | Recall | F1 Score | False Rejection Rate (FPR) | Dead-Subgraph Node Recall | Mean Latency | p95 Latency |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Baseline 1: SyntaxOnly Parser** | 50.0% | 0.0% | 0.0% | 0.0% | 0.0% | — | 0.24 ms | 0.67 ms |
| **Baseline 2: TAP-2.0 Regex Heuristic** | 50.0% | 50.0% | 100.0% | 66.7% | 100.0% | — | 0.02 ms | 0.03 ms |
| **Ablation: Local Ref-Count AST** *(No Transitive Cone / TypeChecker)* | 83.8% | 96.6% | 70.0% | 81.2% | 2.5% | 50.0% (`9/18`) | 0.40 ms | 1.25 ms |
| **Pixel9 TAP-4.0 Fast-Path** *(Transitive Cone + Contracts)* | **96.3%** | **100.0%** | 92.5% | 96.1% | **0.0%** | **100.0% (`18/18`)** | **0.22 ms** | **0.41 ms** |
| **Pixel9 TAP-4.0 Full** *(+ TypeScript Compiler `TypeChecker`)* | **100.0%** | **100.0%** | **100.0%** | **100.0%** | **0.0%** | **100.0% (`18/18`)** | 2.60 ms | 6.11 ms |

### Multi-File, Polyglot (CUDA/Go/Rust/JVM), Slicing & RLVR Suites (`benchmark:multifile` & `benchmark:polyglot`)
- **Multi-File Cross-Module Verification (12 Project Cases)**: **Single-file TAP-4.0 catches `58.3%`** (`TP=1, FN=5`), whereas **Multi-File `TelolexicProjectAuditor` achieves `100.0%` Accuracy (`TP=6, FN=0, FP=0, 0.0% FPR`)** across broken cross-file exports, missing relative imports, and cross-module type mismatches.
- **Cross-Module Backward Program Slicer (`extractBackwardSlice`)**: Pruning a 5-module application to the causal dependencies of `src/checkout.ts::calculateCheckoutTotal` reduces context from **`450` -> `154` estimated tokens (`65.8% token reduction`)** while retaining 100% of required declarations (`4 included, 9 irrelevant pruned`).
- **Python Structural & Contract Auditor (`verifyPythonSource`, 8 Cases)**: **`100.0%` Accuracy (`4/4` defective + `4/4` clean, `0.0% FPR`)**, paired with native CPython `ast.parse` when Python 3 is present.
- **Polyglot 24-Case Suite ([`benchmarks/polyglot_and_rlvr_benchmark.mjs`](benchmarks/polyglot_and_rlvr_benchmark.mjs))**: **`100.0%` Accuracy (`12` broken + `12` clean, `0.0% FPR` in `5.04ms`)** across **CUDA** (divergent `__syncthreads()`, shared-memory hazards), **Go**, **Rust** (undocumented `unsafe` blocks), and **Java/Kotlin**, alongside Android Logcat backward slicing, **RLVR** dense reward scoring, **Logit Symbol-Masking** (`-100` bias blocking hallucinated identifiers), and **Ed25519+SHA-256** Merkle provenance signing.
- **SWE-Style Multi-File Reranking Harness ([`benchmarks/swebench_tap_eval.mjs`](benchmarks/swebench_tap_eval.mjs))**: Evaluates external SWE JSON datasets (`--dataset`, `--endpoint`, `--compare-best-of-n`); `--self-test` verifies `1/1` TAP-reranked vs `0/1` naive with `49.6%` token reduction.

### Explicit Soundness Boundaries & Semantic Probe Results (`4 / 4`)
Static CPG verification does **not** claim "zero-hallucination AI" across arbitrary runtime domain logic. Instead, TAP-4.0 defines an explicit two-tier boundary verified in [`benchmarks/RESULTS.md`](benchmarks/RESULTS.md):
1. **Tier 1 (Static Pre-Commit CPG + Execution Contracts)**: Proves lexical/imported symbol grounding, backward subgraph reachability in $\mathcal{R}^-(V_{\text{term}})$, static type assignability, and loop-termination / `eval` / zero-division contracts.
2. **Tier 2 (Paired Runtime Test Oracle)**: Semantic domain bugs (e.g., `return a - b` instead of `a + b`, inverted conditional `age < 18`, off-by-one `arr[arr.length]`, runtime zero denominator) pass static CPG cleanly (`4/4`) and are **4/4 caught and rejected** by the paired runtime test oracle (`TerminalTestRunnerValidator`).

---

## Core Architecture & Reference Modules Included

- **[`packages/tap-core`](packages/tap-core)** (`@pixel9/tap-core`): Standalone MIT verification library isolating all 12 verification, NVIDIA RTX hardware probing, and RLVR engines cleanly with zero IDE shell dependencies.
- **[`reference-verifier/telolexia-ast.ts`](reference-verifier/telolexia-ast.ts)**: TypeScript AST/CPG engine implementing hierarchical scope resolution, data-dependence ($E_{\text{ddg}}$), heritage (`extends`), and control-dependence ($E_{\text{cdg}}$) edges, plus reverse BFS over $\mathcal{R}^-(V_{\text{term}})$.
- **[`reference-verifier/projectAuditor.ts`](reference-verifier/projectAuditor.ts)**: Multi-file TypeScript Compiler `ts.Program` auditor (`TelolexicProjectAuditor`) resolving cross-module exports/imports and extracting minimal backward slices (`extractBackwardSlice`).
- **[`reference-verifier/cudaAuditor.ts`](reference-verifier/cudaAuditor.ts)**, **[`reference-verifier/polyglotAuditor.ts`](reference-verifier/polyglotAuditor.ts)**, **[`reference-verifier/pythonAuditor.ts`](reference-verifier/pythonAuditor.ts)**, **[`reference-verifier/androidLogcatAuditor.ts`](reference-verifier/androidLogcatAuditor.ts)**: Polyglot static/contract auditors for CUDA/C++ kernels (incl. thread-derived variable barrier checks), Go, Rust, Python, Java/Kotlin, and Android Logcat crash traces.
- **[`reference-verifier/rlvrVerifier.ts`](reference-verifier/rlvrVerifier.ts)**, **[`reference-verifier/rtxHardware.ts`](reference-verifier/rtxHardware.ts)**, **[`reference-verifier/logitSymbolMasker.ts`](reference-verifier/logitSymbolMasker.ts)**, **[`reference-verifier/ed25519Attestation.ts`](reference-verifier/ed25519Attestation.ts)**: RLVR post-training reward scorer + `NeMo-RL` GRPO & `RTX-AI-Toolkit` LoRA JSONL exporter, RTX GPU/runtime auto-probe (`TensorRT-RTX`, `TensorRT-LLM`, `NIM`, `vLLM`, `Ollama`), constrained decoding symbol-mask trie, and asymmetric Ed25519+SHA-256 Merkle provenance signing.
- **[`mcp-server/server.mjs`](mcp-server/server.mjs)**, **[`mcp-server/rlvr-server.mjs`](mcp-server/rlvr-server.mjs)** & **[`mcp-server/cli.mjs`](mcp-server/cli.mjs)**: Model-agnostic **10-tool** MCP stdio server + 2 resources (`tap_probe_rtx_hardware`, `tap_audit_cuda_kernel`, etc.), HTTP RLVR / NeMo-RL / RTX LoRA / logit-mask server, `tap-audit` CLI (`audit`, `slice`, `logcat`, `rlvr-score`, `rtx-probe`, `nemo-rl-export`, `keygen`, `attest`, `verify-receipt`), and [GitHub PR gate template](mcp-server/tap-pr-gate.yml).
- **Full Workbench Capabilities (`pixel9dev/pixel9-ai`)**:
  - NVIDIA RTX laptop & workstation auto-tiering (`NVFP4`/`FP8`/`INT4-AWQ`/`Q4_K_M`), battery/thermal-aware `PixelRouterClient`, `NVIDIA/cuVS` vector fusion in `RagService`, constrained `TelolexicTab` symbol filtering, and GPU-accelerated Aquarium CDP browser (`nodeCdpLauncher.ts`)
  - Live `WorkspaceExecutionContribution` bridging IDE `IFileService`/`ITerminalService`/`IConfigurationService` + layer-safe `NodeWorkspaceExecutionAdapter` with `realpathSync` symlink checks
  - Persistent disk-backed GraphRAG + Episodic Memory snapshots across restarts
  - Hierarchical Sub-Goal DAG Wave Scheduler, Adaptive Compute-Optimal Test-Time Scaling, **NIST FIPS 180-4 SHA-256** Merkle roots + **RFC 2104 HMAC-SHA256** + **Ed25519** receipts, and Zero-Trust `SecurityGuardrailEngine`

---

## Scope Separation: Shipping Software vs. Research Proposals

- **Implemented & Reproducibly Benchmarked**: Code Property Graph backward reachability (`TAP-4.0`), TypeChecker diagnostics, static execution contracts, DAG multi-agent orchestration, runtime test repair, and SHA-256/HMAC-SHA256 attestation.
- **Future Research Proposals (Experimental / Non-Production)**: Conceptual extensions to temporal video verification (*Viloma-Video*) and custom cryptographic stream primitives (*Viloma-Cryptography*) are future research agendas requiring independent datasets and formal third-party cryptanalysis prior to any production claims.

---

## Publications & Documentation Suite

| Document | Format | Description |
| :--- | :--- | :--- |
| **[The Telolexic Method Technical Report 4.0](docs/Telolexic_Method_Whitepaper_4.0.md)** | [PDF](docs/Telolexic_Method_Whitepaper_4.0.pdf) / [Markdown](docs/Telolexic_Method_Whitepaper_4.0.md) | Formal CPG graph definitions, backward reachability theorems, soundness boundaries, and reproducible evaluation tables. |
| **[The Telolexic Manifesto 4.0](docs/Telolexic_Manifesto_4.0.md)** | [PDF](docs/Telolexic_Manifesto_4.0.pdf) / [Markdown](docs/Telolexic_Manifesto_4.0.md) | Core engineering principles for verifiable and reproducible autonomous software systems. |
| **[System Design Architecture Diagram](docs/ARCHITECTURE_DIAGRAM.html)** | [HTML Interactive](docs/ARCHITECTURE_DIAGRAM.html) / [Image](docs/PIXEL_AI_SYSTEM_ARCHITECTURE.jpg) | Full architectural overview across UI, DAG Swarm Orchestration, TAP-4.0 Verification Core, and Security Guardrails. |
| **[Engineering & Optimization Guide v4](docs/RECOMMENDATIONS_AND_PERFORMANCE_V4.md)** | [Markdown](docs/RECOMMENDATIONS_AND_PERFORMANCE_V4.md) | Detailed breakdown of performance fixes, security guardrails, and benchmark results. |
| **[NVIDIA RTX & NeMo-RL Integration Guide](docs/NVIDIA_RTX_INTEGRATION.md)** | [Markdown](docs/NVIDIA_RTX_INTEGRATION.md) | Hardware VRAM tiering, `TensorRT-RTX`/`NIM`/`Ollama` discovery, `NeMo-RL` & `RTX-AI-Toolkit` LoRA export, and CUDA MCP tools. |
| **[Executive Pitch One-Pager](docs/PITCH_ONE_PAGER.md)** | [Markdown](docs/PITCH_ONE_PAGER.md) | Executive architectural & ROI briefing for engineering leaders. |

---

## Citation

```bibtex
@techreport{raju2026telolexic,
  title={The Telolexic Method 4.0: Inverse-Recursive CPG Verification and Autonomous Self-Healing in Sovereign Software Engineering},
  author={Raju, Udimudi Naga},
  institution={Pixel9 Studios},
  year={2026},
  doi={10.5281/zenodo.19555956},
  url={https://github.com/pixel9dev/pixel9-ai-showcase}
}
```

## Contact & License

- **Author & Principal Architect**: Udimudi Naga Raju · [studios@pixel9.in](mailto:studios@pixel9.in) · [www.pixel9.in](https://www.pixel9.in)
- **License**: [MIT License](LICENSE.txt)
