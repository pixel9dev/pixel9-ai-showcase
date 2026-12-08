/**
 * Pixel9 AI — SWE-Style Multi-File Patch Reranking & Backward-Slice Efficiency Harness
 *
 * Evaluates coding models (or a supplied external SWE-bench JSON dataset) across:
 *   1. Raw single-pass runtime test accuracy (pass@1)
 *   2. Naive Best-of-N (without TAP-4.0 gate)
 *   3. TAP-4.0 Best-of-N reranked using multi-file AST/CPG, RLVR reward & formal contracts
 *   4. Context token reduction achieved by TelolexicProjectAuditor.extractBackwardSlice
 *
 * Usage (live endpoint + external SWE dataset JSON):
 *   node benchmarks/swebench_tap_eval.mjs --dataset path/to/swe_tasks.json --endpoint http://127.0.0.1:11434/v1/chat/completions --model my-coder --compare-best-of-n 3
 *
 * Offline harness sanity check (verifies deterministic Best-of-N reranking pipeline):
 *   node benchmarks/swebench_tap_eval.mjs --self-test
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

function resolveCoreOutDir() {
	for (const rel of ['packages/tap-core/dist', 'extensions/telolexic-supervisor/out', 'reference-verifier/out']) {
		const candidate = path.join(ROOT_DIR, rel);
		if (fs.existsSync(path.join(candidate, 'projectAuditor.js'))) {
			return candidate;
		}
	}
	throw new Error('Compiled TAP core artifacts not found.');
}

const coreOut = resolveCoreOutDir();
const { TelolexicProjectAuditor } = require(path.join(coreOut, 'projectAuditor.js'));
const { scoreCandidateRlvr } = require(path.join(coreOut, 'rlvrVerifier.js'));

const SELF_TEST_CASES = [
	{
		id: 'swe-sim-01',
		entryFile: 'src/orders.ts',
		targetSymbol: 'computeOrderTotal',
		repoContextFiles: {
			'src/tax.ts': 'export function rateFor(region: string): number { return region === "EU" ? 0.2 : 0.05; }\nexport function deprecatedTaxLegacy(): number { return 99; }',
			'src/orders.ts': 'import { rateFor } from "./tax";\nexport function computeOrderTotal(cents: number, region: string): number { return Math.round(cents * (1 + rateFor(region))); }',
			'src/unusedReport.ts': 'export interface BigReportRow { id: string; sku: string; notes: string }\nexport function buildCsv(rows: BigReportRow[]): string { return rows.map(r => r.id).join(","); }',
			'src/legacyBilling.ts': 'export function formatReceiptText(total: number): string { return `Total=${total}`; }'
		},
		// Rollouts sorted worst-first to test that naive candidate[0] fails while TAP-4.0 RLVR Best-of-N reranks & picks candidate[1]
		candidateRollouts: [
			{
				'src/tax.ts': 'export function rateFor(region: string): number { return region === "EU" ? 0.2 : 0.05; }',
				'src/orders.ts': 'import { missingTaxFn } from "./tax";\nexport function computeOrderTotal(cents: number, region: string): number { return Math.round(cents * (1 + missingTaxFn(region))); }'
			},
			{
				'src/tax.ts': 'export function rateFor(region: string): number { return region === "EU" ? 0.2 : 0.05; }',
				'src/orders.ts': 'import { rateFor } from "./tax";\nexport function computeOrderTotal(cents: number, region: string): number { return Math.round(cents * (1 + rateFor(region))); }'
			}
		],
		verifyRuntime: (files) => {
			try {
				const taxOut = ts.transpileModule(files['src/tax.ts'], { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
				const ordOut = ts.transpileModule(files['src/orders.ts'], { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
				const taxMod = { exports: {} };
				vm.runInContext(taxOut, vm.createContext({ module: taxMod, exports: taxMod.exports }));
				const ordMod = { exports: {} };
				vm.runInContext(ordOut, vm.createContext({
					module: ordMod,
					exports: ordMod.exports,
					Math,
					require: (spec) => spec === './tax' ? taxMod.exports : {}
				}));
				return ordMod.exports.computeOrderTotal(1000, 'EU') === 1200;
			} catch {
				return false;
			}
		}
	}
];

function parseArgs(argv) {
	const cfg = {
		dataset: '',
		endpoint: process.env.PIXEL9_EVAL_ENDPOINT || '',
		model: process.env.PIXEL9_EVAL_MODEL || 'pixel-synthesizer-v4',
		apiKey: process.env.PIXEL9_EVAL_API_KEY || '',
		bestOfN: 3,
		selfTest: argv.includes('--self-test')
	};
	for (let i = 2; i < argv.length; i++) {
		if (argv[i] === '--dataset' && argv[i + 1]) cfg.dataset = argv[++i];
		else if (argv[i] === '--endpoint' && argv[i + 1]) cfg.endpoint = argv[++i];
		else if (argv[i] === '--model' && argv[i + 1]) cfg.model = argv[++i];
		else if (argv[i] === '--api-key' && argv[i + 1]) cfg.apiKey = argv[++i];
		else if (argv[i] === '--compare-best-of-n' && argv[i + 1]) cfg.bestOfN = Math.max(1, Number(argv[++i]));
	}
	return cfg;
}

async function runSelfTest() {
	console.log('Running offline deterministic Best-of-N reranking + backward-slice pipeline self-test (NOT live LLM benchmark numbers):');
	let naivePass = 0;
	let tapRerankedPass = 0;
	let totalTokensSavedPct = 0;

	for (const tc of SELF_TEST_CASES) {
		const slice = TelolexicProjectAuditor.extractBackwardSlice(tc.repoContextFiles, tc.entryFile, tc.targetSymbol);
		totalTokensSavedPct += slice.tokenReductionPercent;

		if (tc.verifyRuntime(tc.candidateRollouts[0])) {
			naivePass++;
		}

		const scored = tc.candidateRollouts.map(files => ({
			files,
			rlvr: scoreCandidateRlvr({ prompt: tc.id, files, entryFile: tc.entryFile, targetSymbol: tc.targetSymbol })
		})).sort((a, b) => Number(b.rlvr.passed) - Number(a.rlvr.passed) || b.rlvr.compositeReward - a.rlvr.compositeReward);

		if (tc.verifyRuntime(scored[0].files) && scored[0].rlvr.passed) {
			tapRerankedPass++;
		}
		console.log(`  [${tc.id}] Slice saved ${slice.tokenReductionPercent}% context tokens (${slice.estimatedOriginalTokens}->${slice.estimatedSlicedTokens}) | Naive=${tc.verifyRuntime(tc.candidateRollouts[0])} | TAP-Reranked=${tc.verifyRuntime(scored[0].files)} (RLVR=${scored[0].rlvr.compositeReward})`);
	}

	console.log(`Self-test summary: Naive=${naivePass}/${SELF_TEST_CASES.length}, TAP-4.0 Reranked=${tapRerankedPass}/${SELF_TEST_CASES.length}, Avg Slice Reduction=${(totalTokensSavedPct / SELF_TEST_CASES.length).toFixed(1)}%`);
	if (tapRerankedPass !== SELF_TEST_CASES.length) {
		process.exit(1);
	}
}

async function main() {
	const cfg = parseArgs(process.argv);
	if (cfg.selfTest) {
		await runSelfTest();
		return;
	}
	if (!cfg.dataset || !cfg.endpoint) {
		console.log('Pixel9 AI External SWE Multi-File Reranking Harness');
		console.log('Pass --dataset <tasks.json> and --endpoint <chat/completions URL> to measure real external repo Best-of-N lift.');
		console.log('Or run offline pipeline self-test with: node benchmarks/swebench_tap_eval.mjs --self-test');
		process.exit(0);
	}

	const rawDataset = JSON.parse(fs.readFileSync(path.resolve(cfg.dataset), 'utf8'));
	const tasks = Array.isArray(rawDataset) ? rawDataset : (rawDataset.tasks || []);
	let rawPass = 0;
	let tapRerankPass = 0;

	for (const t of tasks) {
		const slice = TelolexicProjectAuditor.extractBackwardSlice(t.files || {}, t.entryFile, t.targetSymbol);
		const headers = { 'Content-Type': 'application/json' };
		if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;
		const candidates = [];
		for (let i = 0; i < cfg.bestOfN; i++) {
			const resp = await fetch(cfg.endpoint, {
				method: 'POST',
				headers,
				body: JSON.stringify({
					model: cfg.model,
					temperature: i === 0 ? 0.1 : 0.4,
					messages: [
						{ role: 'system', content: 'Return JSON object mapping relative file paths to updated TypeScript code.' },
						{ role: 'user', content: `Issue: ${t.prompt}\n\nCausal Backward Slice:\n${slice.slicedContext}` }
					]
				})
			});
			const data = await resp.json();
			const content = data.choices?.[0]?.message?.content || '{}';
			let patchedFiles = t.files || {};
			try {
				patchedFiles = { ...(t.files || {}), ...JSON.parse(content) };
			} catch {
				// Keep fallback
			}
			const rlvr = scoreCandidateRlvr({ prompt: t.prompt, files: patchedFiles, entryFile: t.entryFile, targetSymbol: t.targetSymbol });
			candidates.push({ patchedFiles, rlvr });
		}
		if (candidates[0]?.rlvr.passed) rawPass++;
		const best = [...candidates].sort((a, b) => Number(b.rlvr.passed) - Number(a.rlvr.passed) || b.rlvr.compositeReward - a.rlvr.compositeReward)[0];
		if (best?.rlvr.passed) tapRerankPass++;
	}

	console.log(`External Dataset Results (${tasks.length} tasks, N=${cfg.bestOfN}): Raw=${rawPass}/${tasks.length}, TAP-Reranked=${tapRerankPass}/${tasks.length}`);
}

main().catch(err => {
	console.error(err);
	process.exit(1);
});
