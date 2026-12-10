# Pixel9 AI × NVIDIA Ecosystem & RTX Laptop Integration Guide

This document describes the NVIDIA GPU hardware profiling, local RTX runtime auto-discovery, `NeMo-RL` / `RTX-AI-Toolkit` LoRA trajectory export, CUDA kernel auditing, and full workbench (`pixel9dev/pixel9-ai`) integrations.

---

## 1. Standalone CLI & MCP Tools Included in Showcase (`@pixel9/tap-core`)

- **Hardware Probe ([rtxHardware.ts](../packages/tap-core/src/rtxHardware.ts)):** Queries `nvidia-smi` / `nvcc` and probes local NVIDIA runtimes (`TensorRT-RTX` `:8355`, `TensorRT-LLM` `:8000`, `NVIDIA NIM` `:8001`, `vLLM` `:8080`, `Ollama CUDA` `:11434`), classifying hardware tiers (`blackwell-workstation-24gb+`, `rtx-pro-16gb`, `rtx-mid-12gb`, `rtx-entry-8gb`, `cpu-only`) and recommended quantization (`NVFP4`, `FP8`, `INT4-AWQ`, `Q4_K_M`).
- **10-Tool MCP Server ([server.mjs](../mcp-server/server.mjs)):** Includes `tap_probe_rtx_hardware` and `tap_audit_cuda_kernel` (wrapping [cudaAuditor.ts](../reference-verifier/cudaAuditor.ts) for divergent `__syncthreads()`, `__shared__` memory hazards, and Nsight / `NVIDIA-AI-Blueprints/nsight-copilot` guidance).
- **NeMo-RL GRPO & RTX-AI-Toolkit LoRA Export ([rlvrVerifier.ts](../packages/tap-core/src/rlvrVerifier.ts), [rlvr-server.mjs](../mcp-server/rlvr-server.mjs), [cli.mjs](../mcp-server/cli.mjs)):**
  ```bash
  # Probe NVIDIA RTX GPU & local endpoints
  npm run build
  node mcp-server/cli.mjs rtx-probe --json

  # Export NeMo-RL GRPO JSONL
  node mcp-server/cli.mjs nemo-rl-export reference-verifier/ --format nemo-rl --test-exit 0 --out nemo-rl.jsonl

  # Export RTX AI Toolkit QLoRA SFT JSONL (verified rollouts only)
  node mcp-server/cli.mjs nemo-rl-export reference-verifier/ --format rtx-lora --test-exit 0 --out rtx-lora.jsonl
  ```
  HTTP endpoints in `rlvr-server.mjs`:
  - `POST /score-batch` with `{ "format": "nemo-rl", "candidates": [...] }` -> returns `nemoRlJsonl`.
  - `POST /export-lora-dataset` with `{ "minReward": 0.85, "candidates": [...] }` -> returns verified QLoRA SFT JSONL.

---

## 2. Full Workbench RTX Capabilities (`pixel9dev/pixel9-ai`)

In the full IDE repository ([github.com/pixel9dev/pixel9-ai](https://github.com/pixel9dev/pixel9-ai)), the same core powers:
- **Hybrid RTX Edge + Cloud Routing (`PixelRouterClient` & `SelfHealingService`):** Routes lightweight audits and local synthesis on RTX Tensor Cores while automatically offloading heavy reasoning on battery or thermal limits (`>= 86°C`), and scales MC-CTS branch budgets (`computeOptimalBudget`).
- **Constrained Sub-15 ms `TelolexicTab`:** Filters speculative completions against workspace symbol tables alongside `/logit-mask` (`-100` bias masks).
- **`NVIDIA/cuVS` Dense Vector Fusion (`RagService`):** Scales indexed document budgets (`5,000`–`20,000` docs) and fuses HTTP dense vector matches (`pixel9.rag.cuvsEndpoint`) with BM25 + 2-hop AST GraphRAG.
- **GPU Aquarium Browser & Extension Auto-Discovery (`pixel9-ai-backend`):** Toggles headless Chromium GPU flags (`enableGpu`) for WebGL/WebGPU apps and surfaces live RTX VRAM / KV-cache telemetry in `AgentManagerView` and the status bar.
