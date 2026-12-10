// CUDA / C++ Kernel Invariant & Memory Safety Verifier (TAP-4.0)
// Detects divergent __syncthreads(), unsynchronized shared-memory hazards,
// missing grid bounds guards, unchecked allocations, and unsafe C/C++ contracts.

export interface CudaAuditIssue {
	readonly filePath: string;
	readonly line: number;
	readonly severity: 'error' | 'warning';
	readonly category:
		| 'DivergentBarrier'
		| 'SharedMemoryHazard'
		| 'MissingBoundsGuard'
		| 'UncheckedCudaCall'
		| 'UnsafeMemoryContract'
		| 'UnboundedLoop'
		| 'SyntaxError';
	readonly message: string;
	readonly suggestedPatch?: string;
}

export interface CudaAuditResult {
	readonly verdict: 'Verified' | 'PhysicsViolation';
	readonly confidenceScore: number;
	readonly filePath: string;
	readonly kernelsScanned: number;
	readonly issues: readonly CudaAuditIssue[];
	readonly summary: string;
}

function stripCppCommentsAndStrings(code: string): string[] {
	const rawLines = (code || '').split(/\r?\n/);
	let inBlockComment = false;
	return rawLines.map(line => {
		let out = '';
		let i = 0;
		while (i < line.length) {
			if (inBlockComment) {
				if (line[i] === '*' && line[i + 1] === '/') {
					inBlockComment = false;
					i += 2;
					continue;
				}
				out += ' ';
				i++;
				continue;
			}
			if (line[i] === '/' && line[i + 1] === '*') {
				inBlockComment = true;
				i += 2;
				continue;
			}
			if (line[i] === '/' && line[i + 1] === '/') {
				break;
			}
			if (line[i] === '"' || line[i] === '\'') {
				const q = line[i];
				out += '""';
				i++;
				while (i < line.length) {
					if (line[i] === '\\') {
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

function extractFunctionBlock(lines: string[], startIdx: number): { endIdx: number; bodyLines: string[] } {
	let depth = 0;
	let opened = false;
	const bodyLines: string[] = [];
	let endIdx = startIdx;

	for (let i = startIdx; i < lines.length; i++) {
		const l = lines[i];
		bodyLines.push(l);
		endIdx = i;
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
	}
	return { endIdx, bodyLines };
}

/**
 * Verifies CUDA / C++ source modules for GPU kernel barrier invariants,
 * shared memory synchronization, global index bounds checking, and contract safety.
 */
export function verifyCudaSource(code: string, filePath: string = 'kernel.cu'): CudaAuditResult {
	const cleanLines = stripCppCommentsAndStrings(code);
	const issues: CudaAuditIssue[] = [];

	// 1. Global delimiter balance check
	let braceDepth = 0;
	let parenDepth = 0;
	for (let i = 0; i < cleanLines.length; i++) {
		const l = cleanLines[i];
		for (const ch of l) {
			if (ch === '{') braceDepth++;
			else if (ch === '}') {
				braceDepth--;
				if (braceDepth < 0) {
					issues.push({
						filePath,
						line: i + 1,
						severity: 'error',
						category: 'SyntaxError',
						message: `Unmatched closing brace '}' at line ${i + 1}.`
					});
					braceDepth = 0;
				}
			} else if (ch === '(') parenDepth++;
			else if (ch === ')') {
				parenDepth--;
				if (parenDepth < 0) {
					issues.push({
						filePath,
						line: i + 1,
						severity: 'error',
						category: 'SyntaxError',
						message: `Unmatched closing parenthesis ')' at line ${i + 1}.`
					});
					parenDepth = 0;
				}
			}
		}

		const trimmed = l.trim();
		if (!trimmed) continue;

		// Generic C/C++ unsafe contract checks
		if (/\b(?:gets|strcpy|strcat|sprintf|vsprintf|system|popen)\s*\(/.test(trimmed)) {
			issues.push({
				filePath,
				line: i + 1,
				severity: 'error',
				category: 'UnsafeMemoryContract',
				message: `Unsafe bounded-buffer / command call detected at line ${i + 1}.`,
				suggestedPatch: 'Use bounded alternatives (snprintf, strncpy) and avoid shell execution.'
			});
		}

		if (/\b(?:while\s*\(\s*(?:1|true)\s*\)|for\s*\(\s*;\s*;\s*\))/.test(trimmed)) {
			const lookahead = cleanLines.slice(i, Math.min(cleanLines.length, i + 25)).join('\n');
			if (!/\b(?:break|return|throw|__trap)\b/.test(lookahead)) {
				issues.push({
					filePath,
					line: i + 1,
					severity: 'error',
					category: 'UnboundedLoop',
					message: `Unbounded loop without break/return termination variant at line ${i + 1}.`
				});
			}
		}

		if (/\bcuda(?:Malloc|Memcpy|MemcpyAsync|Free)\s*\(/.test(trimmed) && !/=|CHECK_CUDA|return|if\s*\(/.test(trimmed)) {
			issues.push({
				filePath,
				line: i + 1,
				severity: 'warning',
				category: 'UncheckedCudaCall',
				message: `CUDA runtime API return cudaError_t ignored at line ${i + 1}.`,
				suggestedPatch: 'Capture cudaError_t or wrap with CUDA_CHECK(...) error assertion.'
			});
		}
	}

	if (braceDepth > 0 || parenDepth > 0) {
		issues.push({
			filePath,
			line: cleanLines.length,
			severity: 'error',
			category: 'SyntaxError',
			message: `Unclosed delimiters detected at EOF (braces=${braceDepth}, parens=${parenDepth}).`
		});
	}

	// 2. Per-kernel CUDA invariant analysis (__global__ / __device__)
	let kernelsScanned = 0;
	for (let i = 0; i < cleanLines.length; i++) {
		const headerWindow = cleanLines.slice(i, Math.min(cleanLines.length, i + 4)).join(' ');
		if (!/\b__(?:global|device)__\b/.test(cleanLines[i])) {
			continue;
		}
		if (!headerWindow.includes('{')) {
			continue; // Forward declaration prototype only
		}

		kernelsScanned++;
		const { endIdx, bodyLines } = extractFunctionBlock(cleanLines, i);
		const bodyText = bodyLines.join('\n');

		// Split kernel body into individual statements & brace boundaries preserving line numbers
		const statements: Array<{ text: string; absLine: number }> = [];
		for (let k = 0; k < bodyLines.length; k++) {
			const absLine = i + k + 1;
			const parts = bodyLines[k].split(/([{};])/);
			for (const p of parts) {
				const trimmedPart = p.trim();
				if (trimmedPart) {
					statements.push({ text: trimmedPart, absLine });
				}
			}
		}

		// 2a. Check divergent conditional __syncthreads() (warp deadlock hazard)
		// Track local variables derived from threadIdx/blockIdx/laneId/warpId
		const threadVars = new Set<string>(['threadIdx', 'blockIdx', 'laneId', 'warpId']);
		let divergentCondDepth = 0;
		const condBraceBaseline: number[] = [];
		let curBrace = 0;
		for (const stmt of statements) {
			if (stmt.text === '{') {
				curBrace++;
				continue;
			}
			if (stmt.text === '}') {
				curBrace--;
				while (condBraceBaseline.length > 0 && curBrace <= condBraceBaseline[condBraceBaseline.length - 1]) {
					condBraceBaseline.pop();
					divergentCondDepth = Math.max(0, divergentCondDepth - 1);
				}
				continue;
			}
			const assignMatch = /\b([A-Za-z_]\w*)\s*=\s*([^;]+)/.exec(stmt.text);
			if (assignMatch) {
				const lhs = assignMatch[1];
				const rhs = assignMatch[2];
				if (Array.from(threadVars).some(tv => new RegExp(`\\b${tv}\\b`).test(rhs))) {
					threadVars.add(lhs);
				}
			}
			const ifCondMatch = /\bif\s*\(([^)]+)\)/.exec(stmt.text);
			if (ifCondMatch && Array.from(threadVars).some(tv => new RegExp(`\\b${tv}\\b`).test(ifCondMatch[1]))) {
				divergentCondDepth++;
				condBraceBaseline.push(curBrace);
			}
			if (divergentCondDepth > 0 && /\b__syncthreads\s*\(/.test(stmt.text)) {
				issues.push({
					filePath,
					line: stmt.absLine,
					severity: 'error',
					category: 'DivergentBarrier',
					message: `Line ${stmt.absLine}: __syncthreads() invoked inside thread-divergent conditional branch causes warp deadlock.`,
					suggestedPatch: 'Move __syncthreads() outside the threadIdx/blockIdx conditional so all block threads reach the barrier uniformly.'
				});
			}
		}

		// 2b. Shared memory write -> cross-thread read hazard without barrier
		const sharedVars = new Set<string>();
		const sharedRegex = /\b__shared__\b[^;]*\b([A-Za-z_]\w*)\s*(?:\[|;|=)/g;
		let sm: RegExpExecArray | null;
		while ((sm = sharedRegex.exec(bodyText)) !== null) {
			sharedVars.add(sm[1]);
		}

		if (sharedVars.size > 0) {
			let wroteSharedLine = -1;
			let writtenVar = '';
			let sawBarrierSinceWrite = false;
			for (const stmt of statements) {
				if (/\b__syncthreads\s*\(|\b__syncwarp\s*\(/.test(stmt.text)) {
					sawBarrierSinceWrite = true;
					continue;
				}
				for (const sv of sharedVars) {
					const writeMatch = new RegExp(`\\b${sv}\\s*\\[[^\\]]+\\]\\s*=`).test(stmt.text);
					const readMatch = new RegExp(`=[^;]*\\b${sv}\\s*\\[`).test(stmt.text);
					if (readMatch && wroteSharedLine !== -1 && !sawBarrierSinceWrite && writtenVar === sv) {
						issues.push({
							filePath,
							line: stmt.absLine,
							severity: 'error',
							category: 'SharedMemoryHazard',
							message: `Line ${stmt.absLine}: __shared__ array '${sv}' read after write (line ${wroteSharedLine}) without intervening __syncthreads() barrier.`,
							suggestedPatch: `Insert __syncthreads(); before reading '${sv}' across threads at line ${stmt.absLine}.`
						});
						wroteSharedLine = -1;
					}
					if (writeMatch) {
						wroteSharedLine = stmt.absLine;
						writtenVar = sv;
						sawBarrierSinceWrite = false;
					}
				}
			}
		}

		// 2c. Global thread index computation without bounds guard in __global__ kernel
		if (/\b__global__\b/.test(cleanLines[i])) {
			const idxVarMatch = /\b(?:int|size_t|unsigned|uint\d+_t)\s+([A-Za-z_]\w*)\s*=\s*[^;]*(?:blockIdx\.[xyz]\s*\*\s*blockDim\.[xyz]\s*\+\s*threadIdx\.[xyz]|threadIdx\.[xyz]\s*\+\s*blockIdx\.[xyz]\s*\*\s*blockDim\.[xyz])/.exec(bodyText);
			if (idxVarMatch) {
				const idxVar = idxVarMatch[1];
				const hasGuard = new RegExp(`\\bif\\s*\\([^)]*\\b${idxVar}\\b\\s*(?:<|<=|>|>=)`).test(bodyText) ||
					/\bmin\s*\(/.test(bodyText);
				if (!hasGuard) {
					issues.push({
						filePath,
						line: i + 1,
						severity: 'warning',
						category: 'MissingBoundsGuard',
						message: `Kernel uses global index '${idxVar}' without explicit grid-stride / upper bounds check.`,
						suggestedPatch: `Add 'if (${idxVar} >= n) return;' before indexing global device buffers.`
					});
				}
			}
		}

		i = endIdx;
	}

	const errors = issues.filter(iss => iss.severity === 'error').length;
	const verdict: CudaAuditResult['verdict'] = errors > 0 ? 'PhysicsViolation' : 'Verified';
	const confidenceScore = verdict === 'Verified'
		? Math.max(85, 99 - issues.length * 5)
		: Math.max(5, 95 - errors * 25 - (issues.length - errors) * 8);

	return {
		verdict,
		confidenceScore,
		filePath,
		kernelsScanned,
		issues,
		summary: verdict === 'Verified'
			? `CUDA/C++ module '${filePath}' verified (${kernelsScanned} kernel(s), 0 invariant errors).`
			: `${issues.length} CUDA/C++ invariant issue(s) in '${filePath}' (${errors} error(s)).`
	};
}
