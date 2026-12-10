/**
 * End-to-End Verification Suite for Pixel9 TAP-4.0 MCP Server (8 Tools + Resources),
 * RLVR HTTP Server, Ed25519 Provenance CLI & Polyglot/Logcat CLI Subcommands.
 */

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRlvrHttpServer } from './rlvr-server.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function runMcpSession(requests) {
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [path.join(ROOT_DIR, 'mcp-server/server.mjs')], {
			cwd: ROOT_DIR,
			stdio: ['pipe', 'pipe', 'pipe']
		});

		let stdout = '';
		let stderr = '';
		const responses = [];

		child.stdout.on('data', (chunk) => {
			stdout += chunk.toString('utf8');
			let idx;
			while ((idx = stdout.indexOf('\n')) !== -1) {
				const line = stdout.slice(0, idx).trim();
				stdout = stdout.slice(idx + 1);
				if (line) responses.push(JSON.parse(line));
			}
		});
		child.stderr.on('data', (chunk) => {
			stderr += chunk.toString('utf8');
		});
		child.on('error', reject);
		child.on('close', (code) => {
			if (code !== 0) {
				reject(new Error(`MCP server exited with code ${code}: ${stderr}`));
				return;
			}
			resolve(responses);
		});

		for (const req of requests) {
			child.stdin.write(`${JSON.stringify(req)}\n`);
		}
		child.stdin.end();
	});
}

