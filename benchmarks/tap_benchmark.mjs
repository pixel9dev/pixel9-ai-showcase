/**
 * Pixel9 AI — Reproducible TAP-4.0 Verification Benchmark, Ablation & Boundary Runner
 *
 * Evaluates:
 *   Part I   : 80-Module CPG, Type & Execution Contract Benchmark across 5 configurations:
 *                1. SyntaxOnly Parser Baseline
 *                2. TAP-2.0 Regex Heuristic Baseline
 *                3. Ablation: Local Ref-Count AST (No Transitive Cone, No TypeChecker)
 *                4. Pixel9 TAP-4.0 Fast-Path (Transitive CPG Backward Cone + Formal Contracts)
 *                5. Pixel9 TAP-4.0 Full (+ TypeScript Compiler API TypeChecker)
 *   Part II  : Dead-Subgraph Node Recall Comparison (Local Ref-Count vs. Transitive Backward Cone R^-)
 *   Part III : Out-of-Scope Semantic Boundary Probes (verifies that purely semantic/logic bugs
 *              require runtime unit/property tests alongside static CPG verification)
 */

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const ts = require(path.join(ROOT_DIR, 'node_modules/typescript'));

// Support running both inside full Pixel9 IDE repo and inside standalone showcase kit
const supervisorOut = fs.existsSync(path.join(ROOT_DIR, 'extensions/telolexic-supervisor/out/telolexia-ast.js'))
	? path.join(ROOT_DIR, 'extensions/telolexic-supervisor/out')
	: path.join(ROOT_DIR, 'reference-verifier/out');

const { TelolexicAuditorAST } = require(path.join(supervisorOut, 'telolexia-ast.js'));
const { TelolexicAuditor } = require(path.join(supervisorOut, 'telolexia.js'));
const { verifyFormalContracts } = require(path.join(supervisorOut, 'contractVerifier.js'));

const corpusPath = path.join(__dirname, 'dataset/tap_eval_corpus.json');
const corpus = JSON.parse(fs.readFileSync(corpusPath, 'utf8'));

