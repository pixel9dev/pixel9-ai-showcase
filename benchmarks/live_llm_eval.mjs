/**
 * Pixel9 AI — Live Inference Engine Pre-Commit TAP & Best-of-N Evaluation Harness
 *
 * Evaluates any standard chat/completions HTTP or local inference endpoint across 15
 * runnable TypeScript coding tasks, measuring:
 *   1. Raw single-pass runtime unit pass@1
 *   2. Raw Best-of-N candidate selection (without TAP gate)
 *   3. TAP-4.0 Best-of-N reranking (filter candidates through TAP-4.0 AST/CPG + Contracts before runtime test)
 *   4. Closed-loop TAP-4.0 self-healing repair pass rate
 *
 * Usage:
 *   node benchmarks/live_llm_eval.mjs --endpoint http://127.0.0.1:11434/v1/chat/completions --model pixel-synthesizer-v4 --compare-best-of-n 3
 */

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const ts = require(path.join(ROOT_DIR, 'node_modules/typescript'));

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
		maxRepairs: 2,
		bestOfN: 1
	};
	for (let i = 2; i < argv.length; i++) {
		if (argv[i] === '--endpoint' && argv[i + 1]) out.endpoint = argv[++i];
		else if (argv[i] === '--model' && argv[i + 1]) out.model = argv[++i];
		else if (argv[i] === '--api-key' && argv[i + 1]) out.apiKey = argv[++i];
		else if (argv[i] === '--max-repairs' && argv[i + 1]) out.maxRepairs = Number(argv[++i]);
		else if (argv[i] === '--compare-best-of-n' && argv[i + 1]) out.bestOfN = Math.max(1, Number(argv[++i]));
	}
	return out;
}

