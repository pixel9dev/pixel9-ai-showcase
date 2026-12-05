// Formal Execution Contract & Termination Invariant Verifier (TAP-4.0)
// Pure TypeScript reference implementation with zero external IDE dependencies.

export interface ContractViolation {
	readonly filePath: string;
	readonly line: number;
	readonly violationType: 'PhysicsViolation' | 'TypeMismatch';
	readonly expectedPrecursor: string;
	readonly suggestedPatch: string;
	readonly message: string;
}

export interface ContractVerificationResult {
	readonly isValid: boolean;
	readonly violations: readonly ContractViolation[];
	readonly confidenceScore: number;
}

function extractLoopBodySlice(codeLines: string[], headerLineIdx: number): string {
	let depth = 0;
	let opened = false;
	const collected: string[] = [];
	for (let j = headerLineIdx; j < codeLines.length; j++) {
		const l = codeLines[j];
		collected.push(l);
		for (const ch of l) {
			if (ch === '{') {
				depth++;
				opened = true;
			} else if (ch === '}') {
				depth--;
			}
		}
		if (opened && depth <= 0) {
			break;
		}
		// Single-statement loop without braces ending with semicolon
		if (!opened && j > headerLineIdx && l.includes(';')) {
			break;
		}
	}
	return collected.join('\n');
}

/**
 * Statically verifies formal execution contracts, loop termination invariants,
 * and deterministic execution safety (forbids eval/Function and division by zero).
 */
export function verifyFormalContracts(code: string, filePath: string = 'code.ts'): ContractVerificationResult {
	const violations: ContractViolation[] = [];
	const rawLines = (code || '').split('\n');
	const codeLines = rawLines.map(line =>
		line
			.replace(/\/\/[^\n]*/g, '')
			.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`/g, '""')
	);

	for (let i = 0; i < codeLines.length; i++) {
		const trimmed = codeLines[i].trim();
		if (!trimmed || trimmed.startsWith('*') || trimmed.startsWith('/*')) {
			continue;
		}

		// 1. Loop termination invariant check (scoped strictly to the brace-matched loop body)
		if (/\b(?:while\s*\(\s*true\s*\)|for\s*\(\s*;\s*;\s*\))/.test(trimmed)) {
			const loopBody = extractLoopBodySlice(codeLines, i);
			if (!/\b(?:break|return|throw)\b/.test(loopBody)) {
				violations.push({
					filePath,
					line: i + 1,
					violationType: 'PhysicsViolation',
					expectedPrecursor: 'Loop Termination Variant (break/return/throw)',
					suggestedPatch: `Add explicit termination condition or bounded iteration guard at line ${i + 1}`,
					message: `Line ${i + 1}: Unbounded loop detected without reachable termination invariant.`
				});
			}
		}

		// 2. Deterministic execution safety check
		if (/\b(?:eval\s*\(|new\s+Function\s*\()/.test(trimmed)) {
			violations.push({
				filePath,
				line: i + 1,
				violationType: 'PhysicsViolation',
				expectedPrecursor: 'Static AST-Grounded Execution',
				suggestedPatch: `Eliminate dynamic eval/Function constructor at line ${i + 1}`,
				message: `Line ${i + 1}: Forbidden dynamic code execution ('eval' / 'new Function').`
			});
		}

		// 3. Non-zero denominator precondition check
		if (/(?<![\/\\])[a-zA-Z0-9_)\]]\s*\/\s*0(?![.0-9xXbBoO])/.test(trimmed)) {
			violations.push({
				filePath,
				line: i + 1,
				violationType: 'TypeMismatch',
				expectedPrecursor: 'Non-Zero Denominator Precondition',
				suggestedPatch: `Guard denominator against zero before division at line ${i + 1}`,
				message: `Line ${i + 1}: Division by zero precondition violation.`
			});
		}
	}

	const isValid = violations.length === 0;
	return {
		isValid,
		violations,
		confidenceScore: isValid ? 100 : Math.max(15, 100 - violations.length * 30)
	};
}
