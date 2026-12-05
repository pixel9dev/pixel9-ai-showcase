#!/usr/bin/env node
/**
 * tap-audit CLI — Model-Agnostic TAP-4.0 Static, Multi-File, Contract & Python Gate
 *
 * Commands:
 *   node mcp-server/cli.mjs audit <path...> [--entry <file>] [--strict] [--json]
 *   node mcp-server/cli.mjs slice <dir> --entry <file> [--symbol <name>] [--json]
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

const supervisorOut = fs.existsSync(path.join(ROOT_DIR, 'extensions/telolexic-supervisor/out/telolexia-ast.js'))
	? path.join(ROOT_DIR, 'extensions/telolexic-supervisor/out')
	: path.join(ROOT_DIR, 'reference-verifier/out');

const { TelolexicProjectAuditor } = require(path.join(supervisorOut, 'projectAuditor.js'));
const { verifyPythonSource } = require(path.join(supervisorOut, 'pythonAuditor.js'));

const SKIP_DIRS = new Set(['node_modules', '.git', 'out', 'dist', '.pixel']);
const TS_JS_EXT = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs']);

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
					if (TS_JS_EXT.has(ext) || ext === '.py') {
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

function parseFlags(argv) {
	const positional = [];
	const entries = [];
	let symbol;
	let strict = false;
	let json = false;

	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === '--entry' && argv[i + 1]) {
			entries.push(argv[++i].replace(/\\/g, '/'));
		} else if (arg === '--symbol' && argv[i + 1]) {
			symbol = argv[++i];
		} else if (arg === '--strict') {
			strict = true;
		} else if (arg === '--json') {
			json = true;
		} else {
			positional.push(arg);
		}
	}
	return { positional, entries, symbol, strict, json };
}

function printHelp() {
	console.log(`Pixel9 TAP-4.0 Verification CLI
Usage:
  tap-audit audit <file-or-dir...> [--entry <file>] [--strict] [--json]
  tap-audit slice <dir> --entry <file> [--symbol <name>] [--json]
  tap-audit mcp`);
}

function main() {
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
		const collected = collectSourceFiles([dir]);
		const tsFiles = {};
		for (const f of collected) {
			const ext = path.extname(f.absPath).toLowerCase();
			if (TS_JS_EXT.has(ext)) {
				tsFiles[f.relPath] = fs.readFileSync(f.absPath, 'utf8');
			}
		}
		const slice = TelolexicProjectAuditor.extractBackwardSlice(tsFiles, flags.entries[0], flags.symbol);
		if (flags.json) {
			console.log(JSON.stringify(slice, null, 2));
		} else {
			console.log(`Backward Slice R^-(${slice.entryFile}${slice.targetSymbol ? `::${slice.targetSymbol}` : ''})`);
			console.log(`Included files (${slice.includedFiles.length}): ${slice.includedFiles.join(', ')}`);
			console.log(`Included declarations: ${slice.includedDeclarations.length} | Excluded: ${slice.excludedDeclarationsCount}`);
			console.log(`Estimated tokens: ${slice.estimatedOriginalTokens} -> ${slice.estimatedSlicedTokens} (${slice.tokenReductionPercent}% reduction)`);
			console.log('---');
			console.log(slice.slicedContext);
		}
		process.exit(0);
	}

	if (cmd === 'audit') {
		const targets = flags.positional.length > 0 ? flags.positional : ['.'];
		const collected = collectSourceFiles(targets);
		const tsFiles = {};
		const pyFiles = [];

		for (const f of collected) {
			const ext = path.extname(f.absPath).toLowerCase();
			const body = fs.readFileSync(f.absPath, 'utf8');
			if (ext === '.py') {
				pyFiles.push({ relPath: f.relPath, body });
			} else if (TS_JS_EXT.has(ext)) {
				tsFiles[f.relPath] = body;
			}
		}

		const tsCount = Object.keys(tsFiles).length;
		const projectReport = tsCount > 0
			? TelolexicProjectAuditor.auditProject(tsFiles, { entryFiles: flags.entries })
			: null;
		const pythonReports = pyFiles.map(p => verifyPythonSource(p.body, p.relPath));

		const tsFailed = projectReport
			? (projectReport.verdict !== 'Verified' || (flags.strict && projectReport.crossFileDeadExports.length > 0))
			: false;
		const pyFailed = pythonReports.some(r => r.verdict !== 'Verified' || (flags.strict && r.issues.length > 0));
		const overallPassed = !tsFailed && !pyFailed;

		const summaryPayload = {
			verdict: overallPassed ? 'Verified' : 'PhysicsViolation',
			tsJsFilesAudited: tsCount,
			pythonFilesAudited: pythonReports.length,
			typescriptReport: projectReport,
			pythonReports
		};

		if (flags.json) {
			console.log(JSON.stringify(summaryPayload, null, 2));
		} else {
			console.log(`Pixel9 TAP-4.0 Audit Report`);
			console.log(`Verdict: ${summaryPayload.verdict} (TS/JS files: ${tsCount}, Python files: ${pythonReports.length})`);
			if (projectReport) {
				console.log(`- TS/JS Summary: ${projectReport.summary}`);
				for (const d of projectReport.crossModuleDiagnostics) {
					console.log(`  [TS${d.code}] ${d.filePath}:${d.line}:${d.column} ${d.message}`);
				}
				for (const cv of projectReport.contractViolations) {
					console.log(`  [${cv.violationType}] ${cv.filePath}:${cv.line} ${cv.message}`);
				}
				if (flags.strict) {
					for (const de of projectReport.crossFileDeadExports) {
						console.log(`  [CrossFileDeadExport] ${de.filePath}:${de.line} export '${de.symbol}' is unused across entries`);
					}
				}
			}
			for (const pr of pythonReports) {
				if (pr.issues.length > 0) {
					console.log(`- Python ${pr.filePath}: ${pr.verdict} (${pr.summary})`);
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

main();