async function main() {
	console.log('1. Testing JSON-RPC 2.0 MCP Server (10 Tools + Resources) over stdio...');
	const responses = await runMcpSession([
		{ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } } },
		{ jsonrpc: '2.0', method: 'notifications/initialized' },
		{ jsonrpc: '2.0', id: 2, method: 'tools/list' },
		{ jsonrpc: '2.0', id: 3, method: 'resources/list' },
		{ jsonrpc: '2.0', id: 4, method: 'resources/read', params: { uri: 'tap://policy/soundness' } },
		{
			jsonrpc: '2.0',
			id: 5,
			method: 'tools/call',
			params: {
				name: 'tap_verify_code',
				arguments: { filePath: 'demo.ts', code: 'export function ok(n: number): number { return n + 1; }' }
			}
		},
		{
			jsonrpc: '2.0',
			id: 6,
			method: 'tools/call',
			params: {
				name: 'tap_verify_code',
				arguments: { filePath: 'bad.ts', code: 'export function bad(): number { return unknownHelper(); }' }
			}
		},
		{
			jsonrpc: '2.0',
			id: 7,
			method: 'tools/call',
			params: {
				name: 'tap_verify_project',
				arguments: {
					files: {
						'src/a.ts': 'export function greet(name: string): string { return name; }',
						'src/b.ts': 'import { missingFn } from "./a"; export const x = missingFn();'
					},
					entryFiles: ['src/b.ts']
				}
			}
		},
		{
			jsonrpc: '2.0',
			id: 8,
			method: 'tools/call',
			params: {
				name: 'tap_extract_causal_slice',
				arguments: {
					files: {
						'src/u.ts': 'export function add(a: number, b: number) { return a + b; }\nexport function unused(x: number) { return x * 2; }',
						'src/main.ts': 'import { add } from "./u";\nexport function run() { return add(1, 2); }'
					},
					entryFile: 'src/main.ts',
					targetSymbol: 'run'
				}
			}
		},
		{
			jsonrpc: '2.0',
			id: 9,
			method: 'tools/call',
			params: {
				name: 'tap_verify_python',
				arguments: { filePath: 'app.py', code: 'def unsafe(x):\n    return eval(x)\n' }
			}
		},
		{
			jsonrpc: '2.0',
			id: 10,
			method: 'tools/call',
			params: {
				name: 'tap_verify_patch_diff',
				arguments: {
					filePath: 'calc.ts',
					beforeCode: 'export function add(a: number, b: number): number { return a + b; }',
					afterCode: 'export function add(a: number, b: number): number { while(true) {} return a + b; }'
				}
			}
		},
		{
			jsonrpc: '2.0',
			id: 11,
			method: 'tools/call',
			params: {
				name: 'tap_verify_polyglot',
				arguments: {
					filePath: 'vecAdd.cu',
					code: '__global__ void vecAdd(int* out) { int i = threadIdx.x; if (threadIdx.x < 16) { __syncthreads(); } out[i] = i; }'
				}
			}
		},
		{
			jsonrpc: '2.0',
			id: 12,
			method: 'tools/call',
			params: {
				name: 'tap_verify_android_logcat',
				arguments: {
					logcat: 'FATAL EXCEPTION: main\njava.lang.NullPointerException: Attempt to invoke virtual method\n\tat com.pixel9.AuthActivity.onLogin(AuthActivity.kt:3)',
					files: {
						'app/AuthActivity.kt': 'class AuthActivity {\n  fun onLogin(token: String?) {\n    val len = token!!.length\n  }\n}\n'
					}
				}
			}
		},
		{
			jsonrpc: '2.0',
			id: 13,
			method: 'tools/call',
			params: {
				name: 'tap_score_rlvr',
				arguments: {
					prompt: 'Implement sum()',
					files: { 'src/sum.ts': 'export function sum(a: number, b: number): number { return a + b; }' },
					entryFile: 'src/sum.ts',
					testExitCode: 0
				}
			}
		},
		{
			jsonrpc: '2.0',
			id: 14,
			method: 'tools/call',
			params: {
				name: 'tap_audit_cuda_kernel',
				arguments: {
					filePath: 'softmax.cu',
					code: '__global__ void softmax(float* out) { int i = threadIdx.x; if (i < 8) { __syncthreads(); } out[i] = 1.0f; }'
				}
			}
		},
		{
			jsonrpc: '2.0',
			id: 15,
			method: 'tools/call',
			params: {
				name: 'tap_probe_rtx_hardware',
				arguments: { probeEndpoints: false }
			}
		}
	]);

	assert.strictEqual(responses.length, 15);
	assert.strictEqual(responses[0].result.serverInfo.name, 'pixel9-tap-mcp');
	assert.strictEqual(responses[1].result.tools.length, 10);
	assert.strictEqual(responses[2].result.resources.length, 2);
	assert.strictEqual(JSON.parse(responses[3].result.contents[0].text).protocol, 'TAP-4.0');

	const r5 = JSON.parse(responses[4].result.content[0].text);
	assert.strictEqual(r5.verdict, 'Verified');
	assert.strictEqual(typeof r5.confidenceScore, 'number');

	const r6 = JSON.parse(responses[5].result.content[0].text);
	assert.strictEqual(r6.verdict, 'PhysicsViolation');

	const r7 = JSON.parse(responses[6].result.content[0].text);
	assert.strictEqual(r7.verdict, 'PhysicsViolation');
	assert.strictEqual(r7.crossModuleDiagnostics.some(d => d.category === 'missing_export'), true);

	const r8 = JSON.parse(responses[7].result.content[0].text);
	assert.strictEqual(r8.includedDeclarations.length, 2);
	assert.strictEqual(r8.excludedDeclarationsCount, 1);

	const r9 = JSON.parse(responses[8].result.content[0].text);
	assert.strictEqual(r9.verdict, 'PhysicsViolation');

	const r10 = JSON.parse(responses[9].result.content[0].text);
	assert.strictEqual(r10.regressionFree, false);

	const r11 = JSON.parse(responses[10].result.content[0].text);
	assert.strictEqual(r11.language, 'cuda');
	assert.strictEqual(r11.verdict, 'PhysicsViolation');
	assert.strictEqual(r11.issues.some(i => i.category === 'DivergentBarrier'), true);

	const r12 = JSON.parse(responses[11].result.content[0].text);
	assert.strictEqual(r12.precursors.length, 1);
	assert.strictEqual(r12.junitReproducerStub.includes('NullPointerException'), true);

	const r13 = JSON.parse(responses[12].result.content[0].text);
	assert.strictEqual(r13.passed, true);
	assert.strictEqual(r13.compositeReward, 1);

	const r14 = JSON.parse(responses[13].result.content[0].text);
	assert.strictEqual(r14.verdict, 'PhysicsViolation');
	assert.strictEqual(Array.isArray(r14.nvidiaRecommendedTools), true);

	const r15 = JSON.parse(responses[14].result.content[0].text);
	assert.strictEqual(typeof r15.detected, 'boolean');
	assert.strictEqual(typeof r15.tier, 'string');
	console.log('   MCP Server JSON-RPC checks passed (15/15 messages across all 10 tools + 2 resources).');

	console.log('2. Testing RLVR & Logit-Mask HTTP Server endpoints...');
	const server = createRlvrHttpServer();
	await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
	try {
		const { port } = server.address();
		const baseUrl = `http://127.0.0.1:${port}`;
		const health = await fetch(`${baseUrl}/health`).then(r => r.json());
		assert.strictEqual(health.ok, true);

		const batch = await fetch(`${baseUrl}/score-batch`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				jsonl: true,
				format: 'nemo-rl',
				candidates: [
					{ id: 'c-good', prompt: 'Add', files: { 'a.ts': 'export function add(a: number, b: number) { return a + b; }' }, entryFile: 'a.ts', testExitCode: 0 },
					{ id: 'c-bad', prompt: 'Add', files: { 'a.ts': 'export function add(a: number, b: number) { return ghost(a, b); }' }, entryFile: 'a.ts', testExitCode: 1 }
				]
			})
		}).then(r => r.json());
		assert.strictEqual(batch.count, 2);
		assert.strictEqual(batch.scores[0].compositeReward > batch.scores[1].compositeReward, true);
		assert.strictEqual(batch.jsonl.split('\n').length, 2);
		assert.strictEqual(batch.nemoRlJsonl.includes('nemo-rl-grpo-v1'), true);

		const loraDataset = await fetch(`${baseUrl}/export-lora-dataset`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				minReward: 0.8,
				candidates: [
					{ id: 'c-good', prompt: 'Add', files: { 'a.ts': 'export function add(a: number, b: number) { return a + b; }' }, entryFile: 'a.ts', testExitCode: 0 },
					{ id: 'c-bad', prompt: 'Add', files: { 'a.ts': 'export function add(a: number, b: number) { return ghost(a, b); }' }, entryFile: 'a.ts', testExitCode: 1 }
				]
			})
		}).then(r => r.json());
		assert.strictEqual(loraDataset.includedCount, 1);
		assert.strictEqual(loraDataset.skippedCount, 1);
		assert.strictEqual(loraDataset.jsonl.includes('nvidia-rtx-ai-toolkit-lora'), true);

		const mask = await fetch(`${baseUrl}/logit-mask`, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				files: { 'a.ts': 'export function realHelper(n: number) { return n; }\n' },
				targetFile: 'a.ts',
				candidateTokens: ['realHelper', 'fakeHallucinatedFn', 'Math']
			})
		}).then(r => r.json());
		assert.strictEqual(mask.allowedTokens.includes('realHelper'), true);
		assert.strictEqual(mask.blockedTokens.includes('fakeHallucinatedFn'), true);
		assert.strictEqual(mask.logitBiasMask.fakeHallucinatedFn, -100);
		console.log('   RLVR HTTP Server & Logit-Mask checks passed.');
	} finally {
		await new Promise(resolve => server.close(resolve));
	}

	console.log('3. Testing tap-audit Polyglot CLI, Logcat Slicer & Ed25519 Provenance...');
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pixel9-cli-test-'));
	try {
		fs.mkdirSync(path.join(tmpDir, 'src'), { recursive: true });
		fs.writeFileSync(path.join(tmpDir, 'src/ok.ts'), 'export function square(n: number): number { return n * n; }\n');
		fs.writeFileSync(path.join(tmpDir, 'src/entry.ts'), 'import { square } from "./ok";\nexport function run(n: number): number { return square(n); }\n');
		fs.writeFileSync(path.join(tmpDir, 'src/ok.py'), 'def inc(n: int) -> int:\n    return n + 1\n');
		fs.writeFileSync(path.join(tmpDir, 'src/ok.go'), 'package main\nfunc ok(n int) int { return n + 1 }\n');
		fs.writeFileSync(path.join(tmpDir, 'src/ok.rs'), 'pub fn inc(n: i32) -> i32 { n + 1 }\n');
		fs.writeFileSync(path.join(tmpDir, 'src/ok.cu'), '__global__ void k(int* a, int n) { int i = blockIdx.x * blockDim.x + threadIdx.x; if (i < n) { a[i] += 1; } }\n');

		const passOut = execFileSync(process.execPath, [
			path.join(ROOT_DIR, 'mcp-server/cli.mjs'),
			'audit',
			tmpDir,
			'--entry',
			'src/entry.ts',
			'--json'
		], { encoding: 'utf8' });
		const parsedPass = JSON.parse(passOut);
		assert.strictEqual(parsedPass.verdict, 'Verified');
		assert.strictEqual(parsedPass.polyglotFilesAudited, 4);

		// Test Ed25519 keygen, attest & tamper-evident verification
		const keyPrefix = path.join(tmpDir, 'ci-signing');
		execFileSync(process.execPath, [path.join(ROOT_DIR, 'mcp-server/cli.mjs'), 'keygen', '--out-prefix', keyPrefix], { stdio: 'pipe' });
		const receiptPath = path.join(tmpDir, 'receipt.json');
		execFileSync(process.execPath, [
			path.join(ROOT_DIR, 'mcp-server/cli.mjs'),
			'attest',
			path.join(tmpDir, 'src'),
			'--key',
			`${keyPrefix}.key.pem`,
			'--actor',
			'agent',
			'--out',
			receiptPath
		], { stdio: 'pipe' });

		const verifyOk = JSON.parse(execFileSync(process.execPath, [
			path.join(ROOT_DIR, 'mcp-server/cli.mjs'),
			'verify-receipt',
			receiptPath,
			'--pub',
			`${keyPrefix}.pub.pem`,
			'--dir',
			path.join(tmpDir, 'src')
		], { encoding: 'utf8' }));
		assert.strictEqual(verifyOk.verified, true);

		// Tamper one disk file and verify Ed25519 Merkle check fails cleanly (exit 1)
		fs.writeFileSync(path.join(tmpDir, 'src/ok.ts'), 'export function square(n: number): number { return 0; }\n');
		let tamperBlocked = false;
		try {
			execFileSync(process.execPath, [
				path.join(ROOT_DIR, 'mcp-server/cli.mjs'),
				'verify-receipt',
				receiptPath,
				'--pub',
				`${keyPrefix}.pub.pem`,
				'--dir',
				path.join(tmpDir, 'src')
			], { stdio: 'pipe' });
		} catch (err) {
			tamperBlocked = err.status === 1;
		}
		assert.strictEqual(tamperBlocked, true);

		// Inject a Python violation and ensure CLI audit gate returns exit code 1
		fs.writeFileSync(path.join(tmpDir, 'src/bad.py'), 'def danger(cmd):\n    while True:\n        x = 1\n');
		let failedAsExpected = false;
		try {
			execFileSync(process.execPath, [
				path.join(ROOT_DIR, 'mcp-server/cli.mjs'),
				'audit',
				tmpDir,
				'--json'
			], { encoding: 'utf8', stdio: 'pipe' });
		} catch (err) {
			failedAsExpected = err.status === 1;
		}
		assert.strictEqual(failedAsExpected, true);

		const rtxProbeOut = JSON.parse(execFileSync(process.execPath, [
			path.join(ROOT_DIR, 'mcp-server/cli.mjs'),
			'rtx-probe',
			'--json'
		], { encoding: 'utf8' }));
		assert.strictEqual(typeof rtxProbeOut.detected, 'boolean');

		const nemoOut = JSON.parse(execFileSync(process.execPath, [
			path.join(ROOT_DIR, 'mcp-server/cli.mjs'),
			'nemo-rl-export',
			path.join(tmpDir, 'src'),
			'--format',
			'nemo-rl',
			'--json'
		], { encoding: 'utf8' }));
		assert.strictEqual(nemoOut.format, 'nemo-rl');
		assert.strictEqual(nemoOut.jsonl.includes('nemo-rl-grpo-v1'), true);

		console.log('   Polyglot CLI + Ed25519 provenance + NVIDIA RTX/NeMo-RL export verified.');
	} finally {
		fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
	}
}

main().catch(err => {
	console.error(err);
	process.exit(1);
});
