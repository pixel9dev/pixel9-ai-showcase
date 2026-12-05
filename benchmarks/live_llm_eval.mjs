/**
 * Pixel9 AI — Live Inference Engine Pre-Commit TAP Auto-Repair Harness
 *
 * Allows independent researchers and enterprise evaluators to connect any standard chat/completions
 * HTTP or local sovereign inference endpoint (e.g., 127.0.0.1:11434) and measure real model pass@1
 * vs closed-loop TAP-4.0 self-healing pass rate, repair convergence turns, and aborted ungrounded code.
 *
 * Usage:
 *   node benchmarks/live_llm_eval.mjs --endpoint http://127.0.0.1:11434/v1/chat/completions --model pixel-synthesizer-v4
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const supervisorOut = fs.existsSync(path.join(ROOT_DIR, 'extensions/telolexic-supervisor/out/telolexia-ast.js'))
	? path.join(ROOT_DIR, 'extensions/telolexic-supervisor/out')
	: path.join(ROOT_DIR, 'reference-verifier/out');

const { TelolexicAuditorAST } = require(path.join(supervisorOut, 'telolexia-ast.js'));
const { verifyFormalContracts } = require(path.join(supervisorOut, 'contractVerifier.js'));

function parseArgs(argv) {
	const out = {
		endpoint: process.env.PIXEL9_EVAL_ENDPOINT || '',
		model: process.env.PIXEL9_EVAL_MODEL || 'pixel-synthesizer-v4',
		apiKey: process.env.PIXEL9_EVAL_API_KEY || '',
		maxRepairs: 2
	};
	for (let i = 2; i < argv.length; i++) {
		if (argv[i] === '--endpoint' && argv[i + 1]) out.endpoint = argv[++i];
		else if (argv[i] === '--model' && argv[i + 1]) out.model = argv[++i];
		else if (argv[i] === '--api-key' && argv[i + 1]) out.apiKey = argv[++i];
		else if (argv[i] === '--max-repairs' && argv[i + 1]) out.maxRepairs = Number(argv[++i]);
	}
	return out;
}

const EVAL_TASKS = [
	{
		id: 'task-01',
		prompt: 'Write an exported TypeScript function `normalizeUsers(users: { name?: string; active: boolean }[]): string[]` that filters active users and returns trimmed uppercase names with zero unused variables or unimported symbols.',
		testCheck: (fn) => typeof fn.normalizeUsers === 'function' && JSON.stringify(fn.normalizeUsers([{ name: ' alice ', active: true }, { name: 'bob', active: false }])) === JSON.stringify(['ALICE'])
	},
	{
		id: 'task-02',
		prompt: 'Write an exported TypeScript function `safeAverage(nums: number[]): number` that computes the arithmetic mean and returns 0 when the array is empty.',
		testCheck: (fn) => typeof fn.safeAverage === 'function' && fn.safeAverage([]) === 0 && fn.safeAverage([2, 4, 6]) === 4
	},
	{
		id: 'task-03',
		prompt: 'Write an exported TypeScript function `boundedRetryCount(attempts: number, maxLimit: number): number` without unbounded loops that clamps attempts between 0 and maxLimit.',
		testCheck: (fn) => typeof fn.boundedRetryCount === 'function' && fn.boundedRetryCount(-3, 5) === 0 && fn.boundedRetryCount(10, 5) === 5 && fn.boundedRetryCount(3, 5) === 3
	}
];

function extractCodeBlock(text) {
	const match = /```(?:ts|typescript|js|javascript)?\s*\n([\s\S]*?)```/i.exec(text);
	return (match ? match[1] : text).trim();
}

async function queryModel(cfg, messages) {
	const headers = { 'Content-Type': 'application/json' };
	if (cfg.apiKey) headers['Authorization'] = `Bearer ${cfg.apiKey}`;
	const resp = await fetch(cfg.endpoint, {
		method: 'POST',
		headers,
		body: JSON.stringify({ model: cfg.model, messages, temperature: 0.1 })
	});
	if (!resp.ok) {
		throw new Error(`HTTP ${resp.status}: ${await resp.text()}`);
	}
	const data = await resp.json();
	return data.choices?.[0]?.message?.content || '';
}

async function main() {
	const cfg = parseArgs(process.argv);
	if (!cfg.endpoint) {
		console.log('Pixel9 AI Live Inference Evaluation Harness');
		console.log('No --endpoint configured. Pass an inference endpoint to measure live pre-TAP vs post-TAP repair convergence.');
		console.log('Example:');
		console.log('  node benchmarks/live_llm_eval.mjs --endpoint http://127.0.0.1:11434/v1/chat/completions --model local-coder');
		process.exit(0);
	}

	let firstPassTapVerified = 0;
	let repairedTapVerified = 0;

	for (const task of EVAL_TASKS) {
		const messages = [
			{ role: 'system', content: 'Respond with valid standalone TypeScript code only inside one fenced block.' },
			{ role: 'user', content: task.prompt }
		];

		let code = extractCodeBlock(await queryModel(cfg, messages));
		let tap = TelolexicAuditorAST.auditCached(code, `${task.id}.ts`, { enableTransitiveCone: true, useTypeChecker: true });
		let contract = verifyFormalContracts(code, `${task.id}.ts`);

		if (tap.verdict === 'Verified' && contract.isValid) {
			firstPassTapVerified++;
			repairedTapVerified++;
			console.log(`[PASS turn 0] ${task.id}`);
			continue;
		}

		for (let attempt = 1; attempt <= cfg.maxRepairs; attempt++) {
			const diag = [
				tap.details,
				...contract.violations.map(v => v.message)
			].join('\n');
			messages.push({ role: 'assistant', content: `\`\`\`ts\n${code}\n\`\`\`` });
			messages.push({ role: 'user', content: `Fix the following TAP-4.0 verification diagnostics:\n${diag}` });
			code = extractCodeBlock(await queryModel(cfg, messages));
			tap = TelolexicAuditorAST.auditCached(code, `${task.id}.ts`, { enableTransitiveCone: true, useTypeChecker: true });
			contract = verifyFormalContracts(code, `${task.id}.ts`);
			if (tap.verdict === 'Verified' && contract.isValid) {
				repairedTapVerified++;
				console.log(`[PASS turn ${attempt}] ${task.id}`);
				break;
			}
		}
	}

	console.log(`\nLive Eval Complete: Initial TAP Verified=${firstPassTapVerified}/${EVAL_TASKS.length}, Post-Repair Verified=${repairedTapVerified}/${EVAL_TASKS.length}`);
}

main().catch(err => {
	console.error(err);
	process.exit(1);
});
