#!/usr/bin/env node
/**
 * tap-audit CLI — Model-Agnostic TAP-4.0 Polyglot, Multi-File, RLVR & Ed25519 Provenance Gate
 *
 * Commands:
 *   node mcp-server/cli.mjs audit <path...> [--entry <file>] [--strict] [--json]
 *   node mcp-server/cli.mjs slice <dir> --entry <file> [--symbol <name>] [--json]
 *   node mcp-server/cli.mjs logcat <traceFile> <dir> [--json]
 *   node mcp-server/cli.mjs rlvr-score <dir> [--prompt <text>] [--test-exit <n>] [--json]
 *   node mcp-server/cli.mjs keygen --out-prefix <pathPrefix>
 *   node mcp-server/cli.mjs attest <dir> --key <privateKey.pem> [--actor <human|agent|ci>] [--out <receipt.json>]
 *   node mcp-server/cli.mjs verify-receipt <receipt.json> --pub <publicKey.pem> [--dir <dir>]
 *   node mcp-server/cli.mjs mcp
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { startMcpStdioServer } from './server.mjs';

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
		if (fs.existsSync(path.join(c, 'projectAuditor.js'))) {
			return c;
		}
	}
	throw new Error('Could not locate compiled TAP core artifacts.');
}

const coreOut = resolveCoreOutDir();
const { TelolexicProjectAuditor } = require(path.join(coreOut, 'projectAuditor.js'));
const { auditPolyglotFile, detectLanguage } = require(path.join(coreOut, 'polyglotAuditor.js'));
const { analyzeAndroidLogcat } = require(path.join(coreOut, 'androidLogcatAuditor.js'));
const { scoreCandidateRlvr, formatNemoRlvrTrajectoryJsonl, formatRtxLoraSftJsonl } = require(path.join(coreOut, 'rlvrVerifier.js'));
const { generateEd25519KeyPair, signProvenanceReceipt, verifyProvenanceReceipt } = require(path.join(coreOut, 'ed25519Attestation.js'));
const { probeNvidiaRtxEnvironment } = require(path.join(coreOut, 'rtxHardware.js'));

const SKIP_DIRS = new Set(['node_modules', '.git', 'out', 'dist', '.pixel']);
const SUPPORTED_EXT = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py', '.cu', '.cuh', '.cpp', '.cc', '.h', '.hpp', '.go', '.rs', '.java', '.kt']);

function collectSourceFiles(targets) {
	const results = [];
	const walk = (absPath, rootBase) => {
		const stat = fs.statSync(absPath);
		if (stat.isFile()) {
			const rel = path.relative(rootBase, absPath).replace(/\\/g, '/') || path.basename(absPath);
			results.push({ absPath, relPath: rel });
			return;
		}
		if (stat.isDirectory()) {
			for (const entry of fs.readdirSync(absPath, { withFileTypes: true })) {
				if (entry.isDirectory()) {
					if (!SKIP_DIRS.has(entry.name)) {
						walk(path.join(absPath, entry.name), rootBase);
					}
				} else if (entry.isFile()) {
					const ext = path.extname(entry.name).toLowerCase();
					if (SUPPORTED_EXT.has(ext)) {
						const full = path.join(absPath, entry.name);
						results.push({ absPath: full, relPath: path.relative(rootBase, full).replace(/\\/g, '/') });
					}
				}
			}
		}
	};

	const cwd = process.cwd();
	for (const rawTarget of targets) {
		const abs = path.resolve(cwd, rawTarget);
		if (!fs.existsSync(abs)) {
			throw new Error(`Path does not exist: ${rawTarget}`);
		}
		const base = fs.statSync(abs).isDirectory() ? abs : cwd;
		walk(abs, base);
	}
	return results;
}

function readFileMap(targets) {
	const map = {};
	for (const f of collectSourceFiles(targets)) {
		map[f.relPath] = fs.readFileSync(f.absPath, 'utf8');
	}
	return map;
}

function parseFlags(argv) {
	const positional = [];
	const entries = [];
	const opts = {
		symbol: undefined,
		strict: false,
		json: false,
		prompt: 'Verify task',
		testExit: undefined,
		outPrefix: 'tap-key',
		keyPath: undefined,
		pubPath: undefined,
		outPath: undefined,
		dirPath: undefined,
		actor: 'ci',
		format: 'nemo-rl'
	};

	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === '--entry' && argv[i + 1]) entries.push(argv[++i].replace(/\\/g, '/'));
		else if (arg === '--symbol' && argv[i + 1]) opts.symbol = argv[++i];
		else if (arg === '--strict') opts.strict = true;
		else if (arg === '--json') opts.json = true;
		else if (arg === '--prompt' && argv[i + 1]) opts.prompt = argv[++i];
		else if (arg === '--test-exit' && argv[i + 1]) opts.testExit = Number(argv[++i]);
		else if (arg === '--out-prefix' && argv[i + 1]) opts.outPrefix = argv[++i];
		else if (arg === '--key' && argv[i + 1]) opts.keyPath = argv[++i];
		else if (arg === '--pub' && argv[i + 1]) opts.pubPath = argv[++i];
		else if (arg === '--out' && argv[i + 1]) opts.outPath = argv[++i];
		else if (arg === '--dir' && argv[i + 1]) opts.dirPath = argv[++i];
		else if (arg === '--actor' && argv[i + 1]) opts.actor = argv[++i];
		else if (arg === '--format' && argv[i + 1]) opts.format = argv[++i];
		else positional.push(arg);
	}
	return { positional, entries, ...opts };
}

function printHelp() {
	console.log(`Pixel9 TAP-4.0 Verification CLI
Usage:
  tap-audit audit <file-or-dir...> [--entry <file>] [--strict] [--json]
  tap-audit slice <dir> --entry <file> [--symbol <name>] [--json]
  tap-audit logcat <traceFile> <dir> [--json]
  tap-audit rlvr-score <dir> [--entry <file>] [--prompt <text>] [--test-exit <n>] [--json]
  tap-audit keygen --out-prefix <prefix>
  tap-audit attest <dir> --key <priv.pem> [--actor <human|agent|ci>] [--out <receipt.json>]
  tap-audit verify-receipt <receipt.json> --pub <pub.pem> [--dir <dir>]
  tap-audit rtx-probe [--json]
  tap-audit nemo-rl-export <dir> [--format <nemo-rl|rtx-lora>] [--prompt <text>] [--test-exit <n>] [--out <file.jsonl>]
  tap-audit mcp`);
}

async function main() {
	const args = process.argv.slice(2);
	const cmd = args[0];

	if (!cmd || cmd === '--help' || cmd === '-h') {
		printHelp();
		process.exit(0);
	}

	if (cmd === 'mcp') {
		startMcpStdioServer();
		return;
	}

	const flags = parseFlags(args.slice(1));

	if (cmd === 'slice') {
		const dir = flags.positional[0] || '.';
		if (flags.entries.length === 0) {
			console.error('Error: slice requires --entry <file>');
			process.exit(2);
		}
		const all = readFileMap([dir]);
		const tsFiles = Object.fromEntries(Object.entries(all).filter(([k]) => ['typescript', 'javascript'].includes(detectLanguage(k))));
		const slice = TelolexicProjectAuditor.extractBackwardSlice(tsFiles, flags.entries[0], flags.symbol);
		console.log(flags.json ? JSON.stringify(slice, null, 2) : `Backward Slice R^-(${slice.entryFile}): ${slice.estimatedOriginalTokens} -> ${slice.estimatedSlicedTokens} tokens (${slice.tokenReductionPercent}% saved)\n---\n${slice.slicedContext}`);
		process.exit(0);
	}

	if (cmd === 'logcat') {
		const tracePath = flags.positional[0];
		const srcDir = flags.positional[1] || '.';
		if (!tracePath || !fs.existsSync(tracePath)) {
			console.error('Error: logcat requires an existing <traceFile>');
			process.exit(2);
		}
		const traceText = fs.readFileSync(tracePath, 'utf8');
		const fileMap = readFileMap([srcDir]);
		const res = analyzeAndroidLogcat(traceText, fileMap);
		console.log(flags.json ? JSON.stringify(res, null, 2) : `${res.summary}\n\n${res.extractedSlice}\n\n${res.junitReproducerStub}`);
		process.exit(0);
	}

	if (cmd === 'rlvr-score') {
		const dir = flags.positional[0] || '.';
		const files = readFileMap([dir]);
		const score = scoreCandidateRlvr({
			prompt: flags.prompt,
			files,
			entryFile: flags.entries[0],
			testExitCode: Number.isFinite(flags.testExit) ? flags.testExit : undefined
		});
		console.log(flags.json ? JSON.stringify(score, null, 2) : `RLVR Score: ${score.compositeReward} (passed=${score.passed})`);
		process.exit(score.passed ? 0 : 1);
	}

	if (cmd === 'keygen') {
		const kp = generateEd25519KeyPair();
		fs.writeFileSync(`${flags.outPrefix}.key.pem`, kp.privateKeyPem, 'utf8');
		fs.writeFileSync(`${flags.outPrefix}.pub.pem`, kp.publicKeyPem, 'utf8');
		console.log(JSON.stringify({ keyId: kp.keyId, privateKeyPath: `${flags.outPrefix}.key.pem`, publicKeyPath: `${flags.outPrefix}.pub.pem` }, null, 2));
		process.exit(0);
	}

	if (cmd === 'attest') {
		const dir = flags.positional[0] || '.';
		if (!flags.keyPath || !fs.existsSync(flags.keyPath)) {
			console.error('Error: attest requires --key <privateKey.pem>');
			process.exit(2);
		}
		const priv = fs.readFileSync(flags.keyPath, 'utf8');
		const files = readFileMap([dir]);
		const rlvr = scoreCandidateRlvr({ prompt: 'Attestation audit', files, entryFile: flags.entries[0] });
		const receipt = signProvenanceReceipt({
			agentId: 'tap-audit-cli',
			actorRole: flags.actor,
			files,
			verdict: rlvr.passed ? 'Verified' : 'PhysicsViolation',
			summary: `Audited ${Object.keys(files).length} files; composite RLVR reward=${rlvr.compositeReward}`
		}, priv);
		const outJson = JSON.stringify(receipt, null, 2);
		if (flags.outPath) {
			fs.writeFileSync(flags.outPath, outJson, 'utf8');
		}
		console.log(outJson);
		process.exit(rlvr.passed ? 0 : 1);
	}

	if (cmd === 'verify-receipt') {
		const receiptPath = flags.positional[0];
		if (!receiptPath || !flags.pubPath) {
			console.error('Error: verify-receipt requires <receipt.json> --pub <pub.pem>');
			process.exit(2);
		}
		const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
		const pub = fs.readFileSync(flags.pubPath, 'utf8');
		const files = flags.dirPath ? readFileMap([flags.dirPath]) : undefined;
		const ok = verifyProvenanceReceipt(receipt, pub, files);
		console.log(JSON.stringify({ verified: ok, receiptId: receipt.receiptId, merkleWorkspaceRoot: receipt.merkleWorkspaceRoot }, null, 2));
		process.exit(ok ? 0 : 1);
	}

	if (cmd === 'rtx-probe') {
		const report = await probeNvidiaRtxEnvironment({ probeEndpoints: true });
		console.log(flags.json
			? JSON.stringify(report, null, 2)
			: `Pixel9 RTX Hardware Probe: ${report.summaryBadge} | Tier=${report.tier} | Quant=${report.recommendedQuantization} | Backend=${report.recommendedBackend}`);
		process.exit(0);
	}

	if (cmd === 'nemo-rl-export') {
		const dir = flags.positional[0] || '.';
		const files = readFileMap([dir]);
		const request = {
			prompt: flags.prompt,
			files,
			entryFile: flags.entries[0],
			testExitCode: Number.isFinite(flags.testExit) ? flags.testExit : undefined
		};
		const score = scoreCandidateRlvr(request);
		const jsonl = flags.format === 'rtx-lora'
			? formatRtxLoraSftJsonl([{ request, score }], 0.85).jsonl
			: formatNemoRlvrTrajectoryJsonl([{ request, score }]);
		if (flags.outPath) {
			fs.writeFileSync(flags.outPath, jsonl ? `${jsonl}\n` : '', 'utf8');
		}
		if (flags.json) {
			console.log(JSON.stringify({ format: flags.format, passed: score.passed, reward: score.compositeReward, jsonl }, null, 2));
		} else {
			console.log(jsonl);
		}
		process.exit(0);
	}

	if (cmd === 'audit') {
		const targets = flags.positional.length > 0 ? flags.positional : ['.'];
		const allFiles = readFileMap(targets);
		const tsFiles = {};
		const polyglotEntries = [];

		for (const [relPath, body] of Object.entries(allFiles)) {
			const lang = detectLanguage(relPath);
			if (lang === 'typescript' || lang === 'javascript') {
				tsFiles[relPath] = body;
			} else if (lang !== 'unknown') {
				polyglotEntries.push({ relPath, body });
			}
		}

		const tsCount = Object.keys(tsFiles).length;
		const projectReport = tsCount > 0 ? TelolexicProjectAuditor.auditProject(tsFiles, { entryFiles: flags.entries }) : null;
		const polyglotReports = polyglotEntries.map(p => auditPolyglotFile(p.body, p.relPath));

		const tsFailed = projectReport
			? (projectReport.verdict !== 'Verified' || (flags.strict && projectReport.crossFileDeadExports.length > 0))
			: false;
		const polyFailed = polyglotReports.some(r => r.verdict !== 'Verified' || (flags.strict && r.issues.length > 0));
		const overallPassed = !tsFailed && !polyFailed;

		const payload = {
			verdict: overallPassed ? 'Verified' : 'PhysicsViolation',
			tsJsFilesAudited: tsCount,
			polyglotFilesAudited: polyglotReports.length,
			typescriptReport: projectReport,
			polyglotReports
		};

		if (flags.json) {
			console.log(JSON.stringify(payload, null, 2));
		} else {
			console.log(`Pixel9 TAP-4.0 Polyglot Audit Report`);
			console.log(`Verdict: ${payload.verdict} (TS/JS: ${tsCount}, Polyglot: ${polyglotReports.length})`);
			if (projectReport) {
				console.log(`- TS/JS Summary: ${projectReport.summary}`);
				for (const d of projectReport.crossModuleDiagnostics) {
					console.log(`  [TS${d.code}] ${d.filePath}:${d.line}:${d.column} ${d.message}`);
				}
				for (const cv of projectReport.contractViolations) {
					console.log(`  [${cv.violationType}] ${cv.filePath}:${cv.line} ${cv.message}`);
				}
			}
			for (const pr of polyglotReports) {
				if (pr.issues.length > 0) {
					console.log(`- ${pr.language.toUpperCase()} ${pr.filePath}: ${pr.verdict} (${pr.summary})`);
					for (const issue of pr.issues) {
						console.log(`  [${issue.category}] ${issue.filePath}:${issue.line} (${issue.severity}) ${issue.message}`);
					}
				}
			}
		}

		process.exit(overallPassed ? 0 : 1);
	}

	console.error(`Unknown subcommand '${cmd}'. Run with --help for usage.`);
	process.exit(2);
}

main().catch(err => {
	console.error(err instanceof Error ? err.message : String(err));
	process.exit(1);
});
