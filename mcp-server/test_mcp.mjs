/**
 * End-to-End Verification Suite for Pixel9 TAP-4.0 MCP Server & CLI
 * Spawns `mcp-server/server.mjs` over stdio JSON-RPC AND runs `mcp-server/cli.mjs`
 * on temporary TypeScript and Python projects.
 */

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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
				if (line) {
					responses.push(JSON.parse(line));
				}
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
	console.log('1. Testing JSON-RPC 2.0 MCP Server over stdio...');
	const responses = await runMcpSession([
		{ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } } },
		{ jsonrpc: '2.0', method: 'notifications/initialized' },
		{ jsonrpc: '2.0', id: 2, method: 'tools/list' },
		{
			jsonrpc: '2.0',
			id: 3,
			method: 'tools/call',
			params: {
				name: 'tap_verify_code',
				arguments: { filePath: 'demo.ts', code: 'export function ok(n: number): number { return n + 1; }' }
			}
		},
		{
			jsonrpc: '2.0',
			id: 4,
			method: 'tools/call',
			params: {
				name: 'tap_verify_code',
				arguments: { filePath: 'bad.ts', code: 'export function bad(): number { return unknownHelper(); }' }
			}
		},
		{
			jsonrpc: '2.0',
			id: 5,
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
			id: 6,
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
			id: 7,
			method: 'tools/call',
			params: {
				name: 'tap_verify_python',
				arguments: { filePath: 'app.py', code: 'def unsafe(x):\n    return eval(x)\n' }
			}
		}
	]);

	assert.strictEqual(responses.length, 7);
	assert.strictEqual(responses[0].result.serverInfo.name, 'pixel9-tap-mcp');
	assert.strictEqual(responses[1].result.tools.length, 4);

	const r3 = JSON.parse(responses[2].result.content[0].text);
	assert.strictEqual(r3.verdict, 'Verified');

	const r4 = JSON.parse(responses[3].result.content[0].text);
	assert.strictEqual(r4.verdict, 'PhysicsViolation');

	const r5 = JSON.parse(responses[4].result.content[0].text);
	assert.strictEqual(r5.verdict, 'PhysicsViolation');
	assert.strictEqual(r5.crossModuleDiagnostics.some(d => d.category === 'missing_export'), true);

	const r6 = JSON.parse(responses[5].result.content[0].text);
	assert.strictEqual(r6.includedDeclarations.length, 2);
	assert.strictEqual(r6.excludedDeclarationsCount, 1);

	const r7 = JSON.parse(responses[6].result.content[0].text);
	assert.strictEqual(r7.verdict, 'PhysicsViolation');
	console.log('   MCP Server JSON-RPC checks passed (7/7).');

	console.log('2. Testing tap-audit CLI against real disk projects...');
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pixel9-cli-test-'));
	try {
		fs.mkdirSync(path.join(tmpDir, 'src'), { recursive: true });
		fs.writeFileSync(path.join(tmpDir, 'src/ok.ts'), 'export function square(n: number): number { return n * n; }\n');
		fs.writeFileSync(path.join(tmpDir, 'src/entry.ts'), 'import { square } from "./ok";\nexport function run(n: number): number { return square(n); }\n');
		fs.writeFileSync(path.join(tmpDir, 'src/ok.py'), 'def inc(n: int) -> int:\n    return n + 1\n');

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

		// Inject a Python violation and ensure CLI returns exit code 1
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
		console.log('   tap-audit CLI pass/fail gate verified.');
	} finally {
		fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
	}
}

main().catch(err => {
	console.error(err);
	process.exit(1);
});
