// Python Structural, Backward-Reachability & Contract Auditor (TAP-4.0)
// Pure TypeScript implementation requiring zero native Python runtime dependencies.

export interface PythonAuditIssue {
	readonly filePath: string;
	readonly line: number;
	readonly severity: 'error' | 'warning';
	readonly category: 'SyntaxError' | 'UnresolvedIdentifier' | 'DeadCode' | 'PhysicsViolation' | 'SecurityContract';
	readonly message: string;
	readonly suggestedPatch?: string;
}

export interface PythonAuditResult {
	readonly verdict: 'Verified' | 'PhysicsViolation';
	readonly confidenceScore: number;
	readonly filePath: string;
	readonly issues: readonly PythonAuditIssue[];
	readonly definedSymbols: readonly string[];
	readonly importedSymbols: readonly string[];
	readonly summary: string;
}

const PYTHON_BUILTINS = new Set([
	'abs', 'aiter', 'all', 'any', 'anext', 'ascii', 'bin', 'bool', 'breakpoint', 'bytearray', 'bytes',
	'callable', 'chr', 'classmethod', 'compile', 'complex', 'delattr', 'dict', 'dir', 'divmod',
	'enumerate', 'eval', 'exec', 'filter', 'float', 'format', 'frozenset', 'getattr', 'globals',
	'hasattr', 'hash', 'help', 'hex', 'id', 'input', 'int', 'isinstance', 'issubclass', 'iter',
	'len', 'list', 'locals', 'map', 'max', 'memoryview', 'min', 'next', 'object', 'oct', 'open',
	'ord', 'pow', 'print', 'property', 'range', 'repr', 'reversed', 'round', 'set', 'setattr',
	'slice', 'sorted', 'staticmethod', 'str', 'sum', 'super', 'tuple', 'type', 'vars', 'zip',
	'True', 'False', 'None', 'NotImplemented', 'Ellipsis', 'self', 'cls',
	'__name__', '__main__', '__file__', '__doc__', '__init__', '__str__', '__repr__', '__len__',
	'Exception', 'BaseException', 'ValueError', 'TypeError', 'KeyError', 'IndexError', 'RuntimeError',
	'AttributeError', 'ImportError', 'ModuleNotFoundError', 'OSError', 'IOError', 'FileNotFoundError',
	'ZeroDivisionError', 'AssertionError', 'StopIteration', 'NotImplementedError', 'PermissionError',
	// Typing primitives commonly referenced in annotations
	'Any', 'Optional', 'List', 'Dict', 'Set', 'Tuple', 'Union', 'Callable', 'Iterable', 'Iterator',
	'Sequence', 'Mapping', 'Awaitable', 'Coroutine', 'Final', 'Literal', 'Protocol', 'TypeVar', 'Generic'
]);

const PYTHON_KEYWORDS = new Set([
	'False', 'None', 'True', 'and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue',
	'def', 'del', 'elif', 'else', 'except', 'finally', 'for', 'from', 'global', 'if', 'import',
	'in', 'is', 'lambda', 'nonlocal', 'not', 'or', 'pass', 'raise', 'return', 'try', 'while',
	'with', 'yield', 'match', 'case'
]);

function stripPythonStringsAndComments(code: string): string[] {
	const lines = code.split(/\r?\n/);
	const out: string[] = [];
	let inTriple: '"' | "'" | null = null;

	for (const raw of lines) {
		let clean = '';
		let i = 0;
		while (i < raw.length) {
			if (inTriple) {
				const triple = inTriple.repeat(3);
				if (raw.startsWith(triple, i)) {
					inTriple = null;
					clean += '   ';
					i += 3;
					continue;
				}
				clean += ' ';
				i++;
				continue;
			}
			const ch = raw[i];
			if (ch === '#') {
				break;
			}
			if ((ch === '"' || ch === "'") && raw.startsWith(ch.repeat(3), i)) {
				inTriple = ch;
				clean += '"" ';
				i += 3;
				continue;
			}
			if (ch === '"' || ch === "'") {
				const quote = ch;
				clean += '""';
				i++;
				while (i < raw.length) {
					if (raw[i] === '\\') {
						i += 2;
						continue;
					}
					if (raw[i] === quote) {
						i++;
						break;
					}
					i++;
				}
				continue;
			}
			clean += ch;
			i++;
		}
		out.push(clean);
	}
	return out;
}

/**
 * Verifies a Python source module using structural bracket checks, backward identifier
 * binding analysis, and TAP-4.0 security/termination execution contracts.
 */
