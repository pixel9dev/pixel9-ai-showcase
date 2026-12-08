// Constrained Inference Symbol-Masking Trie & Logit Bias Generator (TAP-4.0)
// Derives valid in-scope identifier tables from multi-file ASTs so inference decoders
// can mask out ungrounded function/variable tokens prior to emission.

import * as ts from 'typescript';

const JS_TS_KEYWORDS = new Set([
	'abstract', 'any', 'as', 'async', 'await', 'bigint', 'boolean', 'break', 'case', 'catch',
	'class', 'const', 'continue', 'debugger', 'declare', 'default', 'delete', 'do', 'else', 'enum',
	'export', 'extends', 'false', 'finally', 'for', 'from', 'function', 'get', 'if', 'implements',
	'import', 'in', 'instanceof', 'interface', 'is', 'keyof', 'let', 'module', 'namespace', 'never',
	'new', 'null', 'number', 'object', 'of', 'override', 'package', 'private', 'protected', 'public',
	'readonly', 'require', 'return', 'set', 'static', 'string', 'super', 'switch', 'symbol', 'this',
	'throw', 'true', 'try', 'type', 'typeof', 'undefined', 'unknown', 'var', 'void', 'while', 'with', 'yield'
]);

const STANDARD_RUNTIME_GLOBALS = new Set([
	'Array', 'Boolean', 'Date', 'Error', 'TypeError', 'RangeError', 'JSON', 'Math', 'Number', 'Object',
	'Promise', 'RegExp', 'Set', 'String', 'Symbol', 'Map', 'WeakMap', 'WeakSet', 'BigInt', 'console',
	'fetch', 'URL', 'AbortController', 'TextEncoder', 'TextDecoder', 'Buffer', 'process', 'globalThis',
	'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'encodeURIComponent', 'decodeURIComponent', 'setTimeout', 'clearTimeout'
]);

export interface SymbolMaskTable {
	readonly targetFile: string;
	readonly localDeclarations: readonly string[];
	readonly importedSymbols: readonly string[];
	readonly exportedProjectSymbols: readonly string[];
	readonly allowedIdentifierSet: ReadonlySet<string>;
}

export interface LogitMaskDecision {
	readonly allowedTokens: readonly string[];
	readonly blockedTokens: readonly string[];
	readonly logitBiasMask: Readonly<Record<string, number>>;
}

/**
 * Collects all syntactically & structurally grounded identifier symbols for a target module.
 */
export function buildProjectSymbolTable(
	files: Record<string, string>,
	targetFile: string
): SymbolMaskTable {
	const localDeclarations = new Set<string>();
	const importedSymbols = new Set<string>();
	const exportedProjectSymbols = new Set<string>();

	for (const [filePath, code] of Object.entries(files)) {
		const sf = ts.createSourceFile(filePath, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
		const isTarget = filePath.replace(/\\/g, '/') === targetFile.replace(/\\/g, '/');

		const visit = (node: ts.Node) => {
			if (ts.isImportDeclaration(node) && isTarget && node.importClause) {
				if (node.importClause.name) {
					importedSymbols.add(node.importClause.name.text);
				}
				const named = node.importClause.namedBindings;
				if (named && ts.isNamespaceImport(named)) {
					importedSymbols.add(named.name.text);
				} else if (named && ts.isNamedImports(named)) {
					for (const el of named.elements) {
						importedSymbols.add(el.name.text);
					}
				}
			}

			if ((ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isEnumDeclaration(node)) && node.name) {
				const hasExport = ts.canHaveModifiers(node) &&
					(ts.getModifiers(node)?.some(m => m.kind === ts.SyntaxKind.ExportKeyword) ?? false);
				if (isTarget) localDeclarations.add(node.name.text);
				if (hasExport) exportedProjectSymbols.add(node.name.text);
			} else if (ts.isVariableStatement(node)) {
				const hasExport = ts.canHaveModifiers(node) &&
					(ts.getModifiers(node)?.some(m => m.kind === ts.SyntaxKind.ExportKeyword) ?? false);
				for (const decl of node.declarationList.declarations) {
					if (ts.isIdentifier(decl.name)) {
						if (isTarget) localDeclarations.add(decl.name.text);
						if (hasExport) exportedProjectSymbols.add(decl.name.text);
					}
				}
			} else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
				if (isTarget) localDeclarations.add(node.name.text);
			} else if (isTarget && ts.isParameter(node) && ts.isIdentifier(node.name)) {
				localDeclarations.add(node.name.text);
			}

			ts.forEachChild(node, visit);
		};
		visit(sf);
	}

	const allowedIdentifierSet = new Set<string>([
		...JS_TS_KEYWORDS,
		...STANDARD_RUNTIME_GLOBALS,
		...localDeclarations,
		...importedSymbols
	]);

	return {
		targetFile,
		localDeclarations: Array.from(localDeclarations).sort(),
		importedSymbols: Array.from(importedSymbols).sort(),
		exportedProjectSymbols: Array.from(exportedProjectSymbols).sort(),
		allowedIdentifierSet
	};
}

/**
 * Evaluates candidate call/reference tokens during guided decoding (e.g., TensorRT-LLM / NIM logit processor)
 * and emits `-100` hard negative logit biases for identifier tokens missing from the grounded symbol table.
 */
export function computeSymbolLogitMask(
	symbolTable: SymbolMaskTable,
	candidateTokens: readonly string[],
	context: { isAfterDotPropertyAccess?: boolean; allowDeclarationSite?: boolean } = {}
): LogitMaskDecision {
	const allowedTokens: string[] = [];
	const blockedTokens: string[] = [];
	const logitBiasMask: Record<string, number> = {};

	// After dot `obj.` or declaration names (`const foo`), do not block new member/declared identifiers
	if (context.isAfterDotPropertyAccess || context.allowDeclarationSite) {
		return {
			allowedTokens: [...candidateTokens],
			blockedTokens: [],
			logitBiasMask
		};
	}

	for (const tok of candidateTokens) {
		const trimmed = tok.trim();
		// Non-identifier punctuation, numbers, whitespace, and string literals are always structurally valid
		if (!trimmed || !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(trimmed)) {
			allowedTokens.push(tok);
			continue;
		}
		if (symbolTable.allowedIdentifierSet.has(trimmed)) {
			allowedTokens.push(tok);
		} else {
			blockedTokens.push(tok);
			logitBiasMask[tok] = -100;
		}
	}

	return { allowedTokens, blockedTokens, logitBiasMask };
}
