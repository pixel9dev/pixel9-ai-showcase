# `@pixel9/tap-core`

Standalone MIT-licensed verification, multi-file backward program slicing, polyglot static contract checking (`TypeScript/JS`, `Python`, `CUDA/C++`, `Go`, `Rust`, `Java/Kotlin`), Android Logcat causal tracing, constrained symbol-masking, Ed25519 workspace provenance, NVIDIA RTX hardware profiling, and RLVR / NeMo-RL / RTX-AI-Toolkit LoRA reward engine extracted cleanly from Pixel9 AI.

Zero IDE UI or runtime dependencies beyond TypeScript (`typescript`) and Node.js built-ins.

```ts
import {
	TelolexicProjectAuditor,
	auditPolyglotFile,
	verifyCudaSource,
	analyzeAndroidLogcat,
	scoreCandidateRlvr,
	formatNemoRlvrTrajectoryJsonl,
	formatRtxLoraSftJsonl,
	probeNvidiaRtxEnvironment,
	buildProjectSymbolTable,
	computeSymbolLogitMask,
	generateEd25519KeyPair,
	signProvenanceReceipt,
	verifyProvenanceReceipt
} from '@pixel9/tap-core';
```
