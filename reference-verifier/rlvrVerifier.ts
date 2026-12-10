// Reinforcement Learning with Verifiable Rewards (RLVR) & Trajectory Exporter (TAP-4.0)
// Evaluates candidate coding patches/rollouts across backward cone coherence, cross-module types,
// execution contracts, and optional test exit codes to produce dense RL training rewards.

import { TelolexicProjectAuditor } from './projectAuditor';
import { auditPolyglotFile, detectLanguage } from './polyglotAuditor';

export interface RlvrScoreRequest {
	readonly id?: string;
	readonly prompt: string;
	readonly files: Record<string, string>;
	readonly entryFile?: string;
	readonly targetSymbol?: string;
	readonly testExitCode?: number;
}

export interface RlvrRewardComponents {
	readonly coneReachabilityReward: number; // [-1, 1]
	readonly typeAndModuleReward: number; // [-1, 1]
	readonly contractSafetyReward: number; // [-1, 1]
	readonly runtimeTestReward?: number; // -1 or +1 when supplied
}

export interface RlvrScoreResult {
	readonly id: string;
	readonly passed: boolean;
	readonly compositeReward: number; // [-1.0, +1.0]
	readonly components: RlvrRewardComponents;
	readonly backwardSliceReductionPct?: number;
	readonly diagnostics: readonly string[];
}

function clampReward(val: number): number {
	return Number(Math.max(-1, Math.min(1, val)).toFixed(4));
}

/**
 * Evaluates a candidate patch / workspace state and emits normalized RLVR reward signals.
 */
export function scoreCandidateRlvr(req: RlvrScoreRequest): RlvrScoreResult {
	const id = req.id || `rlvr-${Date.now()}`;
	const files = req.files || {};
	const diagnostics: string[] = [];

	const tsFiles: Record<string, string> = {};
	const nonTsFiles: Array<{ path: string; code: string }> = [];

	for (const [filePath, code] of Object.entries(files)) {
		const lang = detectLanguage(filePath);
		if (lang === 'typescript' || lang === 'javascript') {
			tsFiles[filePath] = code;
		} else {
			nonTsFiles.push({ path: filePath, code });
		}
	}

	let unresolvedCount = 0;
	let deadCount = 0;
	let moduleErrorCount = 0;
	let contractViolationCount = 0;
	let backwardSliceReductionPct: number | undefined;

	if (Object.keys(tsFiles).length > 0) {
		const projectReport = TelolexicProjectAuditor.auditProject(tsFiles, {
			entryFiles: req.entryFile ? [req.entryFile] : []
		});
		moduleErrorCount += projectReport.crossModuleDiagnostics.length;
		contractViolationCount += projectReport.contractViolations.length;
		for (const d of projectReport.crossModuleDiagnostics) {
			diagnostics.push(`[TS${d.code}] ${d.filePath}:${d.line}: ${d.message}`);
		}
		for (const cv of projectReport.contractViolations) {
			diagnostics.push(`[${cv.violationType}] ${cv.filePath}:${cv.line}: ${cv.message}`);
		}
		for (const sf of projectReport.singleFileIssues) {
			unresolvedCount += sf.unresolvedDependencies.length;
			deadCount += sf.deadCodeCount;
			for (const dep of sf.unresolvedDependencies) {
				diagnostics.push(`[Unresolved] ${sf.filePath}: missing declaration for '${dep}'`);
			}
			if (sf.deadCodeCount > 0) {
				diagnostics.push(`[Exigenesis] ${sf.filePath}: ${sf.deadCodeCount} unreachable declaration(s) outside R^-(V_term)`);
			}
		}

		if (req.entryFile && tsFiles[req.entryFile]) {
			const slice = TelolexicProjectAuditor.extractBackwardSlice(tsFiles, req.entryFile, req.targetSymbol);
			backwardSliceReductionPct = slice.tokenReductionPercent;
		}
	}

	for (const nf of nonTsFiles) {
		const res = auditPolyglotFile(nf.code, nf.path);
		for (const issue of res.issues) {
			diagnostics.push(`[${res.language}:${issue.category}] ${issue.filePath}:${issue.line}: ${issue.message}`);
			if (issue.category.includes('Contract') || issue.category.includes('Barrier') || issue.category.includes('Hazard') || issue.category === 'UnboundedLoop') {
				contractViolationCount++;
			} else if (issue.category === 'SyntaxError' || issue.category === 'UnresolvedIdentifier') {
				unresolvedCount++;
			} else if (issue.severity === 'error') {
				moduleErrorCount++;
			}
		}
	}

	const coneReachabilityReward = clampReward(1 - unresolvedCount * 0.45 - deadCount * 0.25);
	const typeAndModuleReward = clampReward(1 - moduleErrorCount * 0.4);
	const contractSafetyReward = clampReward(contractViolationCount > 0 ? -1 : 1);

	let runtimeTestReward: number | undefined;
	let compositeReward: number;

	if (typeof req.testExitCode === 'number') {
		runtimeTestReward = req.testExitCode === 0 ? 1 : -1;
		compositeReward = clampReward(
			0.25 * coneReachabilityReward +
			0.25 * typeAndModuleReward +
			0.2 * contractSafetyReward +
			0.3 * runtimeTestReward
		);
	} else {
		compositeReward = clampReward(
			0.35 * coneReachabilityReward +
			0.35 * typeAndModuleReward +
			0.3 * contractSafetyReward
		);
	}

	const passed = unresolvedCount === 0 && moduleErrorCount === 0 && contractViolationCount === 0 && (runtimeTestReward === undefined || runtimeTestReward > 0);

	return {
		id,
		passed,
		compositeReward,
		components: {
			coneReachabilityReward,
			typeAndModuleReward,
			contractSafetyReward,
			runtimeTestReward
		},
		backwardSliceReductionPct,
		diagnostics
	};
}