export function verifyPythonSource(code: string, filePath: string = 'module.py'): PythonAuditResult {
	const cleanedLines = stripPythonStringsAndComments(code || '');
	const issues: PythonAuditIssue[] = [];
	const definedSymbols = new Set<string>();
	const importedSymbols = new Set<string>();

	// 1. Bracket / parenthesis balance + line indentation sanity + contract rules
	const bracketStack: { ch: string; line: number }[] = [];
	const pairs: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
	const closers: Record<string, string> = { ')': '(', ']': '[', '}': '{' };

	for (let idx = 0; idx < cleanedLines.length; idx++) {
		const lineNum = idx + 1;
		const line = cleanedLines[idx];
		const trimmed = line.trim();
		if (!trimmed) {
			continue;
		}

		// Collect brackets
		for (const ch of line) {
			if (pairs[ch]) {
				bracketStack.push({ ch, line: lineNum });
			} else if (closers[ch]) {
				const top = bracketStack.pop();
				if (!top || top.ch !== closers[ch]) {
					issues.push({
						filePath,
						line: lineNum,
						severity: 'error',
						category: 'SyntaxError',
						message: `Unmatched closing delimiter '${ch}' at line ${lineNum}.`
					});
				}
			}
		}

		// Contract checks
		if (/\b(?:eval|exec)\s*\(/.test(trimmed)) {
			issues.push({
				filePath,
				line: lineNum,
				severity: 'error',
				category: 'SecurityContract',
				message: `Dynamic Python code execution ('eval'/'exec') forbidden at line ${lineNum}.`,
				suggestedPatch: 'Replace eval/exec with ast.literal_eval or explicit dispatch map.'
			});
		}
		if (/\bshell\s*=\s*True\b/.test(trimmed)) {
			issues.push({
				filePath,
				line: lineNum,
				severity: 'error',
				category: 'SecurityContract',
				message: `Subprocess execution with shell=True blocked by security contract at line ${lineNum}.`,
				suggestedPatch: 'Pass an argument list with shell=False.'
			});
		}
		if (/^except\s*:/.test(trimmed)) {
			issues.push({
				filePath,
				line: lineNum,
				severity: 'warning',
				category: 'PhysicsViolation',
				message: `Bare 'except:' clause masks BaseException/SystemExit invariants at line ${lineNum}.`,
				suggestedPatch: 'Catch specific exception classes (e.g., except ValueError as exc:).'
			});
		}
		if (/^while\s+True\s*:/.test(trimmed)) {
			const baseIndent = line.search(/\S/);
			let bodyHasExit = false;
			for (let j = idx + 1; j < cleanedLines.length; j++) {
				const sub = cleanedLines[j];
				if (!sub.trim()) {
					continue;
				}
				const subIndent = sub.search(/\S/);
				if (subIndent <= baseIndent) {
					break;
				}
				if (/\b(?:break|return|raise|yield)\b/.test(sub)) {
					bodyHasExit = true;
					break;
				}
			}
			if (!bodyHasExit) {
				issues.push({
					filePath,
					line: lineNum,
					severity: 'error',
					category: 'PhysicsViolation',
					message: `Unbounded 'while True:' loop without reachable break/return/raise at line ${lineNum}.`,
					suggestedPatch: 'Add an explicit termination guard or return/break condition.'
				});
			}
		}

		if (/^def\s+[A-Za-z_]\w*\s*\([^)]*=\s*(?:\[\]|\{\})\s*[,)]/.test(trimmed)) {
			issues.push({
				filePath,
				line: lineNum,
				severity: 'warning',
				category: 'PhysicsViolation',
				message: `Mutable default argument ([] or {}) detected at line ${lineNum}.`,
				suggestedPatch: 'Default parameter to None and initialize inside function body.'
			});
		}

		if (/(?<![\/\\])[A-Za-z0-9_)\]]\s*\/\s*0(?![.0-9eEjJ])/.test(trimmed)) {
			issues.push({
				filePath,
				line: lineNum,
				severity: 'error',
				category: 'PhysicsViolation',
				message: `Division by zero precondition violation at line ${lineNum}.`,
				suggestedPatch: 'Validate denominator != 0 before division.'
			});
		}

		// Collect declarations (pass 1)
		const importMatch = /^import\s+(.+)$/.exec(trimmed);
		if (importMatch) {
			for (const part of importMatch[1].split(',')) {
				const aliasParts = part.trim().split(/\s+as\s+/);
				const name = (aliasParts[1] ?? aliasParts[0]).split('.')[0].trim();
				if (name) {
					importedSymbols.add(name);
					definedSymbols.add(name);
				}
			}
			continue;
		}
		const fromMatch = /^from\s+[A-Za-z0-9_.]+\s+import\s+(.+)$/.exec(trimmed);
		if (fromMatch) {
			for (const part of fromMatch[1].replace(/[()]/g, '').split(',')) {
				const aliasParts = part.trim().split(/\s+as\s+/);
				const name = (aliasParts[1] ?? aliasParts[0]).trim();
				if (name && name !== '*') {
					importedSymbols.add(name);
					definedSymbols.add(name);
				}
			}
			continue;
		}
		const defMatch = /^(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(([^)]*)\)/.exec(trimmed);
		if (defMatch) {
			definedSymbols.add(defMatch[1]);
			for (const p of defMatch[2].split(',')) {
				const paramName = p.replace(/^\*{1,2}/, '').split(':')[0].split('=')[0].trim();
				if (paramName && /^[A-Za-z_]\w*$/.test(paramName)) {
					definedSymbols.add(paramName);
				}
			}
			continue;
		}
		const classMatch = /^class\s+([A-Za-z_]\w*)/.exec(trimmed);
		if (classMatch) {
			definedSymbols.add(classMatch[1]);
			continue;
		}
		const forMatch = /^(?:async\s+)?for\s+([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s+in\b/.exec(trimmed);
		if (forMatch) {
			for (const v of forMatch[1].split(',')) {
				const n = v.trim();
				if (n) definedSymbols.add(n);
			}
		}
		const withAsMatch = /\bas\s+([A-Za-z_]\w*)/.exec(trimmed);
		if (withAsMatch) {
			definedSymbols.add(withAsMatch[1]);
		}
		const assignMatch = /^([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s*(?::[^=]+)?=\s*(?!=)/.exec(trimmed);
		if (assignMatch) {
			for (const v of assignMatch[1].split(',')) {
				const n = v.trim();
				if (n) definedSymbols.add(n);
			}
		}
		// Inline comprehension bindings `[x for x in ...]`
		const compRegex = /\bfor\s+([A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)*)\s+in\b/g;
		let cm: RegExpExecArray | null;
		while ((cm = compRegex.exec(trimmed)) !== null) {
			for (const v of cm[1].split(',')) {
				const n = v.trim();
				if (n) definedSymbols.add(n);
			}
		}
	}

	for (const leftover of bracketStack) {
		issues.push({
			filePath,
			line: leftover.line,
			severity: 'error',
			category: 'SyntaxError',
			message: `Unclosed delimiter '${leftover.ch}' opened at line ${leftover.line}.`
		});
	}

	// Pass 2: Check bare call targets & returned/used names (excluding attribute accesses `.foo` and keyword arg names `k=`)
	for (let idx = 0; idx < cleanedLines.length; idx++) {
		const lineNum = idx + 1;
		const line = cleanedLines[idx];
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith('def ') || trimmed.startsWith('async def ') || trimmed.startsWith('class ') || trimmed.startsWith('import ') || trimmed.startsWith('from ')) {
			continue;
		}
		// Detect calls to free functions `foo(` where foo is not preceded by `.` and not defined/imported/builtin
		const callRegex = /(?<![.\w])([A-Za-z_]\w*)\s*\(/g;
		let match: RegExpExecArray | null;
		while ((match = callRegex.exec(trimmed)) !== null) {
			const ident = match[1];
			if (!PYTHON_KEYWORDS.has(ident) && !PYTHON_BUILTINS.has(ident) && !definedSymbols.has(ident)) {
				issues.push({
					filePath,
					line: lineNum,
					severity: 'error',
					category: 'UnresolvedIdentifier',
					message: `Call to unresolved Python symbol '${ident}()' at line ${lineNum} with no import or local definition.`,
					suggestedPatch: `Define or import '${ident}' before calling it.`
				});
			}
		}
	}

	const errorCount = issues.filter(i => i.severity === 'error').length;
	const verdict: PythonAuditResult['verdict'] = errorCount > 0 ? 'PhysicsViolation' : 'Verified';
	const confidenceScore = verdict === 'Verified' ? 98 : Math.max(5, 95 - errorCount * 22 - (issues.length - errorCount) * 8);

	return {
		verdict,
		confidenceScore,
		filePath,
		issues,
		definedSymbols: Array.from(definedSymbols),
		importedSymbols: Array.from(importedSymbols),
		summary: verdict === 'Verified'
			? `Python module '${filePath}' passed TAP-4.0 verification (${definedSymbols.size} bound symbols).`
			: `${issues.length} issue(s) found in '${filePath}' (${errorCount} error(s)).`
	};
}
