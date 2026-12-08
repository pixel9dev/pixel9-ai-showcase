// Android Logcat & Gradle JVM Stacktrace Backward Causal Slicer (TAP-4.0)
// Maps runtime Android/JVM crash stacktraces back to source precursors and builds reproducers.

export interface StackFrame {
	readonly fqMethod: string;
	readonly fileName: string;
	readonly line: number;
}

export interface LogcatPrecursorFinding {
	readonly filePath: string;
	readonly line: number;
	readonly reason: string;
	readonly suggestedPatch: string;
}

export interface AndroidLogcatSliceResult {
	readonly exceptionType: string;
	readonly exceptionMessage: string;
	readonly primaryFrame?: StackFrame;
	readonly matchedProjectFiles: readonly string[];
	readonly precursors: readonly LogcatPrecursorFinding[];
	readonly extractedSlice: string;
	readonly junitReproducerStub: string;
	readonly summary: string;
}

/**
 * Parses an Android/Gradle stacktrace and traces backwards through matching Kotlin/Java project files
 * to pinpoint null-dereference, bounds, or lifecycle precursors and generate a minimal reproducer test.
 */
export function analyzeAndroidLogcat(
	logcatText: string,
	projectFiles: Record<string, string>
): AndroidLogcatSliceResult {
	const lines = (logcatText || '').split(/\r?\n/);

	let exceptionType = 'RuntimeException';
	let exceptionMessage = '';
	const frames: StackFrame[] = [];

	const excRegex = /(?:FATAL EXCEPTION:[^\n]*\n\s*)?(?:Caused by:\s*)?([a-zA-Z0-9_$.]*(?:Exception|Error|Throwable)):\s*(.*)/;
	const frameRegex = /\bat\s+([a-zA-Z0-9_$.<>]+)\(([A-Za-z0-9_.$]+\.(?:kt|java)):(\d+)\)/;

	for (const line of lines) {
		const trimmed = line.trim();
		const em = excRegex.exec(trimmed);
		if (em) {
			exceptionType = em[1];
			exceptionMessage = em[2].trim();
		}
		const fm = frameRegex.exec(trimmed);
		if (fm) {
			frames.push({
				fqMethod: fm[1],
				fileName: fm[2],
				line: parseInt(fm[3], 10)
			});
		}
	}

	const matchedProjectFiles: string[] = [];
	const precursors: LogcatPrecursorFinding[] = [];
	const sliceChunks: string[] = [];
	let primaryFrame: StackFrame | undefined;

	for (const frame of frames) {
		const matchedKey = Object.keys(projectFiles).find(k => k.replace(/\\/g, '/').endsWith(`/${frame.fileName}`) || k.replace(/\\/g, '/') === frame.fileName);
		if (!matchedKey) {
			continue;
		}
		if (!primaryFrame) {
			primaryFrame = frame;
		}
		if (!matchedProjectFiles.includes(matchedKey)) {
			matchedProjectFiles.push(matchedKey);
		}

		const srcLines = projectFiles[matchedKey].split(/\r?\n/);
		const idx = Math.max(0, Math.min(srcLines.length - 1, frame.line - 1));
		const start = Math.max(0, idx - 6);
		const end = Math.min(srcLines.length, idx + 4);
		const excerpt = srcLines.slice(start, end).map((text, offset) => {
			const ln = start + offset + 1;
			const marker = ln === frame.line ? '>>>' : '   ';
			return `${marker} ${ln}: ${text}`;
		}).join('\n');
		sliceChunks.push(`// [${matchedKey}:${frame.line}] (${frame.fqMethod})\n${excerpt}`);

		const crashLine = srcLines[idx] || '';
		if (exceptionType.includes('NullPointerException')) {
			if (crashLine.includes('!!')) {
				precursors.push({
					filePath: matchedKey,
					line: frame.line,
					reason: `Kotlin non-null assertion '!!' crashed on null receiver at ${matchedKey}:${frame.line}.`,
					suggestedPatch: `Replace '!!' with safe call '?.' or explicit null guard returning fallback.`
				});
			} else {
				precursors.push({
					filePath: matchedKey,
					line: frame.line,
					reason: `Dereferenced nullable reference at ${matchedKey}:${frame.line} (${crashLine.trim()}).`,
					suggestedPatch: `Add null check / requireNotNull before member access at line ${frame.line}.`
				});
			}
		} else if (exceptionType.includes('IndexOutOfBounds')) {
			precursors.push({
				filePath: matchedKey,
				line: frame.line,
				reason: `Unchecked collection/array indexing at ${matchedKey}:${frame.line} (${crashLine.trim()}).`,
				suggestedPatch: `Verify index < size (or use getOrNull) before indexing at line ${frame.line}.`
			});
		} else {
			precursors.push({
				filePath: matchedKey,
				line: frame.line,
				reason: `Exception precursor ${exceptionType} propagated at ${matchedKey}:${frame.line}.`,
				suggestedPatch: `Guard precondition inputs entering ${frame.fqMethod}.`
			});
		}
	}

	const simpleExc = exceptionType.split('.').pop() || 'Exception';
	const methodParts = primaryFrame?.fqMethod.split('.') || ['TargetClass', 'targetMethod'];
	const targetMethod = methodParts[methodParts.length - 1] || 'targetMethod';
	const targetClass = methodParts[methodParts.length - 2] || 'TargetClass';

	const junitReproducerStub = [
		'import org.junit.Test;',
		'import static org.junit.Assert.*;',
		'',
		`public class ${targetClass}RegressionTest {`,
		'    @Test',
		`    public void reproduces_${simpleExc}_at_${targetMethod}() {`,
		`        // Frame: ${primaryFrame ? `${primaryFrame.fileName}:${primaryFrame.line}` : 'unknown'}`,
		`        // Expected exception before fix: ${exceptionType}: ${exceptionMessage}`,
		'        fail("Wire minimal null/boundary input from backward slice to verify fix.");',
		'    }',
		'}'
	].join('\n');

	return {
		exceptionType,
		exceptionMessage,
		primaryFrame,
		matchedProjectFiles,
		precursors,
		extractedSlice: sliceChunks.join('\n\n'),
		junitReproducerStub,
		summary: matchedProjectFiles.length > 0
			? `Traced ${exceptionType} across ${matchedProjectFiles.length} file(s); primary site ${primaryFrame?.fileName}:${primaryFrame?.line}.`
			: `Parsed ${exceptionType} with ${frames.length} stack frame(s); no matching local source file found.`
	};
}