/**
 * Formats scored RLVR rollouts into newline-delimited JSONL triples ready for RL post-training.
 */
export function formatRlvrTrajectoryJsonl(
	entries: readonly { request: RlvrScoreRequest; score: RlvrScoreResult }[]
): string {
	return entries.map(({ request, score }) => JSON.stringify({
		id: score.id,
		prompt: request.prompt,
		files: request.files,
		reward: score.compositeReward,
		passed: score.passed,
		reward_components: score.components,
		backward_slice_reduction_pct: score.backwardSliceReductionPct ?? null,
		diagnostics: score.diagnostics
	})).join('\n');
}

/**
 * Formats scored rollouts into NVIDIA NeMo-RL / GRPO verifiable-reward JSONL records.
 */
export function formatNemoRlvrTrajectoryJsonl(
	entries: readonly { request: RlvrScoreRequest; score: RlvrScoreResult }[]
): string {
	return entries.map(({ request, score }) => {
		const targetFile = request.entryFile && request.files[request.entryFile]
			? request.entryFile
			: Object.keys(request.files)[0] ?? 'solution.ts';
		const responsePayload = request.entryFile && request.files[request.entryFile]
			? request.files[request.entryFile]
			: Object.entries(request.files).map(([p, body]) => `// File: ${p}\n${body}`).join('\n\n');

		return JSON.stringify({
			format: 'nemo-rl-grpo-v1',
			id: score.id,
			prompt: request.prompt,
			response: responsePayload,
			target_file: targetFile,
			reward: score.compositeReward,
			passed: score.passed,
			verifiable_components: score.components,
			backward_slice_reduction_pct: score.backwardSliceReductionPct ?? null,
			diagnostics: score.diagnostics
		});
	}).join('\n');
}

/**
 * Exports strictly TAP-4.0 verified rollouts into chat-completion SFT JSONL compatible with
 * NVIDIA RTX AI Toolkit QLoRA / PEFT local fine-tuning on developer workstations.
 */
export function formatRtxLoraSftJsonl(
	entries: readonly { request: RlvrScoreRequest; score: RlvrScoreResult }[],
	minReward: number = 0.85
): { jsonl: string; includedCount: number; skippedCount: number } {
	const kept: string[] = [];
	let skippedCount = 0;

	for (const { request, score } of entries) {
		if (!score.passed || score.compositeReward < minReward) {
			skippedCount++;
			continue;
		}
		const assistantContent = Object.entries(request.files)
			.map(([filePath, content]) => `\`\`\`${filePath}\n${content}\n\`\`\``)
			.join('\n\n');

		kept.push(JSON.stringify({
			messages: [
				{ role: 'system', content: 'You are Pixel9 Sovereign Engineer. Emit TAP-4.0 verified, dependency-grounded code.' },
				{ role: 'user', content: request.prompt },
				{ role: 'assistant', content: assistantContent }
			],
			metadata: {
				id: score.id,
				reward: score.compositeReward,
				targetTool: 'nvidia-rtx-ai-toolkit-lora'
			}
		}));
	}

	return {
		jsonl: kept.join('\n'),
		includedCount: kept.length,
		skippedCount
	};
}
