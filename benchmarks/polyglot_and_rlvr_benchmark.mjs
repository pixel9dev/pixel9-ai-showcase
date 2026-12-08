/**
 * Pixel9 AI — Polyglot (CUDA/C++/Go/Rust/JVM), Android Logcat, RLVR, Logit-Mask & Ed25519 Benchmark
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function resolveCoreOutDir() {
	for (const rel of ['packages/tap-core/dist', 'extensions/telolexic-supervisor/out', 'reference-verifier/out']) {
		const candidate = path.join(ROOT_DIR, rel);
		if (fs.existsSync(path.join(candidate, 'polyglotAuditor.js'))) {
			return candidate;
		}
	}
	throw new Error('Compiled TAP core artifacts not found.');
}

const coreOut = resolveCoreOutDir();
const { auditPolyglotFile } = require(path.join(coreOut, 'polyglotAuditor.js'));
const { analyzeAndroidLogcat } = require(path.join(coreOut, 'androidLogcatAuditor.js'));
const { scoreCandidateRlvr } = require(path.join(coreOut, 'rlvrVerifier.js'));
const { buildProjectSymbolTable, computeSymbolLogitMask } = require(path.join(coreOut, 'logitSymbolMasker.js'));
const { generateEd25519KeyPair, signProvenanceReceipt, verifyProvenanceReceipt } = require(path.join(coreOut, 'ed25519Attestation.js'));

const POLYGLOT_CASES = [
	// CUDA (6 cases: 3 broken, 3 clean)
	{ id: 'cuda-01', filePath: 'k1.cu', expectedBroken: true, code: '__global__ void k1(int* a) { int i = threadIdx.x; if (threadIdx.x < 16) { __syncthreads(); } a[i] = i; }' },
	{ id: 'cuda-02', filePath: 'k2.cu', expectedBroken: true, code: '__global__ void k2(int* out) { __shared__ int tile[64]; int t = threadIdx.x; tile[t] = t; int y = tile[(t + 1) % 64]; out[t] = y; }' },
	{ id: 'cuda-03', filePath: 'k3.cu', expectedBroken: true, code: 'void badCopy(char* dst, const char* src) { strcpy(dst, src); }' },
	{ id: 'cuda-04', filePath: 'k4.cu', expectedBroken: false, code: '__global__ void k4(float* out, int n) { int i = blockIdx.x * blockDim.x + threadIdx.x; if (i < n) { out[i] = out[i] * 2.0f; } }' },
	{ id: 'cuda-05', filePath: 'k5.cu', expectedBroken: false, code: '__global__ void k5(int* out, int n) { __shared__ int tile[64]; int t = threadIdx.x; tile[t] = t; __syncthreads(); int y = tile[(t + 1) % 64]; if (t < n) out[t] = y; }' },
	{ id: 'cuda-06', filePath: 'k6.cu', expectedBroken: false, code: 'cudaError_t allocBuf(void** ptr, size_t bytes) { cudaError_t err = cudaMalloc(ptr, bytes); return err; }' },

	// Go (6 cases: 3 broken, 3 clean)
	{ id: 'go-01', filePath: 'g1.go', expectedBroken: true, code: 'package main\nfunc spin() {\n\tfor {\n\t\tx := 1\n\t\t_ = x\n\t}\n}\n' },
	{ id: 'go-02', filePath: 'g2.go', expectedBroken: true, code: 'package main\nimport "os/exec"\nfunc run(c string) { exec.Command("sh", "-c", c) }\n' },
	{ id: 'go-03', filePath: 'g3.go', expectedBroken: true, code: 'package main\nfunc div(x int) int { return x / 0 }\n' },
	{ id: 'go-04', filePath: 'g4.go', expectedBroken: false, code: 'package main\nfunc add(a int, b int) int { return a + b }\n' },
	{ id: 'go-05', filePath: 'g5.go', expectedBroken: false, code: 'package main\nfunc find(nums []int, target int) int {\n\tfor i, v := range nums { if v == target { return i } }\n\treturn -1\n}\n' },
	{ id: 'go-06', filePath: 'g6.go', expectedBroken: false, code: 'package main\nfunc poll(done chan bool) {\n\tfor {\n\t\tif <-done { return }\n\t}\n}\n' },

	// Rust (6 cases: 3 broken, 3 clean)
	{ id: 'rs-01', filePath: 'r1.rs', expectedBroken: true, code: 'pub fn raw(p: *const i32) -> i32 { unsafe { *p } }\n' },
	{ id: 'rs-02', filePath: 'r2.rs', expectedBroken: true, code: 'pub fn forever() { loop { let _x = 1; } }\n' },
	{ id: 'rs-03', filePath: 'r3.rs', expectedBroken: true, code: 'pub fn bad_syntax() { let x = 1;\n' },
	{ id: 'rs-04', filePath: 'r4.rs', expectedBroken: false, code: 'pub fn safe_ptr(p: *const i32) -> i32 {\n\t// SAFETY: caller guarantees non-null aligned pointer\n\tunsafe { *p }\n}\n' },
	{ id: 'rs-05', filePath: 'r5.rs', expectedBroken: false, code: 'pub fn clamp(v: i32, lo: i32, hi: i32) -> i32 { if v < lo { lo } else if v > hi { hi } else { v } }\n' },
	{ id: 'rs-06', filePath: 'r6.rs', expectedBroken: false, code: 'pub fn bounded_loop(mut n: i32) -> i32 { loop { if n <= 0 { return 0; } n -= 1; } }\n' },

	// Java / Kotlin (6 cases: 3 broken, 3 clean)
	{ id: 'jvm-01', filePath: 'J1.java', expectedBroken: true, code: 'class J1 { void run(String c) throws Exception { Runtime.getRuntime().exec(c); } }\n' },
	{ id: 'jvm-02', filePath: 'K2.kt', expectedBroken: true, code: 'fun waitForever() { while (true) { val a = 1 } }\n' },
	{ id: 'jvm-03', filePath: 'J3.java', expectedBroken: true, code: 'class J3 { void open() { if (true) { int x = 1; }\n' },
	{ id: 'jvm-04', filePath: 'J4.java', expectedBroken: false, code: 'class J4 { int add(int a, int b) { return a + b; } }\n' },
	{ id: 'jvm-05', filePath: 'K5.kt', expectedBroken: false, code: 'fun safeLen(s: String?): Int = s?.length ?: 0\n' },
	{ id: 'jvm-06', filePath: 'K6.kt', expectedBroken: false, code: 'fun search(items: List<Int>, t: Int): Int { while (true) { return items.indexOf(t) } }\n' }
];

console.log('=== PART I: Polyglot (CUDA / Go / Rust / Java / Kotlin) 24-Case Verification ===');
let tp = 0, tn = 0, fp = 0, fn = 0;
const tPoly0 = performance.now();
for (const c of POLYGLOT_CASES) {
	const res = auditPolyglotFile(c.code, c.filePath);
	const flagged = res.verdict !== 'Verified';
	if (c.expectedBroken && flagged) tp++;
	else if (!c.expectedBroken && !flagged) tn++;
	else if (!c.expectedBroken && flagged) {
		fp++;
		console.error(`  [FP] ${c.id}: ${res.summary}`);
	} else {
		fn++;
		console.error(`  [FN] ${c.id}: missed`);
	}
}
const polyElapsedMs = performance.now() - tPoly0;
const acc = ((tp + tn) / POLYGLOT_CASES.length) * 100;
const fpr = (fp + tn) > 0 ? (fp / (fp + tn)) * 100 : 0;
console.log(`Polyglot 24-Case Suite : ${acc.toFixed(1)}% Acc | TP=${tp} TN=${tn} FP=${fp} FN=${fn} (FPR=${fpr.toFixed(1)}%) in ${polyElapsedMs.toFixed(2)}ms`);

console.log('\n=== PART II: Android Logcat Crash Backward Causal Slicing ===');
const logcatRes = analyzeAndroidLogcat(
	'FATAL EXCEPTION: main\njava.lang.NullPointerException: null receiver\n\tat com.pixel9.ProfileLoader.loadBio(ProfileLoader.kt:4)',
	{
		'app/ProfileLoader.kt': [
			'package com.pixel9',
			'class ProfileLoader {',
			'  fun loadBio(bio: String?): String {',
			'    return bio!!.trim()',
			'  }',
			'}'
		].join('\n')
	}
);
console.log(`Logcat Slicer          : Matched=${logcatRes.matchedProjectFiles.join(',')} | Precursors=${logcatRes.precursors.length} | JUnit stub generated=${logcatRes.junitReproducerStub.includes('ProfileLoaderRegressionTest')}`);

console.log('\n=== PART III: RLVR Dense Rewarding, Constrained Logit Mask & Ed25519 Provenance ===');
const goodScore = scoreCandidateRlvr({
	prompt: 'Export double(n)',
	files: { 'src/m.ts': 'export function doubleVal(n: number): number { return n * 2; }' },
	entryFile: 'src/m.ts',
	testExitCode: 0
});
const badScore = scoreCandidateRlvr({
	prompt: 'Export double(n)',
	files: { 'src/m.ts': 'export function doubleVal(n: number): number { return unknownMult(n); }' },
	entryFile: 'src/m.ts',
	testExitCode: 1
});
console.log(`RLVR Dense Reward      : Good=${goodScore.compositeReward} (passed=${goodScore.passed}) vs Broken=${badScore.compositeReward} (passed=${badScore.passed})`);

const symTable = buildProjectSymbolTable({
	'src/auth.ts': 'export function verifySession(id: string) { return Boolean(id); }',
	'src/api.ts': 'import { verifySession } from "./auth";\nexport function check(user: string) { return verifySession(user); }'
}, 'src/api.ts');
const maskRes = computeSymbolLogitMask(symTable, ['verifySession', 'user', 'inventedTokenCheck', 'Math']);
console.log(`Logit Symbol Masker    : Allowed=${maskRes.allowedTokens.join(',')} | Masked(-100)=${maskRes.blockedTokens.join(',')}`);

const tEd0 = performance.now();
const kp = generateEd25519KeyPair();
const receipt = signProvenanceReceipt({
	agentId: 'bench-agent',
	actorRole: 'agent',
	files: { 'src/m.ts': 'export const ok = 1;' },
	verdict: 'Verified',
	summary: 'Verified workspace state'
}, kp.privateKeyPem, kp.keyId);
const verifiedClean = verifyProvenanceReceipt(receipt, kp.publicKeyPem, { 'src/m.ts': 'export const ok = 1;' });
const rejectedTamper = !verifyProvenanceReceipt(receipt, kp.publicKeyPem, { 'src/m.ts': 'export const ok = 999;' });
const edMs = performance.now() - tEd0;
console.log(`Ed25519 Provenance     : Verify=${verifiedClean} | TamperRejected=${rejectedTamper} | Time=${edMs.toFixed(2)}ms`);

if (acc < 100 || !logcatRes.precursors.length || goodScore.compositeReward <= badScore.compositeReward || !maskRes.blockedTokens.includes('inventedTokenCheck') || !verifiedClean || !rejectedTamper) {
	console.error('\nPolyglot/RLVR/Ed25519 benchmark invariant failed.');
	process.exit(1);
}
