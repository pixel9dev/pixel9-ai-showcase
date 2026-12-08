// Polyglot Multi-Language Static & Contract Verifier (TAP-4.0)
// Dispatches TypeScript/JS, Python, CUDA/C++, Go, Rust, and Java/Kotlin modules.

import { TelolexicAuditorAST } from './telolexia-ast';
import { verifyFormalContracts } from './contractVerifier';
import { verifyPythonSource } from './pythonAuditor';
import { verifyCudaSource } from './cudaAuditor';

export type SupportedLanguage = 'typescript' | 'javascript' | 'python' | 'cuda' | 'cpp' | 'go' | 'rust' | 'java' | 'kotlin' | 'unknown';

export interface PolyglotIssue {
	readonly filePath: string;
	readonly line: number;
	readonly severity: 'error' | 'warning';
	readonly category: string;
	readonly message: string;
	readonly suggestedPatch?: string;
}

export interface PolyglotAuditResult {
	readonly language: SupportedLanguage;
	readonly filePath: string;
	readonly verdict: 'Verified' | 'PhysicsViolation';
	readonly confidenceScore: number;
	readonly issues: readonly PolyglotIssue[];
	readonly summary: string;
}

export function detectLanguage(filePath: string): SupportedLanguage {
	const lower = filePath.toLowerCase();
	if (lower.endsWith('.ts') || lower.endsWith('.tsx')) return 'typescript';
	if (lower.endsWith('.js') || lower.endsWith('.jsx') || lower.endsWith('.mjs') || lower.endsWith('.cjs')) return 'javascript';
	if (lower.endsWith('.py')) return 'python';
	if (lower.endsWith('.cu') || lower.endsWith('.cuh')) return 'cuda';
	if (lower.endsWith('.cpp') || lower.endsWith('.cc') || lower.endsWith('.cxx') || lower.endsWith('.c') || lower.endsWith('.h') || lower.endsWith('.hpp')) return 'cpp';
	if (lower.endsWith('.go')) return 'go';
	if (lower.endsWith('.rs')) return 'rust';
	if (lower.endsWith('.java')) return 'java';
	if (lower.endsWith('.kt') || lower.endsWith('.kts')) return 'kotlin';
	return 'unknown';
}

function stripCStyleCommentsAndStrings(code: string): string[] {
	const lines = (code || '').split(/\r?\n/);
	let inBlock = false;
	return lines.map(line => {
		let out = '';
		let i = 0;
		while (i < line.length) {
			if (inBlock) {
				if (line[i] === '*' && line[i + 1] === '/') {
					inBlock = false;
					i += 2;
					continue;
				}
				out += ' ';
				i++;
				continue;
			}
			if (line[i] === '/' && line[i + 1] === '*') {
				inBlock = true;
				i += 2;
				continue;
			}
			if (line[i] === '/' && line[i + 1] === '/') {
				break;
			}
			if (line[i] === '"' || line[i] === '\'' || line[i] === '`') {
				const q = line[i];
				out += '""';
				i++;
				while (i < line.length) {
					if (q !== '`' && line[i] === '\\') {
						i += 2;
						continue;
					}
					if (line[i] === q) {
						i++;
						break;
					}
					i++;
				}
				continue;
			}
			out += line[i];
			i++;
		}
		return out;
	});
}

function checkDelimiters(cleanLines: string[], filePath: string, issues: PolyglotIssue[]): void {
	const stack: { ch: string; line: number }[] = [];
	const opens: Record<string, string> = { '{': '}', '(': ')', '[': ']' };
	const closes: Record<string, string> = { '}': '{', ')': '(', ']': '[' };
	for (let i = 0; i < cleanLines.length; i++) {
		for (const ch of cleanLines[i]) {
			if (opens[ch]) {
				stack.push({ ch, line: i + 1 });
			} else if (closes[ch]) {
				const top = stack.pop();
				if (!top || top.ch !== closes[ch]) {
					issues.push({
						filePath,
						line: i + 1,
						severity: 'error',
						category: 'SyntaxError',
						message: `Unmatched delimiter '${ch}' at line ${i + 1}.`
					});
				}
			}
		}
	}
	for (const left of stack) {
		issues.push({
			filePath,
			line: left.line,
			severity: 'error',
			category: 'SyntaxError',
			message: `Unclosed delimiter '${left.ch}' opened at line ${left.line}.`
		});
	}
}

