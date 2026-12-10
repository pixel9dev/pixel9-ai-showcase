#!/usr/bin/env node
/**
 * Pixel9 TAP-4.0 Standalone Model-Agnostic MCP Verification Server
 *
 * Exposes Telolexic Audit Protocol (TAP-4.0) verification & RLVR over JSON-RPC 2.0 stdio:
 *   Tools (8):
 *     - tap_verify_code           : Single-file TS/JS backward reachability + formal contract audit
 *     - tap_verify_project        : Multi-file cross-module ts.Program + dead export audit
 *     - tap_extract_causal_slice  : Minimal backward causal slice R^-(V_term) & token savings
 *     - tap_verify_python         : Python structural/contract + optional CPython ast.parse check
 *     - tap_verify_patch_diff     : Diff-level regression verifier (beforeCode vs afterCode)
 *     - tap_verify_polyglot       : Multi-language verifier (.ts, .js, .py, .cu, .cpp, .go, .rs, .kt, .java)
 *     - tap_verify_android_logcat : Backward crash stacktrace slicing across Kotlin/Java sources
 *     - tap_score_rlvr            : Dense RLVR verification reward scorer + JSONL rollout exporter
 *   Resources (2):
 *     - tap://policy/soundness    : Formal two-tier verification soundness bounds
 *     - tap://capabilities/engines: Supported languages, checks, and server metadata
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function resolveCoreOutDir() {
	const candidates = [
		path.join(ROOT_DIR, 'packages/tap-core/dist'),
		path.join(ROOT_DIR, 'extensions/telolexic-supervisor/out'),
		path.join(ROOT_DIR, 'reference-verifier/out')
	];
	for (const c of candidates) {
		if (fs.existsSync(path.join(c, 'telolexia-ast.js'))) {
			return c;
		}
	}
	throw new Error('Could not locate compiled TAP core artifacts.');
}

const supervisorOut = resolveCoreOutDir();
const { TelolexicAuditorAST } = require(path.join(supervisorOut, 'telolexia-ast.js'));
const { verifyFormalContracts } = require(path.join(supervisorOut, 'contractVerifier.js'));
const { TelolexicProjectAuditor } = require(path.join(supervisorOut, 'projectAuditor.js'));
const { verifyPythonSource } = require(path.join(supervisorOut, 'pythonAuditor.js'));
const { auditPolyglotFile } = require(path.join(supervisorOut, 'polyglotAuditor.js'));
const { analyzeAndroidLogcat } = require(path.join(supervisorOut, 'androidLogcatAuditor.js'));
const { scoreCandidateRlvr } = require(path.join(supervisorOut, 'rlvrVerifier.js'));
const { verifyCudaSource } = require(path.join(supervisorOut, 'cudaAuditor.js'));
const { probeNvidiaRtxEnvironment } = require(path.join(supervisorOut, 'rtxHardware.js'));

let cachedPythonExecutable;
function findPythonRuntime() {
	if (cachedPythonExecutable !== undefined) {
		return cachedPythonExecutable;
	}
	for (const cmd of ['python3', 'python']) {
		try {
			const res = spawnSync(cmd, ['--version'], { stdio: 'ignore', timeout: 1500 });
			if (res.status === 0) {
				cachedPythonExecutable = cmd;
				return cmd;
			}
		} catch {
			// Ignore missing binary
		}
	}
	cachedPythonExecutable = null;
	return null;
}

function runNativePythonAstCheck(code) {
	const pyCmd = findPythonRuntime();
	if (!pyCmd) {
		return { available: false };
	}
	const script = 'import ast, json, sys\ntry:\n ast.parse(sys.stdin.read())\n print(json.dumps({"ok": True}))\nexcept SyntaxError as e:\n print(json.dumps({"ok": False, "line": e.lineno or 1, "msg": e.msg}))\n';
	try {
		const res = spawnSync(pyCmd, ['-c', script], { input: code, encoding: 'utf8', timeout: 2500 });
		if (res.status === 0 && res.stdout) {
			return { available: true, ...JSON.parse(res.stdout.trim()) };
		}
	} catch {
		// Fallback cleanly to pure TS analyzer
	}
	return { available: false };
}

const MCP_TOOLS = [
	{
		name: 'tap_verify_code',
		description: 'Verify TypeScript or JavaScript code using TAP-4.0 backward causal reachability R^-(V_term), formal loop/security contracts, and optional compiler type checking.',
		inputSchema: {
			type: 'object',
			properties: {
				code: { type: 'string', description: 'Source code to verify' },
				filePath: { type: 'string', description: 'Logical file path (e.g., src/auth.ts)' },
				useTypeChecker: { type: 'boolean', description: 'Enable TypeScript semantic TypeChecker diagnostics (default true)' },
				enableTransitiveCone: { type: 'boolean', description: 'Enable transitive backward reachability cone (default true)' }
			},
			required: ['code']
		}
	},
	{
		name: 'tap_verify_project',
		description: 'Verify a multi-file TypeScript/JavaScript project for cross-module broken exports, missing imports, type mismatches, formal contracts, and unused internal exports.',
		inputSchema: {
			type: 'object',
			properties: {
				files: { type: 'object', additionalProperties: { type: 'string' }, description: 'Map of relative filePath to UTF-8 source text' },
				entryFiles: { type: 'array', items: { type: 'string' }, description: 'Optional public entrypoint files' }
			},
			required: ['files']
		}
	},
	{
		name: 'tap_extract_causal_slice',
		description: 'Extract the minimal causally reachable backward slice R^-(V_term) across multiple files for an entry file and optional symbol, pruning irrelevant context.',
		inputSchema: {
			type: 'object',
			properties: {
				files: { type: 'object', additionalProperties: { type: 'string' }, description: 'Map of relative filePath to UTF-8 source text' },
				entryFile: { type: 'string', description: 'Entry module path inside files' },
				targetSymbol: { type: 'string', description: 'Optional function/class/variable name in entryFile' }
			},
			required: ['files', 'entryFile']
		}
	},
	{
		name: 'tap_verify_python',
		description: 'Verify Python source code for native ast.parse syntax (when Python 3 is present), unresolved bindings, bare excepts, unbounded loops, and eval/exec/shell=True contracts.',
		inputSchema: {
			type: 'object',
			properties: {
				code: { type: 'string', description: 'Python source code' },
				filePath: { type: 'string', description: 'Logical Python file path (default module.py)' }
			},
			required: ['code']
		}
	},
	{
		name: 'tap_verify_patch_diff',
		description: 'Compare a code patch (beforeCode -> afterCode) to detect newly introduced unresolved dependencies, dead code, type mismatches, or contract regressions.',
		inputSchema: {
			type: 'object',
			properties: {
				beforeCode: { type: 'string', description: 'Original source before patch' },
				afterCode: { type: 'string', description: 'Patched source code' },
				filePath: { type: 'string', description: 'Logical file path (default patched.ts)' }
			},
			required: ['beforeCode', 'afterCode']
		}
	},
	{
		name: 'tap_verify_polyglot',
		description: 'Verify polyglot source files (.ts, .js, .py, .cu, .cuh, .cpp, .go, .rs, .java, .kt) including CUDA __syncthreads()/shared-memory checks, Rust unsafe contracts, and Go/JVM invariants.',
		inputSchema: {
			type: 'object',
			properties: {
				code: { type: 'string', description: 'Source code to verify' },
				filePath: { type: 'string', description: 'File path with language extension (e.g., kernel.cu, lib.rs, main.go)' }
			},
			required: ['code', 'filePath']
		}
	},
	{
		name: 'tap_verify_android_logcat',
		description: 'Trace an Android/Gradle crash logcat stacktrace backward into Kotlin/Java project files and generate precursor fixes + JUnit reproducer test stubs.',
		inputSchema: {
			type: 'object',
			properties: {
				logcat: { type: 'string', description: 'Raw Android/JVM stacktrace text' },
				files: { type: 'object', additionalProperties: { type: 'string' }, description: 'Project Kotlin/Java source file map' }
			},
			required: ['logcat', 'files']
		}
	},
	{
		name: 'tap_score_rlvr',
		description: 'Compute dense RLVR verification rewards in [-1.0, +1.0] across cone reachability, cross-module types, contracts, and optional test exit code.',
		inputSchema: {
			type: 'object',
			properties: {
				prompt: { type: 'string', description: 'Task prompt or specification' },
				files: { type: 'object', additionalProperties: { type: 'string' }, description: 'Candidate workspace file map' },
				entryFile: { type: 'string', description: 'Optional primary entrypoint file' },
				testExitCode: { type: 'number', description: 'Optional subprocess test exit code (0 for pass)' }
			},
			required: ['prompt', 'files']
		}
	},
	{
		name: 'tap_probe_rtx_hardware',
		description: 'Probe local NVIDIA RTX GPU hardware (architecture, VRAM tier, quantization NVFP4/FP8/INT4) and discover local TensorRT-RTX, TensorRT-LLM, NIM, vLLM, and Ollama CUDA endpoints.',
		inputSchema: {
			type: 'object',
			properties: {
				probeEndpoints: { type: 'boolean', description: 'Also probe localhost TensorRT-RTX / NIM / Ollama HTTP endpoints (default true)' }
			}
		}
	},
	{
		name: 'tap_audit_cuda_kernel',
		description: 'Verify CUDA C/C++ kernels (.cu/.cuh) for divergent __syncthreads() barriers, __shared__ memory hazards, missing grid bounds guards, unchecked CUDA API calls, and Nsight remediation tips.',
		inputSchema: {
			type: 'object',
			properties: {
				code: { type: 'string', description: 'CUDA C/C++ source code' },
				filePath: { type: 'string', description: 'Logical CUDA file path (default kernel.cu)' }
			},
			required: ['code']
		}
	}
];

const MCP_RESOURCES = [
	{
		uri: 'tap://policy/soundness',
		name: 'TAP-4.0 Formal Two-Tier Soundness Boundary',
		mimeType: 'application/json',
		description: 'Documents decidable static CPG/contract bounds vs runtime test-oracle semantics.'
	},
	{
		uri: 'tap://capabilities/engines',
		name: 'Pixel9 TAP-4.0 Verification Capabilities',
		mimeType: 'application/json',
		description: 'Lists supported languages, checkers, backward slicing, and RLVR scoring primitives.'
	}
];

function readMcpResource(uri) {
	if (uri === 'tap://policy/soundness') {
		return JSON.stringify({
			protocol: 'TAP-4.0',
			tier1StaticDecidable: [
				'Lexical & cross-module symbol grounding (R^-(V_term))',
				'Transitive dead-subgraph and mutual-cycle detection (ExigenesisAnomaly)',
				'TypeScript Compiler API TypeChecker diagnostics across modules',
				'Formal contracts: brace-matched loop termination invariants, eval/exec/shell=True bans, CUDA divergent __syncthreads()/shared-memory hazards'
			],
			tier2RuntimeOracle: [
				'Domain business logic equivalence (e.g., operator inversion a - b vs a + b)',
				'Boundary off-by-one runtime behavior verified by TerminalTestRunnerValidator'
			]
		}, null, 2);
	}
	if (uri === 'tap://capabilities/engines') {
		return JSON.stringify({
			server: 'pixel9-tap-mcp',
			version: '4.1.0',
			supportedLanguages: ['typescript', 'javascript', 'python', 'cuda', 'cpp', 'go', 'rust', 'java', 'kotlin'],
			nativePythonAstAvailable: Boolean(findPythonRuntime()),
			nvidiaIntegrations: ['TensorRT-RTX', 'TensorRT-LLM', 'NVIDIA NIM', 'NeMo-RL GRPO', 'RTX-AI-Toolkit LoRA', 'cuVS', 'Nsight Copilot MCP'],
			toolCount: MCP_TOOLS.length
		}, null, 2);
	}
	throw new Error(`Unknown MCP resource: ${uri}`);
}

function executeMcpTool(name, args) {
	if (name === 'tap_verify_code') {
		const code = String(args?.code ?? '');
		const filePath = String(args?.filePath ?? 'input.ts');
		const ast = TelolexicAuditorAST.auditCached(code, filePath, {
			enableTransitiveCone: args?.enableTransitiveCone !== false,
			useTypeChecker: args?.useTypeChecker !== false
		});
		const contracts = verifyFormalContracts(code, filePath);
		const passed = ast.verdict === 'Verified' && contracts.isValid;
		return {
			verdict: passed ? 'Verified' : 'PhysicsViolation',
			filePath,
			confidenceScore: Math.min(ast.score ?? 95, contracts.confidenceScore),
			backwardReachableCount: ast.reachabilityMetrics?.backwardReachableCount ?? 0,
			maxConeDepth: ast.reachabilityMetrics?.maxConeDepth ?? 0,
			unresolvedDependencies: ast.unresolvedDependencies,
			deadCode: ast.deadCode.map(d => ({ name: d.name, line: d.definedAt.line, kind: d.kind })),
			typeErrors: ast.typeErrors,
			contractViolations: contracts.violations,
			details: ast.details
		};
	}

	if (name === 'tap_verify_project') {
		const files = args?.files && typeof args.files === 'object' ? args.files : {};
		const entryFiles = Array.isArray(args?.entryFiles) ? args.entryFiles : [];
		return TelolexicProjectAuditor.auditProject(files, { entryFiles });
	}

	if (name === 'tap_extract_causal_slice') {
		const files = args?.files && typeof args.files === 'object' ? args.files : {};
		const entryFile = String(args?.entryFile ?? '');
		const targetSymbol = args?.targetSymbol ? String(args.targetSymbol) : undefined;
		return TelolexicProjectAuditor.extractBackwardSlice(files, entryFile, targetSymbol);
	}

	if (name === 'tap_verify_python') {
		const code = String(args?.code ?? '');
		const filePath = String(args?.filePath ?? 'module.py');
		const tsRes = verifyPythonSource(code, filePath);
		const pyNative = runNativePythonAstCheck(code);
		if (pyNative.available && pyNative.ok === false) {
			const issues = [
				...tsRes.issues,
				{
					filePath,
					line: pyNative.line || 1,
					severity: 'error',
					category: 'NativePythonSyntaxError',
					message: `CPython ast.parse SyntaxError at line ${pyNative.line || 1}: ${pyNative.msg}`
				}
			];
			return {
				...tsRes,
				verdict: 'PhysicsViolation',
				nativePythonAstChecked: true,
				issues
			};
		}
		return { ...tsRes, nativePythonAstChecked: Boolean(pyNative.available) };
	}

	if (name === 'tap_verify_patch_diff') {
		const filePath = String(args?.filePath ?? 'patched.ts');
		const beforeRes = auditPolyglotFile(String(args?.beforeCode ?? ''), filePath);
		const afterRes = auditPolyglotFile(String(args?.afterCode ?? ''), filePath);
		const beforeMsgs = new Set(beforeRes.issues.map(i => `${i.category}:${i.message}`));
		const newRegressions = afterRes.issues.filter(i => !beforeMsgs.has(`${i.category}:${i.message}`));
		return {
			filePath,
			language: afterRes.language,
			beforeVerdict: beforeRes.verdict,
			afterVerdict: afterRes.verdict,
			introducedRegressions: newRegressions,
			regressionFree: afterRes.verdict === 'Verified' || newRegressions.length === 0
		};
	}

	if (name === 'tap_verify_polyglot') {
		const code = String(args?.code ?? '');
		const filePath = String(args?.filePath ?? 'code.ts');
		return auditPolyglotFile(code, filePath);
	}

	if (name === 'tap_verify_android_logcat') {
		const logcat = String(args?.logcat ?? '');
		const files = args?.files && typeof args.files === 'object' ? args.files : {};
		return analyzeAndroidLogcat(logcat, files);
	}

	if (name === 'tap_score_rlvr') {
		return scoreCandidateRlvr({
			prompt: String(args?.prompt ?? ''),
			files: args?.files && typeof args.files === 'object' ? args.files : {},
			entryFile: args?.entryFile ? String(args.entryFile) : undefined,
			testExitCode: typeof args?.testExitCode === 'number' ? args.testExitCode : undefined
		});
	}

	if (name === 'tap_audit_cuda_kernel') {
		const code = String(args?.code ?? '');
		const filePath = String(args?.filePath ?? 'kernel.cu');
		const audit = verifyCudaSource(code, filePath);
		return {
			...audit,
			nvidiaRecommendedTools: [
				'NVIDIA-AI-Blueprints/nsight-copilot (search_cuda_docs MCP)',
				'ncu --set full (NVIDIA Nsight Compute kernel roofline/occupancy check)',
				'compute-sanitizer --tool racecheck (CUDA shared-memory hazard check)'
			]
		};
	}

	throw new Error(`Unknown MCP tool: ${name}`);
}

async function executeMcpToolAsync(name, args) {
	if (name === 'tap_probe_rtx_hardware') {
		return await probeNvidiaRtxEnvironment({
			probeEndpoints: args?.probeEndpoints !== false
		});
	}
	return executeMcpTool(name, args);
}

let useContentLengthFraming = false;

function writeMessage(msg) {
	const json = JSON.stringify(msg);
	if (useContentLengthFraming) {
		const byteLen = Buffer.byteLength(json, 'utf8');
		process.stdout.write(`Content-Length: ${byteLen}\r\n\r\n${json}`);
	} else {
		process.stdout.write(`${json}\n`);
	}
}

export function handleJsonRpcMessage(req) {
	return handleJsonRpcSyncOrThrow(req, executeMcpTool);
}

export async function handleJsonRpcMessageAsync(req) {
	if (!req || typeof req !== 'object') {
		return null;
	}
	const { id, method, params } = req;
	if (id === undefined || id === null) {
		return null;
	}
	if (method === 'tools/call') {
		try {
			const toolName = params?.name;
			const toolArgs = params?.arguments ?? {};
			const result = await executeMcpToolAsync(toolName, toolArgs);
			return {
				jsonrpc: '2.0',
				id,
				result: {
					content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
					isError: false
				}
			};
		} catch (err) {
			return {
				jsonrpc: '2.0',
				id,
				result: {
					content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
					isError: true
				}
			};
		}
	}
	return handleJsonRpcSyncOrThrow(req, executeMcpTool);
}

function handleJsonRpcSyncOrThrow(req, syncToolRunner) {
	if (!req || typeof req !== 'object') {
		return null;
	}
	const { id, method, params } = req;

	if (id === undefined || id === null) {
		return null;
	}

	if (method === 'initialize') {
		return {
			jsonrpc: '2.0',
			id,
			result: {
				protocolVersion: '2024-11-05',
				capabilities: { tools: {}, resources: {} },
				serverInfo: { name: 'pixel9-tap-mcp', version: '4.1.0' }
			}
		};
	}

	if (method === 'ping') {
		return { jsonrpc: '2.0', id, result: {} };
	}

	if (method === 'tools/list') {
		return { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } };
	}

	if (method === 'resources/list') {
		return { jsonrpc: '2.0', id, result: { resources: MCP_RESOURCES } };
	}

	if (method === 'resources/read') {
		try {
			const uri = String(params?.uri ?? '');
			const text = readMcpResource(uri);
			return {
				jsonrpc: '2.0',
				id,
				result: { contents: [{ uri, mimeType: 'application/json', text }] }
			};
		} catch (err) {
			return { jsonrpc: '2.0', id, error: { code: -32602, message: err instanceof Error ? err.message : String(err) } };
		}
	}

	if (method === 'tools/call') {
		try {
			const toolName = params?.name;
			const toolArgs = params?.arguments ?? {};
			const result = syncToolRunner(toolName, toolArgs);
			return {
				jsonrpc: '2.0',
				id,
				result: {
					content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
					isError: false
				}
			};
		} catch (err) {
			return {
				jsonrpc: '2.0',
				id,
				result: {
					content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
					isError: true
				}
			};
		}
	}

	return {
		jsonrpc: '2.0',
		id,
		error: { code: -32601, message: `Method not found: ${method}` }
	};
}

const MAX_STDIO_BUFFER_BYTES = 16 * 1024 * 1024;

export function startMcpStdioServer() {
	let buffer = Buffer.alloc(0);

	process.stdin.on('data', (chunk) => {
		if (buffer.length + chunk.length > MAX_STDIO_BUFFER_BYTES) {
			writeMessage({
				jsonrpc: '2.0',
				id: null,
				error: { code: -32600, message: 'Input buffer exceeds 16MB safety limit' }
			});
			buffer = Buffer.alloc(0);
			return;
		}
		buffer = Buffer.concat([buffer, chunk]);
		while (buffer.length > 0) {
			const headerText = buffer.subarray(0, Math.min(64, buffer.length)).toString('utf8');
			if (/^Content-Length:/i.test(headerText)) {
				useContentLengthFraming = true;
				const headerEnd = buffer.indexOf('\r\n\r\n');
				if (headerEnd === -1) break;
				const rawHeaders = buffer.subarray(0, headerEnd).toString('utf8');
				const match = /Content-Length:\s*(\d+)/i.exec(rawHeaders);
				if (!match) {
					buffer = buffer.subarray(headerEnd + 4);
					continue;
				}
				const len = Number(match[1]);
				if (!Number.isSafeInteger(len) || len < 0 || len > MAX_STDIO_BUFFER_BYTES) {
					buffer = buffer.subarray(headerEnd + 4);
					continue;
				}
				const msgStart = headerEnd + 4;
				if (buffer.length < msgStart + len) break;
				const body = buffer.subarray(msgStart, msgStart + len).toString('utf8');
				buffer = buffer.subarray(msgStart + len);
				dispatchRawJson(body);
			} else {
				const nl = buffer.indexOf('\n');
				if (nl === -1) break;
				const line = buffer.subarray(0, nl).toString('utf8').trim();
				buffer = buffer.subarray(nl + 1);
				if (line) dispatchRawJson(line);
			}
		}
	});

	process.stdin.resume();
}

let dispatchQueue = Promise.resolve();

function dispatchRawJson(raw) {
	dispatchQueue = dispatchQueue.then(async () => {
		try {
			const req = JSON.parse(raw);
			const resp = await handleJsonRpcMessageAsync(req);
			if (resp) writeMessage(resp);
		} catch (err) {
			writeMessage({
				jsonrpc: '2.0',
				id: null,
				error: { code: -32700, message: `Parse error: ${err instanceof Error ? err.message : String(err)}` }
			});
		}
	});
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isMain) {
	startMcpStdioServer();
}
