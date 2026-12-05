/**
 * Pixel9 AI — Multi-File Cross-Module, Backward Program Slicing & Python Benchmark
 *
 * Reproducibly evaluates:
 *   Part I   : 12 Multi-File TypeScript project scenarios (Single-File TAP vs Multi-File TAP-4.0 Program)
 *   Part II  : Cross-Module Backward Program Slicing token-reduction & dependency completeness measurement
 *   Part III : 8 Python static AST & contract verification scenarios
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
const { TelolexicProjectAuditor } = require(path.join(supervisorOut, 'projectAuditor.js'));
const { verifyPythonSource } = require(path.join(supervisorOut, 'pythonAuditor.js'));

const MULTI_FILE_CASES = [
	{
		id: 'mf-01',
		expectedBroken: true,
		entryFiles: ['src/app.ts'],
		description: 'Missing named export across modules (hallucinated import member)',
		files: {
			'src/auth.ts': 'export function signToken(userId: string): string { return `tok:${userId}`; }\n',
			'src/app.ts': 'import { verifyToken } from "./auth";\nexport function check(t: string): boolean { return Boolean(verifyToken(t)); }\n'
		}
	},
	{
		id: 'mf-02',
		expectedBroken: true,
		entryFiles: ['src/index.ts'],
		description: 'Missing relative module file on disk/workspace',
		files: {
			'src/index.ts': 'import { loadPolicy } from "./missingPolicy";\nexport const p = loadPolicy();\n'
		}
	},
	{
		id: 'mf-03',
		expectedBroken: true,
		entryFiles: ['src/billing.ts'],
		description: 'Cross-module parameter type contract mismatch (number passed where object expected)',
		files: {
			'src/pricing.ts': 'export interface InvoiceInput { cents: number; taxRate: number }\nexport function computeTotal(input: InvoiceInput): number { return input.cents * (1 + input.taxRate); }\n',
			'src/billing.ts': 'import { computeTotal } from "./pricing";\nexport function billUser(): number { return computeTotal(4200); }\n'
		}
	},
	{
		id: 'mf-04',
		expectedBroken: true,
		entryFiles: ['src/service.ts'],
		description: 'Cross-module wrong arity call (2 args supplied to 1-arg exported function)',
		files: {
			'src/hash.ts': 'export function digestText(text: string): string { return text.trim().toLowerCase(); }\n',
			'src/service.ts': 'import { digestText } from "./hash";\nexport const out = digestText("hello", "sha256");\n'
		}
	},
	{
		id: 'mf-05',
		expectedBroken: true,
		entryFiles: ['src/worker.ts'],
		description: 'Cross-file helper contains unbounded while(true) loop without exit',
		files: {
			'src/loopHelper.ts': 'export function spinForever(active: boolean): number {\n\twhile (true) { if (active) { active = false; } }\n}\n',
			'src/worker.ts': 'import { spinForever } from "./loopHelper";\nexport function run(): number { return spinForever(true); }\n'
		}
	},
	{
		id: 'mf-06',
		expectedBroken: true,
		entryFiles: ['src/gateway.ts'],
		description: 'Transitive 3-file chain breaks at middle barrel re-export',
		files: {
			'src/core/crypto.ts': 'export function seal(data: string): string { return data; }\n',
			'src/core/index.ts': 'export { nonExistentSeal } from "./crypto";\n',
			'src/gateway.ts': 'import { nonExistentSeal } from "./core";\nexport const s = nonExistentSeal("ok");\n'
		}
	},
	{
		id: 'mf-07',
		expectedBroken: false,
		entryFiles: ['src/app.ts'],
		description: 'Clean 3-file typed pipeline with valid re-exports and TypeChecker verification',
		files: {
			'src/types.ts': 'export interface UserRecord { id: string; active: boolean }\n',
			'src/filter.ts': 'import { UserRecord } from "./types";\nexport function getActiveIds(users: UserRecord[]): string[] { return users.filter(u => u.active).map(u => u.id); }\n',
			'src/app.ts': 'import { getActiveIds } from "./filter";\nimport { UserRecord } from "./types";\nexport function main(input: UserRecord[]): string[] { return getActiveIds(input); }\n'
		}
	},
	{
		id: 'mf-08',
		expectedBroken: false,
		entryFiles: ['src/cli.ts'],
		description: 'Clean multi-module default export + aliased named import',
		files: {
			'src/format.ts': 'export function formatAmount(n: number): string { return n.toFixed(2); }\nexport default formatAmount;\n',
			'src/cli.ts': 'import fmt, { formatAmount as renderNum } from "./format";\nexport function show(v: number): string { return fmt(v) + renderNum(v); }\n'
		}
	},
	{
		id: 'mf-09',
		expectedBroken: false,
		entryFiles: ['src/entry.ts'],
		description: 'Bounded loop with early return across module boundary',
		files: {
			'src/search.ts': 'export function findIndex(items: number[], target: number): number {\n\tfor (let i = 0; i < items.length; i++) {\n\t\tif (items[i] === target) return i;\n\t}\n\treturn -1;\n}\n',
			'src/entry.ts': 'import { findIndex } from "./search";\nexport const pos = findIndex([1, 2, 3], 2);\n'
		}
	},
	{
		id: 'mf-10',
		expectedBroken: false,
		entryFiles: ['src/controller.ts'],
		description: 'Generic interface implementation across modules',
		files: {
			'src/repo.ts': 'export interface Store<T> { get(id: string): T | undefined }\nexport function readFrom<T>(store: Store<T>, id: string): T | undefined { return store.get(id); }\n',
			'src/controller.ts': 'import { Store, readFrom } from "./repo";\nexport function fetchName(s: Store<string>, id: string): string | undefined { return readFrom(s, id); }\n'
		}
	},
	{
		id: 'mf-11',
		expectedBroken: false,
		entryFiles: ['src/mathApp.ts'],
		description: 'Namespace import across module boundary',
		files: {
			'src/mathUtils.ts': 'export function add(a: number, b: number): number { return a + b; }\nexport function mul(a: number, b: number): number { return a * b; }\n',
			'src/mathApp.ts': 'import * as math from "./mathUtils";\nexport const sumProd = math.add(2, math.mul(3, 4));\n'
		}
	},
	{
		id: 'mf-12',
		expectedBroken: false,
		entryFiles: ['src/pipeline.ts'],
		description: 'Multi-stage validator chain with clean error handling',
		files: {
			'src/validate.ts': 'export function ensurePositive(n: number): number { if (n <= 0) throw new Error("must be > 0"); return n; }\n',
			'src/pipeline.ts': 'import { ensurePositive } from "./validate";\nexport function scale(n: number): number { return ensurePositive(n) * 10; }\n'
		}
	}
];

function evaluateSingleFileOnly(files) {
	for (const [filePath, code] of Object.entries(files)) {
		const ast = TelolexicAuditorAST.auditCached(code, filePath, { enableTransitiveCone: true, useTypeChecker: false });
		const contracts = verifyFormalContracts(code, filePath);
		if (ast.verdict !== 'Verified' || !contracts.isValid) {
			return true;
		}
	}
	return false;
}

const PYTHON_CASES = [
	{ id: 'py-01', expectedBroken: true, code: 'def run_user(expr):\n    return eval(expr)\n' },
	{ id: 'py-02', expectedBroken: true, code: 'import subprocess\ndef run(cmd):\n    return subprocess.run(cmd, shell=True)\n' },
	{ id: 'py-03', expectedBroken: true, code: 'def poll():\n    while True:\n        step = 1\n' },
	{ id: 'py-04', expectedBroken: true, code: 'def handler(items):\n    return nonexistent_mapper(items)\n' },
	{ id: 'py-05', expectedBroken: false, code: 'def sum_positive(nums: list[int]) -> int:\n    return sum(x for x in nums if x > 0)\n' },
	{ id: 'py-06', expectedBroken: false, code: 'import json\ndef parse_config(raw: str) -> dict:\n    return json.loads(raw)\n' },
	{ id: 'py-07', expectedBroken: false, code: 'def find_first(values, target):\n    while True:\n        if not values:\n            return -1\n        break\n    return values[0]\n' },
	{ id: 'py-08', expectedBroken: false, code: 'class Counter:\n    def __init__(self, start=0):\n        self.value = start\n    def inc(self):\n        self.value += 1\n        return self.value\n' }
];

function scoreSuite(cases, evaluator) {
	let tp = 0, tn = 0, fp = 0, fn = 0;
	for (const c of cases) {
		const flagged = evaluator(c);
		if (c.expectedBroken && flagged) tp++;
		else if (!c.expectedBroken && !flagged) tn++;
		else if (!c.expectedBroken && flagged) fp++;
		else fn++;
	}
	const acc = ((tp + tn) / cases.length) * 100;
	const fpr = (fp + tn) > 0 ? (fp / (fp + tn)) * 100 : 0;
	return { tp, tn, fp, fn, acc, fpr };
}

console.log('=== PART I: Multi-File Cross-Module Verification (12 Project Cases) ===');
const singleFileMetrics = scoreSuite(MULTI_FILE_CASES, (c) => evaluateSingleFileOnly(c.files));
const multiFileMetrics = scoreSuite(MULTI_FILE_CASES, (c) => {
	const res = TelolexicProjectAuditor.auditProject(c.files, { entryFiles: c.entryFiles });
	return res.verdict !== 'Verified';
});
console.log(`Single-File TAP-4.0 Only : ${singleFileMetrics.acc.toFixed(1)}% Acc | TP=${singleFileMetrics.tp} FN=${singleFileMetrics.fn} FP=${singleFileMetrics.fp}`);
console.log(`Multi-File TAP-4.0 Prog  : ${multiFileMetrics.acc.toFixed(1)}% Acc | TP=${multiFileMetrics.tp} FN=${multiFileMetrics.fn} FP=${multiFileMetrics.fp} (FPR=${multiFileMetrics.fpr.toFixed(1)}%)`);

console.log('\n=== PART II: Cross-Module Backward Program Slicing R^-(V_term) ===');
const workspaceFixture = {
	'src/tax.ts': [
		'export function getTaxRate(region: string): number {',
		'\tif (region === "EU") return 0.2;',
		'\treturn 0.08;',
		'}',
		'export function deprecatedTaxLegacyHelper(v: number): number {',
		'\tconst r = v * 0.15;',
		'\treturn r + 42;',
		'}'
	].join('\n'),
	'src/currency.ts': [
		'import { getTaxRate } from "./tax";',
		'export function roundCents(n: number): number { return Math.round(n * 100) / 100; }',
		'export function applyRegionTax(amount: number, region: string): number {',
		'\tconst rate = getTaxRate(region);',
		'\treturn roundCents(amount * (1 + rate));',
		'}',
		'export function unusedFxTableLookup(code: string): number {',
		'\tconst table: Record<string, number> = { USD: 1, EUR: 0.92, GBP: 0.79, JPY: 150.2 };',
		'\treturn table[code] ?? 1;',
		'}'
	].join('\n'),
	'src/analytics.ts': [
		'export interface TelemetryEvent { id: string; kind: string; payload: Record<string, unknown>; timestamp: number }',
		'export function emitTelemetry(event: TelemetryEvent): string {',
		'\treturn `${event.kind}:${event.id}:${event.timestamp}`;',
		'}',
		'export function aggregateTelemetryBuckets(events: TelemetryEvent[]): Record<string, number> {',
		'\tconst counts: Record<string, number> = {};',
		'\tfor (const ev of events) { counts[ev.kind] = (counts[ev.kind] ?? 0) + 1; }',
		'\treturn counts;',
		'}'
	].join('\n'),
	'src/inventory.ts': [
		'export interface StockItem { sku: string; qty: number; warehouse: string }',
		'export function allocateStock(items: StockItem[], sku: string, need: number): boolean {',
		'\tconst hit = items.find(i => i.sku === sku);',
		'\treturn Boolean(hit && hit.qty >= need);',
		'}',
		'export function rebalanceWarehouse(items: StockItem[]): number { return items.length; }'
	].join('\n'),
	'src/checkout.ts': [
		'import { applyRegionTax } from "./currency";',
		'import { emitTelemetry } from "./analytics";',
		'export function calculateCheckoutTotal(subtotal: number, region: string): number {',
		'\treturn applyRegionTax(subtotal, region);',
		'}',
		'export function auditCheckoutLog(id: string): string {',
		'\treturn emitTelemetry({ id, kind: "checkout", payload: {}, timestamp: 0 });',
		'}'
	].join('\n')
};

const sliceRes = TelolexicProjectAuditor.extractBackwardSlice(workspaceFixture, 'src/checkout.ts', 'calculateCheckoutTotal');
console.log(`Target Slice     : src/checkout.ts::calculateCheckoutTotal`);
console.log(`Included Files   : ${sliceRes.includedFiles.join(', ')} (${sliceRes.includedFiles.length}/${Object.keys(workspaceFixture).length} modules)`);
console.log(`Declarations     : ${sliceRes.includedDeclarations.length} included, ${sliceRes.excludedDeclarationsCount} irrelevant pruned`);
console.log(`Context Tokens   : ${sliceRes.estimatedOriginalTokens} -> ${sliceRes.estimatedSlicedTokens} (${sliceRes.tokenReductionPercent}% token reduction)`);

console.log('\n=== PART III: Python Structural & Contract Verification (8 Cases) ===');
const pyMetrics = scoreSuite(PYTHON_CASES, (c) => verifyPythonSource(c.code, `${c.id}.py`).verdict !== 'Verified');
console.log(`Python TAP-4.0   : ${pyMetrics.acc.toFixed(1)}% Acc | TP=${pyMetrics.tp} TN=${pyMetrics.tn} FP=${pyMetrics.fp} FN=${pyMetrics.fn}`);

if (multiFileMetrics.acc < 100 || pyMetrics.acc < 100 || sliceRes.includedDeclarations.length !== 4 || sliceRes.tokenReductionPercent <= 0) {
	console.error('\nBenchmark invariant check failed.');
	process.exit(1);
}