function verifyGoSource(code: string, filePath: string): PolyglotAuditResult {
	const clean = stripCStyleCommentsAndStrings(code);
	const issues: PolyglotIssue[] = [];
	checkDelimiters(clean, filePath, issues);

	for (let i = 0; i < clean.length; i++) {
		const line = clean[i].trim();
		if (!line) continue;

		if (/^for\s*\{/.test(line)) {
			const slice = clean.slice(i, Math.min(clean.length, i + 25)).join('\n');
			if (!/\b(?:break|return|panic|os\.Exit)\b/.test(slice)) {
				issues.push({
					filePath,
					line: i + 1,
					severity: 'error',
					category: 'UnboundedLoop',
					message: `Line ${i + 1}: Infinite 'for {}' loop without reachable break/return invariant.`,
					suggestedPatch: 'Add context.Done() check or explicit break/return condition.'
				});
			}
		}
		if (/\bexec\.Command\s*\(\s*""\s*,\s*""/.test(line) && /sh|bash|cmd/i.test(code.split(/\r?\n/)[i] || '')) {
			issues.push({
				filePath,
				line: i + 1,
				severity: 'error',
				category: 'SecurityContract',
				message: `Line ${i + 1}: Shell subcommand invocation via exec.Command("sh", "-c", ...) blocked.`
			});
		}
		if (/^\s*_\s*=\s*.*\.(?:Close|Write|Remove|RemoveAll)\s*\(/.test(clean[i])) {
			issues.push({
				filePath,
				line: i + 1,
				severity: 'warning',
				category: 'UncheckedError',
				message: `Line ${i + 1}: Ignored error return '_' on mutating/I/O call.`
			});
		}
		if (/(?<![\/\\])[A-Za-z0-9_)\]]\s*\/\s*0(?![.0-9])/.test(line)) {
			issues.push({
				filePath,
				line: i + 1,
				severity: 'error',
				category: 'PhysicsViolation',
				message: `Line ${i + 1}: Division by zero precondition breach.`
			});
		}
	}

	const errors = issues.filter(x => x.severity === 'error').length;
	return {
		language: 'go',
		filePath,
		verdict: errors > 0 ? 'PhysicsViolation' : 'Verified',
		confidenceScore: errors > 0 ? Math.max(5, 95 - errors * 25) : 98,
		issues,
		summary: errors > 0 ? `${errors} Go invariant error(s) in '${filePath}'.` : `Go module '${filePath}' verified.`
	};
}

function verifyRustSource(code: string, filePath: string): PolyglotAuditResult {
	const rawLines = (code || '').split(/\r?\n/);
	const clean = stripCStyleCommentsAndStrings(code);
	const issues: PolyglotIssue[] = [];
	checkDelimiters(clean, filePath, issues);

	for (let i = 0; i < clean.length; i++) {
		const line = clean[i].trim();
		if (!line) continue;

		if (/\bloop\s*\{/.test(line)) {
			const slice = clean.slice(i, Math.min(clean.length, i + 25)).join('\n');
			if (!/\b(?:break|return|panic!)\b/.test(slice)) {
				issues.push({
					filePath,
					line: i + 1,
					severity: 'error',
					category: 'UnboundedLoop',
					message: `Line ${i + 1}: Unbounded 'loop {}' block without break/return termination guard.`
				});
			}
		}

		if (/\bunsafe\s*\{/.test(line)) {
			const prevComment = i > 0 ? rawLines[i - 1] : '';
			const curComment = rawLines[i] || '';
			if (!/SAFETY:/i.test(prevComment) && !/SAFETY:/i.test(curComment)) {
				issues.push({
					filePath,
					line: i + 1,
					severity: 'error',
					category: 'UnsafeContract',
					message: `Line ${i + 1}: 'unsafe' block lacks explicit '// SAFETY:' precursor invariant justification.`,
					suggestedPatch: 'Document aliasing/bounds preconditions with a // SAFETY: comment immediately above unsafe {.'
				});
			}
		}

		if (/(?<![A-Za-z0-9_])\.unwrap\s*\(\s*\)/.test(line) && !filePath.includes('test')) {
			issues.push({
				filePath,
				line: i + 1,
				severity: 'warning',
				category: 'PanicRisk',
				message: `Line ${i + 1}: Unchecked .unwrap() can panic in production path; prefer '?' propagation or ok_or().`
			});
		}
	}

	const errors = issues.filter(x => x.severity === 'error').length;
	return {
		language: 'rust',
		filePath,
		verdict: errors > 0 ? 'PhysicsViolation' : 'Verified',
		confidenceScore: errors > 0 ? Math.max(5, 95 - errors * 25) : 97,
		issues,
		summary: errors > 0 ? `${errors} Rust invariant error(s) in '${filePath}'.` : `Rust module '${filePath}' verified.`
	};
}

function verifyJvmSource(code: string, filePath: string, lang: 'java' | 'kotlin'): PolyglotAuditResult {
	const rawLines = (code || '').split(/\r?\n/);
	const clean = stripCStyleCommentsAndStrings(code);
	const issues: PolyglotIssue[] = [];
	checkDelimiters(clean, filePath, issues);

	for (let i = 0; i < clean.length; i++) {
		const line = clean[i].trim();
		if (!line) continue;

		if (/\bwhile\s*\(\s*true\s*\)/.test(line)) {
			const slice = clean.slice(i, Math.min(clean.length, i + 25)).join('\n');
			if (!/\b(?:break|return|throw)\b/.test(slice)) {
				issues.push({
					filePath,
					line: i + 1,
					severity: 'error',
					category: 'UnboundedLoop',
					message: `Line ${i + 1}: Unbounded while(true) loop lacks break/return/throw exit.`
				});
			}
		}
		if (/Runtime\.getRuntime\(\)\.exec\s*\(/.test(line)) {
			issues.push({
				filePath,
				line: i + 1,
				severity: 'error',
				category: 'SecurityContract',
				message: `Line ${i + 1}: Direct OS command execution via Runtime.exec blocked by security contract.`
			});
		}
		if (/\bcatch\s*\([^)]+\)\s*\{\s*\}/.test(line)) {
			issues.push({
				filePath,
				line: i + 1,
				severity: 'warning',
				category: 'SwallowedException',
				message: `Line ${i + 1}: Empty catch block silently drops exception trace.`
			});
		}
		if (lang === 'kotlin' && /[A-Za-z0-9_)]!!/.test(rawLines[i] || '')) {
			issues.push({
				filePath,
				line: i + 1,
				severity: 'warning',
				category: 'NullAssertionHazard',
				message: `Line ${i + 1}: Kotlin non-null assertion '!!' risks runtime NullPointerException.`,
				suggestedPatch: 'Replace !! with safe call ?. or explicit requireNotNull(...) guard.'
			});
		}
	}

	const errors = issues.filter(x => x.severity === 'error').length;
	return {
		language: lang,
		filePath,
		verdict: errors > 0 ? 'PhysicsViolation' : 'Verified',
		confidenceScore: errors > 0 ? Math.max(5, 95 - errors * 25) : 97,
		issues,
		summary: errors > 0 ? `${errors} ${lang} invariant error(s) in '${filePath}'.` : `${lang} module '${filePath}' verified.`
	};
}

/**
 * Verifies any supported source file according to extension using the matching TAP-4.0 engine.
 */
export function auditPolyglotFile(code: string, filePath: string): PolyglotAuditResult {
	const lang = detectLanguage(filePath);

	if (lang === 'typescript' || lang === 'javascript') {
		const ast = TelolexicAuditorAST.auditCached(code, filePath, { enableTransitiveCone: true, useTypeChecker: true });
		const contracts = verifyFormalContracts(code, filePath);
		const issues: PolyglotIssue[] = [
			...ast.unresolvedDependencies.map(dep => ({
				filePath,
				line: 1,
				severity: 'error' as const,
				category: 'PhysicsViolation',
				message: `Unresolved dependency '${dep}' outside local scope & runtime globals.`
			})),
			...ast.deadCode.map(dc => ({
				filePath,
				line: dc.definedAt.line,
				severity: 'error' as const,
				category: 'ExigenesisAnomaly',
				message: `Unreachable symbol '${dc.name}' outside backward cone R^-(V_term).`
			})),
			...ast.typeErrors.map(te => ({
				filePath,
				line: te.line,
				severity: 'error' as const,
				category: 'TypeMismatch',
				message: `Type error on '${te.variable}': expected ${te.expectedType}, got ${te.actualType}`
			})),
			...contracts.violations.map(cv => ({
				filePath,
				line: cv.line,
				severity: 'error' as const,
				category: cv.violationType,
				message: cv.message,
				suggestedPatch: cv.suggestedPatch
			}))
		];
		const passed = ast.verdict === 'Verified' && contracts.isValid;
		return {
			language: lang,
			filePath,
			verdict: passed ? 'Verified' : 'PhysicsViolation',
			confidenceScore: Math.min(ast.score, contracts.confidenceScore),
			issues,
			summary: passed ? ast.details : `${issues.length} TS/JS issue(s) detected.`
		};
	}

	if (lang === 'python') {
		const py = verifyPythonSource(code, filePath);
		return {
			language: 'python',
			filePath,
			verdict: py.verdict,
			confidenceScore: py.confidenceScore,
			issues: py.issues,
			summary: py.summary
		};
	}

	if (lang === 'cuda' || lang === 'cpp') {
		const cu = verifyCudaSource(code, filePath);
		return {
			language: lang,
			filePath,
			verdict: cu.verdict,
			confidenceScore: cu.confidenceScore,
			issues: cu.issues,
			summary: cu.summary
		};
	}

	if (lang === 'go') {
		return verifyGoSource(code, filePath);
	}
	if (lang === 'rust') {
		return verifyRustSource(code, filePath);
	}
	if (lang === 'java' || lang === 'kotlin') {
		return verifyJvmSource(code, filePath, lang);
	}

	return {
		language: 'unknown',
		filePath,
		verdict: 'Verified',
		confidenceScore: 80,
		issues: [],
		summary: `No specialized TAP analyzer for extension of '${filePath}'.`
	};
}