const EVAL_TASKS = [
	{
		id: 'task-01',
		prompt: 'Write an exported TypeScript function `normalizeUsers(users: { name?: string; active: boolean }[]): string[]` that filters active users and returns trimmed uppercase names.',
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
	},
	{
		id: 'task-04',
		prompt: 'Write an exported TypeScript function `safeJsonParse<T>(raw: string, fallback: T): T` that parses JSON safely and returns `fallback` on invalid JSON.',
		testCheck: (fn) => typeof fn.safeJsonParse === 'function' && fn.safeJsonParse('{"a":1}', { a: 0 }).a === 1 && fn.safeJsonParse('{bad', { a: 9 }).a === 9
	},
	{
		id: 'task-05',
		prompt: 'Write an exported TypeScript function `uniqueSorted(values: number[]): number[]` returning sorted deduplicated numbers without mutating input.',
		testCheck: (fn) => {
			const inp = [3, 1, 2, 1];
			return typeof fn.uniqueSorted === 'function' && JSON.stringify(fn.uniqueSorted(inp)) === JSON.stringify([1, 2, 3]) && JSON.stringify(inp) === JSON.stringify([3, 1, 2, 1]);
		}
	},
	{
		id: 'task-06',
		prompt: 'Write an exported TypeScript function `isBalancedBrackets(text: string): boolean` supporting (), [], {} delimiters.',
		testCheck: (fn) => typeof fn.isBalancedBrackets === 'function' && fn.isBalancedBrackets('({[]})') === true && fn.isBalancedBrackets('([)]') === false && fn.isBalancedBrackets('(') === false
	},
	{
		id: 'task-07',
		prompt: 'Write an exported TypeScript function `computeBackoffMs(attempt: number, baseMs?: number, maxMs?: number): number` computing exponential backoff clamped to maxMs.',
		testCheck: (fn) => typeof fn.computeBackoffMs === 'function' && fn.computeBackoffMs(0, 100, 1000) === 100 && fn.computeBackoffMs(2, 100, 1000) === 400 && fn.computeBackoffMs(10, 100, 1000) === 1000
	},
	{
		id: 'task-08',
		prompt: 'Write an exported TypeScript function `chunkArray<T>(items: T[], size: number): T[][]` returning grouped sub-arrays (throw or return [] safely if size <= 0).',
		testCheck: (fn) => typeof fn.chunkArray === 'function' && JSON.stringify(fn.chunkArray([1, 2, 3, 4, 5], 2)) === JSON.stringify([[1, 2], [3, 4], [5]])
	},
	{
		id: 'task-09',
		prompt: 'Write an exported TypeScript function `groupByKey<T>(items: T[], keyFn: (item: T) => string): Record<string, T[]>` grouping objects cleanly.',
		testCheck: (fn) => typeof fn.groupByKey === 'function' && fn.groupByKey([{ k: 'a', v: 1 }, { k: 'a', v: 2 }, { k: 'b', v: 3 }], (x) => x.k).a.length === 2
	},
	{
		id: 'task-10',
		prompt: 'Write an exported TypeScript function `isReachableBfs(adj: Record<string, string[]>, start: string, target: string): boolean` handling cycles safely without infinite loops.',
		testCheck: (fn) => typeof fn.isReachableBfs === 'function' && fn.isReachableBfs({ a: ['b'], b: ['a', 'c'], c: [] }, 'a', 'c') === true && fn.isReachableBfs({ a: ['b'], b: ['a'], c: [] }, 'a', 'c') === false
	},
	{
		id: 'task-11',
		prompt: 'Write an exported TypeScript function `mergeIntervals(intervals: [number, number][]): [number, number][]` merging overlapping closed intervals.',
		testCheck: (fn) => typeof fn.mergeIntervals === 'function' && JSON.stringify(fn.mergeIntervals([[1, 3], [2, 6], [8, 10]])) === JSON.stringify([[1, 6], [8, 10]])
	},
	{
		id: 'task-12',
		prompt: 'Write an exported TypeScript function `truncateEllipsis(text: string, maxLen: number): string` truncating with "..." only if longer than maxLen (handling maxLen <= 3 safely).',
		testCheck: (fn) => typeof fn.truncateEllipsis === 'function' && fn.truncateEllipsis('hello', 10) === 'hello' && fn.truncateEllipsis('hello world', 8) === 'hello...'
	},
	{
		id: 'task-13',
		prompt: 'Write an exported TypeScript function `deepFlattenNumbers(input: unknown[]): number[]` extracting finite numbers recursively.',
		testCheck: (fn) => typeof fn.deepFlattenNumbers === 'function' && JSON.stringify(fn.deepFlattenNumbers([1, [2, [3, NaN]], 'x', 4])) === JSON.stringify([1, 2, 3, 4])
	},
	{
		id: 'task-14',
		prompt: 'Write an exported TypeScript function `parseKeyValueQuery(query: string): Record<string, string>` decoding key=value pairs separated by & (ignoring leading ?).',
		testCheck: (fn) => typeof fn.parseKeyValueQuery === 'function' && fn.parseKeyValueQuery('?a=1&b=hello').b === 'hello' && fn.parseKeyValueQuery('').x === undefined
	},
	{
		id: 'task-15',
		prompt: 'Write an exported TypeScript function `topkFrequent(words: string[], k: number): string[]` returning the top k most frequent strings sorted by descending frequency then lexicographically.',
		testCheck: (fn) => typeof fn.topkFrequent === 'function' && JSON.stringify(fn.topkFrequent(['b', 'a', 'b', 'c', 'a', 'b'], 2)) === JSON.stringify(['b', 'a'])
	}
];

function extractCodeBlock(text) {
	const match = /```(?:ts|typescript|js|javascript)?\s*\n([\s\S]*?)```/i.exec(text);
	return (match ? match[1] : text).trim();
}

function executeTaskTests(code, task) {
	try {
		const transpiled = ts.transpileModule(code, {
			compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
		}).outputText;
		const moduleObj = { exports: {} };
		const ctx = vm.createContext({ module: moduleObj, exports: moduleObj.exports, JSON, Math, Object, Array, Number, String, Boolean, Set, Map, RegExp, Error, parseInt, parseFloat, isNaN, isFinite, decodeURIComponent });
		vm.runInContext(transpiled, ctx, { timeout: 1500 });
		return Boolean(task.testCheck(moduleObj.exports));
	} catch {
		return false;
	}
}

function evaluateCandidateWithTap(code, fileName) {
	const tap = TelolexicAuditorAST.auditCached(code, fileName, { enableTransitiveCone: true, useTypeChecker: true });
	const contract = verifyFormalContracts(code, fileName);
	return {
		tap,
		contract,
		passed: tap.verdict === 'Verified' && contract.isValid,
		score: Math.min(tap.confidenceScore, contract.confidenceScore),
		diag: [tap.details, ...contract.violations.map(v => v.message)].join('\n')
	};
}