function runSyntaxOnly(code, fileName) {
	const sf = ts.createSourceFile(fileName, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
	const parseDiagnostics = sf.parseDiagnostics || [];
	return parseDiagnostics.length > 0;
}

const systems = [
	{
		name: 'Baseline 1: SyntaxOnly Parser',
		evaluate: (c) => runSyntaxOnly(c.code, `${c.id}.ts`)
	},
	{
		name: 'Baseline 2: TAP-2.0 Regex Heuristic',
		evaluate: (c) => {
			const res = TelolexicAuditor.auditCode(c.code);
			return res.verdict !== 'Verified';
		}
	},
	{
		name: 'Ablation: Local Ref-Count AST (No Transitive Cone)',
		evaluate: (c) => {
			const v = TelolexicAuditorAST.auditCached(c.code, `${c.id}.ts`, {
				enableTransitiveCone: false,
				useTypeChecker: false
			});
			return v.verdict !== 'Verified';
		}
	},
	{
		name: 'Pixel9 TAP-4.0 Fast-Path (Transitive Cone + Contracts)',
		evaluate: (c) => {
			const astVerdict = TelolexicAuditorAST.auditCached(c.code, `${c.id}.ts`, {
				enableTransitiveCone: true,
				useTypeChecker: false
			});
			const contractVerdict = verifyFormalContracts(c.code, `${c.id}.ts`);
			return astVerdict.verdict !== 'Verified' || !contractVerdict.isValid;
		}
	},
	{
		name: 'Pixel9 TAP-4.0 Full (+ TypeScript TypeChecker)',
		evaluate: (c) => {
			const astVerdict = TelolexicAuditorAST.auditCached(c.code, `${c.id}.ts`, {
				enableTransitiveCone: true,
				useTypeChecker: true
			});
			const contractVerdict = verifyFormalContracts(c.code, `${c.id}.ts`);
			return astVerdict.verdict !== 'Verified' || !contractVerdict.isValid;
		}
	}
];

function percentile(sortedArr, p) {
	if (sortedArr.length === 0) return 0;
	const idx = Math.min(sortedArr.length - 1, Math.floor((p / 100) * sortedArr.length));
	return sortedArr[idx];
}

function round(val, digits = 2) {
	return Number(val.toFixed(digits));
}

const summaryResults = [];

for (const sys of systems) {
	let tp = 0, fp = 0, tn = 0, fn = 0;
	const perCategory = {};
	const misclassifications = [];
	const latencies = [];

	// Warmup single pass to eliminate JIT cold-start skew
	for (const c of corpus.cases.slice(0, 5)) {
		sys.evaluate(c);
	}

	// Uncached timing pass
	for (const c of corpus.cases) {
		if (!perCategory[c.category]) {
			perCategory[c.category] = { total: 0, flagged: 0, correct: 0 };
		}
		perCategory[c.category].total++;

		const t0 = performance.now();
		let flagged;
		if (sys.name.startsWith('Baseline 1') || sys.name.startsWith('Baseline 2')) {
			flagged = sys.evaluate(c);
		} else {
			const useTypeChecker = sys.name.includes('Full');
			const enableTransitiveCone = !sys.name.includes('No Transitive Cone');
			const auditor = new TelolexicAuditorAST(c.code, `${c.id}.ts`, { enableTransitiveCone, useTypeChecker });
			const astVerdict = auditor.audit();
			const checkContracts = sys.name.includes('TAP-4.0');
			const contractRes = checkContracts ? verifyFormalContracts(c.code, `${c.id}.ts`) : { isValid: true };
			flagged = astVerdict.verdict !== 'Verified' || !contractRes.isValid;
		}
		const dt = performance.now() - t0;
		latencies.push(dt);

		if (flagged) perCategory[c.category].flagged++;
		const isCorrect = (flagged === c.expectedDefect);
		if (isCorrect) perCategory[c.category].correct++;

		if (c.expectedDefect && flagged) tp++;
		else if (!c.expectedDefect && flagged) {
			fp++;
			misclassifications.push({ id: c.id, category: c.category, type: 'FalsePositive', desc: c.description });
		} else if (!c.expectedDefect && !flagged) tn++;
		else {
			fn++;
			misclassifications.push({ id: c.id, category: c.category, type: 'FalseNegative', desc: c.description });
		}
	}

	latencies.sort((a, b) => a - b);
	const total = tp + fp + tn + fn;
	const accuracy = ((tp + tn) / total) * 100;
	const precision = (tp + fp) > 0 ? (tp / (tp + fp)) * 100 : 0;
	const recall = (tp + fn) > 0 ? (tp / (tp + fn)) * 100 : 0;
	const f1 = (precision + recall) > 0 ? (2 * precision * recall) / (precision + recall) : 0;
	const fpr = (fp + tn) > 0 ? (fp / (fp + tn)) * 100 : 0;
	const meanLatency = latencies.reduce((a, b) => a + b, 0) / latencies.length;

	summaryResults.push({
		system: sys.name,
		totalSamples: total,
		confusionMatrix: { tp, fp, tn, fn },
		metrics: {
			accuracyPct: round(accuracy, 1),
			precisionPct: round(precision, 1),
			recallPct: round(recall, 1),
			f1Pct: round(f1, 1),
			falseRejectionRatePct: round(fpr, 1)
		},
		categoryDetectionPct: Object.fromEntries(
			Object.entries(perCategory).map(([cat, stats]) => [
				cat,
				{
					total: stats.total,
					correct: stats.correct,
					accuracyPct: round((stats.correct / stats.total) * 100, 1)
				}
			])
		),
		latencyMs: {
			mean: round(meanLatency, 2),
			p50: round(percentile(latencies, 50), 2),
			p95: round(percentile(latencies, 95), 2)
		},
		misclassifications
	});
}

// Part II: Exact Node-Level Dead-Subgraph Identification Comparison
// Evaluates exact dead bindings identified across all 12 Exigenesis cases (where chains/cycles have >1 dead symbol)
const expectedDeadSymbolsByCase = {
	'exig-01': ['unusedOffset'],
	'exig-02': ['deadEven', 'deadOdd'],
	'exig-03': ['step1', 'step2'],
	'exig-04': ['p1', 'p2', 'p3'],
	'exig-05': ['deadHelper'],
	'exig-06': ['deadLeaf', 'deadMid'],
	'exig-07': ['deadSecretKey'],
	'exig-08': ['orphanArr', 'item'],
	'exig-09': ['unusedHelper'],
	'exig-10': ['orphanAcc'],
	'exig-11': ['unusedTrim'],
	'exig-12': ['UnusedState']
};

const totalDeadNodesExpected = Object.values(expectedDeadSymbolsByCase).reduce((s, a) => s + a.length, 0);
let localRefNodesCaught = 0;
let transitiveConeNodesCaught = 0;

for (const [caseId, expectedNames] of Object.entries(expectedDeadSymbolsByCase)) {
	const c = corpus.cases.find(x => x.id === caseId);
	const localAudit = new TelolexicAuditorAST(c.code, `${caseId}.ts`, { enableTransitiveCone: false }).audit();
	const coneAudit = new TelolexicAuditorAST(c.code, `${caseId}.ts`, { enableTransitiveCone: true }).audit();
	const localFound = new Set(localAudit.deadCode.map(d => d.name));
	const coneFound = new Set(coneAudit.deadCode.map(d => d.name));
	for (const name of expectedNames) {
		if (localFound.has(name)) localRefNodesCaught++;
		if (coneFound.has(name)) transitiveConeNodesCaught++;
	}
}

// Part III: Out-of-Scope Semantic Boundary Probes (Demonstrating honest static vs. runtime separation)
const semanticBoundaryProbes = [
	{
		id: 'sem-01',
		description: 'Wrong arithmetic operator (returns a - b instead of a + b)',
		code: 'export function add(a: number, b: number): number { return a - b; }',
		assertFn: (exp) => exp.add(5, 3) === 8
	},
	{
		id: 'sem-02',
		description: 'Inverted comparison predicate (isAdult checks age < 18 instead of >= 18)',
		code: 'export function isAdult(age: number): boolean { return age < 18; }',
		assertFn: (exp) => exp.isAdult(21) === true && exp.isAdult(15) === false
	},
	{
		id: 'sem-03',
		description: 'Off-by-one boundary condition (returns undefined on last element access)',
		code: 'export function getLast(arr: number[]): number | undefined { return arr[arr.length]; }',
		assertFn: (exp) => exp.getLast([10, 20, 30]) === 30
	},
	{
		id: 'sem-04',
		description: 'Dynamic runtime division by zero via zero parameter (static unknown)',
		code: 'export function ratio(a: number, b: number): number { return a / b; }',
		assertFn: (exp) => Number.isFinite(exp.ratio(10, 0))
	}
];

const boundaryResults = [];
for (const probe of semanticBoundaryProbes) {
	const astVerdict = new TelolexicAuditorAST(probe.code, `${probe.id}.ts`, { enableTransitiveCone: true, useTypeChecker: true }).audit();
	const contractVerdict = verifyFormalContracts(probe.code, `${probe.id}.ts`);
	const staticVerdict = (astVerdict.verdict === 'Verified' && contractVerdict.isValid) ? 'Verified (Static Pass)' : 'Static Flagged';

	const transpiled = ts.transpileModule(probe.code, {
		compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
	}).outputText;
	const mod = { exports: {} };
	vm.runInNewContext(transpiled, { module: mod, exports: mod.exports });
	const runtimePassed = Boolean(probe.assertFn(mod.exports));

	boundaryResults.push({
		id: probe.id,
		description: probe.description,
		staticVerdict,
		runtimeOraclePassed: runtimePassed,
		hybridOutcome: (staticVerdict === 'Verified (Static Pass)' && runtimePassed) ? 'Accepted' : 'Rejected by Runtime Test Oracle'
	});
}

// Write machine-readable JSON output
const jsonOutPath = path.join(__dirname, 'results.json');
fs.writeFileSync(jsonOutPath, JSON.stringify({
	generatedAt: new Date().toISOString(),
	dataset: 'benchmarks/dataset/tap_eval_corpus.json',
	sampleCount: corpus.cases.length,
	results: summaryResults,
	nodeLevelExigenesisRecall: {
		totalExpectedDeadNodes: totalDeadNodesExpected,
		localRefCountAST: { caught: localRefNodesCaught, recallPct: round((localRefNodesCaught / totalDeadNodesExpected) * 100, 1) },
		transitiveConeTAP4: { caught: transitiveConeNodesCaught, recallPct: round((transitiveConeNodesCaught / totalDeadNodesExpected) * 100, 1) }
	},
	semanticBoundaryProbes: boundaryResults
}, null, 2));

// Write formatted Markdown report
const lines = [
	'# TAP-4.0 Reproducible Verification Benchmark Report',
	'',
	`Generated automatically by \`node benchmarks/tap_benchmark.mjs\` on \`${new Date().toISOString()}\` across **${corpus.cases.length} annotated TypeScript/JavaScript modules** (40 clean idiomatic controls + 40 injected defect modules across \`physics_violation\`, \`exigenesis_anomaly\`, \`type_mismatch\`, and \`contract_violation\`).`,
	'',
	'## I. Overall Comparison & Ablation Table (N = 80 Modules)',
	'',
	'| System / Configuration | Accuracy | Precision | Recall | F1 Score | False Rejection Rate (FPR) | TP / FP / TN / FN | Mean Latency | p95 Latency |',
	'| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |'
];

for (const r of summaryResults) {
	const cm = r.confusionMatrix;
	lines.push(
		`| **${r.system}** | ${r.metrics.accuracyPct}% | ${r.metrics.precisionPct}% | ${r.metrics.recallPct}% | ${r.metrics.f1Pct}% | ${r.metrics.falseRejectionRatePct}% | ${cm.tp} / ${cm.fp} / ${cm.tn} / ${cm.fn} | ${r.latencyMs.mean} ms | ${r.latencyMs.p95} ms |`
	);
}

lines.push('', '## II. Category-Level Breakdown (File-Level Accuracy per Evaluation Slice)', '');
lines.push('| System / Configuration | Clean Valid (40) | PhysicsViolation (12) | ExigenesisAnomaly (12) | TypeMismatch (8) | ContractViolation (8) |');
lines.push('| :--- | :---: | :---: | :---: | :---: | :---: |');

for (const r of summaryResults) {
	const c = r.categoryDetectionPct;
	lines.push(
		`| **${r.system}** | ${c.clean_valid.accuracyPct}% (${c.clean_valid.correct}/${c.clean_valid.total}) | ${c.physics_violation.accuracyPct}% (${c.physics_violation.correct}/${c.physics_violation.total}) | ${c.exigenesis_anomaly.accuracyPct}% (${c.exigenesis_anomaly.correct}/${c.exigenesis_anomaly.total}) | ${c.type_mismatch.accuracyPct}% (${c.type_mismatch.correct}/${c.type_mismatch.total}) | ${c.contract_violation.accuracyPct}% (${c.contract_violation.correct}/${c.contract_violation.total}) |`
	);
}

lines.push('', '## III. Node-Level Transitive Dead-Subgraph Ablation (18 Unreachable Symbols across 12 Exigenesis Cases)', '');
lines.push('| Analyzer | Exact Dead Symbols Identified | Node-Level Recall | Significance |');
lines.push('| :--- | :---: | :---: | :--- |');
lines.push(`| **Local Ref-Count AST** (\`usedAt.length == 0\`) | ${localRefNodesCaught} / ${totalDeadNodesExpected} | ${round((localRefNodesCaught / totalDeadNodesExpected) * 100, 1)}% | Misses mutual-recursion dead cycles (\`deadEven <-> deadOdd\`), self-mutations (\`+=\`), and intermediate dead chains (\`step1 -> step2\`). |`);
lines.push(`| **TAP-4.0 Transitive Cone** ($\\mathcal{R}^-(V_{\\text{term}})$) | ${transitiveConeNodesCaught} / ${totalDeadNodesExpected} | ${round((transitiveConeNodesCaught / totalDeadNodesExpected) * 100, 1)}% | Traces backward from terminal exports/returns/side-effects to prune entire unreachable subgraphs in one pass. |`);

lines.push('', '## IV. Out-of-Scope Semantic Boundary Probes (Why Static CPG Pairs with Runtime Tests)', '');
lines.push('To avoid overclaiming "zero-hallucination" beyond formal static bounds, this probe tests 4 semantically buggy yet syntactically/statically valid programs:');
lines.push('');
lines.push('| Probe ID | Semantic Fault | Static TAP-4.0 CPG Verdict | Runtime Test Oracle (`TerminalTestRunnerValidator`) | Combined System Verdict |');
lines.push('| :--- | :--- | :---: | :---: | :---: |');
for (const b of boundaryResults) {
	lines.push(`| \`${b.id}\` | ${b.description} | ${b.staticVerdict} | ${b.runtimeOraclePassed ? 'Passed' : 'Failed (Fault Caught)'} | **${b.hybridOutcome}** |`);
}

const mdOutPath = path.join(__dirname, 'RESULTS.md');
fs.writeFileSync(mdOutPath, lines.join('\n') + '\n');

console.log('\n=== TAP-4.0 REPRODUCIBLE BENCHMARK SUMMARY (N = ' + corpus.cases.length + ') ===\n');
for (const r of summaryResults) {
	console.log(`${r.system}`);
	console.log(`  Accuracy: ${r.metrics.accuracyPct}% | Precision: ${r.metrics.precisionPct}% | Recall: ${r.metrics.recallPct}% | F1: ${r.metrics.f1Pct}% | FPR: ${r.metrics.falseRejectionRatePct}% | Latency(mean/p95): ${r.latencyMs.mean}/${r.latencyMs.p95}ms`);
	console.log(`  CM(TP/FP/TN/FN): ${r.confusionMatrix.tp}/${r.confusionMatrix.fp}/${r.confusionMatrix.tn}/${r.confusionMatrix.fn}`);
}
console.log(`\nNode-Level Dead-Subgraph Recall: Local Ref-Count=${localRefNodesCaught}/${totalDeadNodesExpected} (${round((localRefNodesCaught / totalDeadNodesExpected) * 100, 1)}%) vs Transitive Cone R^-=${transitiveConeNodesCaught}/${totalDeadNodesExpected} (${round((transitiveConeNodesCaught / totalDeadNodesExpected) * 100, 1)}%)`);
console.log(`Out-of-Scope Semantic Boundary Probes Caught by Hybrid Runtime Oracle: ${boundaryResults.filter(b => !b.runtimeOraclePassed).length}/${boundaryResults.length}`);
console.log(`Written report to ${mdOutPath} and ${jsonOutPath}\n`);