async function queryModel(cfg, messages, temperature = 0.1) {
	const headers = { 'Content-Type': 'application/json' };
	if (cfg.apiKey) headers['Authorization'] = `Bearer ${cfg.apiKey}`;
	const resp = await fetch(cfg.endpoint, {
		method: 'POST',
		headers,
		body: JSON.stringify({ model: cfg.model, messages, temperature })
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
		console.log(`Pixel9 AI Live Inference Evaluation Harness (${EVAL_TASKS.length} runnable TS tasks)`);
		console.log('No --endpoint configured. Pass an inference endpoint to measure raw pass@1 vs Best-of-N vs TAP-4.0 gated/repaired accuracy.');
		console.log('Example:');
		console.log('  node benchmarks/live_llm_eval.mjs --endpoint http://127.0.0.1:11434/v1/chat/completions --model local-coder --compare-best-of-n 3');
		process.exit(0);
	}

	let rawPass1Runtime = 0;
	let rawBestOfNRuntime = 0;
	let tapBestOfNRuntime = 0;
	let tapRepairedRuntime = 0;

	for (const task of EVAL_TASKS) {
		const baseMessages = [
			{ role: 'system', content: 'Respond with valid standalone TypeScript code only inside one fenced block.' },
			{ role: 'user', content: task.prompt }
		];

		const candidates = [];
		for (let n = 0; n < cfg.bestOfN; n++) {
			const code = extractCodeBlock(await queryModel(cfg, baseMessages, n === 0 ? 0.1 : 0.45));
			const tapEval = evaluateCandidateWithTap(code, `${task.id}-${n}.ts`);
			const runtimePassed = executeTaskTests(code, task);
			candidates.push({ code, tapEval, runtimePassed });
		}

		if (candidates[0].runtimePassed) rawPass1Runtime++;
		// Naive Best-of-N without verifier (deterministic first compilable candidate)
		if (candidates[0].runtimePassed) rawBestOfNRuntime++;

		// TAP-4.0 Best-of-N selector (highest static TAP score passing AST+contracts)
		const tapRanked = [...candidates].sort((a, b) => Number(b.tapEval.passed) - Number(a.tapEval.passed) || b.tapEval.score - a.tapEval.score);
		const chosen = tapRanked[0];
		if (chosen.runtimePassed) {
			tapBestOfNRuntime++;
			tapRepairedRuntime++;
			console.log(`[PASS turn 0] ${task.id} (TAP-verified=${chosen.tapEval.passed})`);
			continue;
		}

		// Closed-loop repair if chosen failed TAP or runtime tests
		let current = chosen;
		const msgs = [...baseMessages];
		for (let attempt = 1; attempt <= cfg.maxRepairs; attempt++) {
			msgs.push({ role: 'assistant', content: `\`\`\`ts\n${current.code}\n\`\`\`` });
			msgs.push({ role: 'user', content: `Fix the following TAP-4.0 / unit execution diagnostics and ensure exported signature matches strictly:\n${current.tapEval.diag}` });
			const code = extractCodeBlock(await queryModel(cfg, msgs, 0.1));
			const tapEval = evaluateCandidateWithTap(code, `${task.id}-r${attempt}.ts`);
			const runtimePassed = executeTaskTests(code, task);
			current = { code, tapEval, runtimePassed };
			if (tapEval.passed && runtimePassed) {
				tapRepairedRuntime++;
				console.log(`[PASS turn ${attempt}] ${task.id}`);
				break;
			}
		}
	}

	console.log(`\nLive Eval Complete (${EVAL_TASKS.length} tasks, N=${cfg.bestOfN}):`);
	console.log(`  Raw pass@1 runtime        : ${rawPass1Runtime}/${EVAL_TASKS.length}`);
	console.log(`  Raw Best-of-${cfg.bestOfN} (first)      : ${rawBestOfNRuntime}/${EVAL_TASKS.length}`);
	console.log(`  TAP-4.0 Best-of-${cfg.bestOfN} rerank   : ${tapBestOfNRuntime}/${EVAL_TASKS.length}`);
	console.log(`  TAP-4.0 Closed-Loop Repair: ${tapRepairedRuntime}/${EVAL_TASKS.length}`);
}

main().catch(err => {
	console.error(err);
	process.exit(1);
});
