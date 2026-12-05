// Multi-File Project Auditor & Backward Program Slicer (TAP-4.0)
// Resolves cross-module TypeScript imports/exports, detects cross-file broken contracts
// and dead exports, and extracts minimal causal backward slices R^-(V_term).

import * as ts from 'typescript';
import { TelolexicAuditorAST } from './telolexia-ast';
import { ContractViolation, verifyFormalContracts } from './contractVerifier';

export interface CrossModuleDiagnostic {
	readonly filePath: string;
	readonly line: number;
	readonly column: number;
	readonly code: number;
	readonly category: 'missing_import' | 'missing_export' | 'type_mismatch' | 'unresolved_symbol';
	readonly message: string;
}

export interface CrossFileDeadExport {
	readonly filePath: string;
	readonly symbol: string;
	readonly line: number;
}

export interface ProjectFileSummary {
	readonly filePath: string;
	readonly verdict: 'Verified' | 'PhysicsViolation';
	readonly unresolvedDependencies: readonly string[];
	readonly deadCodeCount: number;
	readonly contractViolations: number;
}

export interface ProjectAuditResult {
	readonly verdict: 'Verified' | 'PhysicsViolation';
	readonly confidenceScore: number;
	readonly filesAudited: number;
	readonly crossModuleDiagnostics: readonly CrossModuleDiagnostic[];
	readonly contractViolations: readonly ContractViolation[];
	readonly singleFileIssues: readonly ProjectFileSummary[];
	readonly crossFileDeadExports: readonly CrossFileDeadExport[];
	readonly summary: string;
}

export interface SlicedDeclaration {
	readonly filePath: string;
	readonly symbol: string;
	readonly kind: 'function' | 'class' | 'variable' | 'interface' | 'type' | 'enum' | 'import' | 'statement';
	readonly line: number;
	readonly code: string;
}

export interface BackwardSliceResult {
	readonly entryFile: string;
	readonly targetSymbol?: string;
	readonly includedFiles: readonly string[];
	readonly includedDeclarations: readonly SlicedDeclaration[];
	readonly excludedDeclarationsCount: number;
	readonly originalChars: number;
	readonly slicedChars: number;
	readonly estimatedOriginalTokens: number;
	readonly estimatedSlicedTokens: number;
	readonly tokenReductionPercent: number;
	readonly slicedContext: string;
}

function normalizeVirtualPath(filePath: string): string {
	let cleaned = filePath.replace(/\\/g, '/').trim();
	if (cleaned.startsWith('./')) {
		cleaned = cleaned.slice(2);
	}
	const parts = cleaned.split('/').filter(Boolean);
	const resolved: string[] = [];
	for (const part of parts) {
		if (part === '.') {
			continue;
		}
		if (part === '..') {
			if (resolved.length > 0 && resolved[resolved.length - 1] !== '..') {
				resolved.pop();
			} else {
				resolved.push(part);
			}
		} else {
			resolved.push(part);
		}
	}
	return resolved.join('/');
}

function resolveImportTarget(fromFile: string, specifier: string, normalizedMap: Map<string, string>): string | undefined {
	if (!specifier.startsWith('.')) {
		return undefined;
	}
	const fromParts = normalizeVirtualPath(fromFile).split('/');
	fromParts.pop();
	const baseDir = fromParts.join('/');
	const joined = normalizeVirtualPath(baseDir ? `${baseDir}/${specifier}` : specifier);
	const strippedJs = joined.replace(/\.(?:js|jsx|mjs|cjs)$/i, '');
	const candidates = [
		joined,
		`${joined}.ts`,
		`${joined}.tsx`,
		`${joined}.js`,
		`${joined}.jsx`,
		`${joined}/index.ts`,
		`${joined}/index.tsx`,
		`${joined}/index.js`,
		strippedJs,
		`${strippedJs}.ts`,
		`${strippedJs}.tsx`
	];
	for (const cand of candidates) {
		if (normalizedMap.has(cand)) {
			return cand;
		}
	}
	return undefined;
}

function createVirtualProjectProgram(normalizedFiles: Map<string, string>): { program: ts.Program; sourceFiles: Map<string, ts.SourceFile> } {
	const compilerOptions: ts.CompilerOptions = {
		target: ts.ScriptTarget.ES2022,
		module: ts.ModuleKind.CommonJS,
		moduleResolution: ts.ModuleResolutionKind.Node10,
		strict: true,
		noImplicitAny: false,
		skipLibCheck: true,
		allowJs: true,
		checkJs: false,
		esModuleInterop: true,
		noEmit: true
	};

	const baseHost = ts.createCompilerHost(compilerOptions, true);
	const virtualRoot = baseHost.getCurrentDirectory().replace(/\\/g, '/').replace(/\/+$/, '');
	const toVirtualKey = (fileName: string): string => {
		let norm = fileName.replace(/\\/g, '/').trim();
		if (virtualRoot && norm.toLowerCase().startsWith(`${virtualRoot.toLowerCase()}/`)) {
			norm = norm.slice(virtualRoot.length + 1);
		}
		return normalizeVirtualPath(norm);
	};

	const sourceFiles = new Map<string, ts.SourceFile>();

	for (const [filePath, code] of normalizedFiles.entries()) {
		const kind = filePath.endsWith('.tsx')
			? ts.ScriptKind.TSX
			: filePath.endsWith('.jsx')
				? ts.ScriptKind.JSX
				: filePath.endsWith('.js') || filePath.endsWith('.mjs')
					? ts.ScriptKind.JS
					: ts.ScriptKind.TS;
		sourceFiles.set(filePath, ts.createSourceFile(filePath, code, ts.ScriptTarget.Latest, true, kind));
	}

	const resolveSpec = (containingFile: string, modName: string): ts.ResolvedModuleFull | undefined => {
		const target = resolveImportTarget(toVirtualKey(containingFile), modName, normalizedFiles);
		if (!target) {
			return undefined;
		}
		const ext = target.endsWith('.tsx')
			? ts.Extension.Tsx
			: target.endsWith('.jsx')
				? ts.Extension.Jsx
				: target.endsWith('.js')
					? ts.Extension.Js
					: ts.Extension.Ts;
		return {
			resolvedFileName: target,
			isExternalLibraryImport: false,
			extension: ext
		};
	};

	const host: ts.CompilerHost = {
		...baseHost,
		fileExists: (fileName: string) => {
			const norm = toVirtualKey(fileName);
			if (normalizedFiles.has(norm)) {
				return true;
			}
			return baseHost.fileExists(fileName);
		},
		readFile: (fileName: string) => {
			const norm = toVirtualKey(fileName);
			if (normalizedFiles.has(norm)) {
				return normalizedFiles.get(norm);
			}
			return baseHost.readFile(fileName);
		},
		getSourceFile: (fileName: string, languageVersion: ts.ScriptTarget, onError?: (msg: string) => void) => {
			const norm = toVirtualKey(fileName);
			const virtualSf = sourceFiles.get(norm);
			if (virtualSf) {
				return virtualSf;
			}
			return baseHost.getSourceFile(fileName, languageVersion, onError);
		},
		resolveModuleNames: (moduleNames: string[], containingFile: string) => {
			return moduleNames.map(mod => resolveSpec(containingFile, mod));
		},
		resolveModuleNameLiterals: (moduleLiterals: readonly ts.StringLiteralLike[], containingFile: string) => {
			return moduleLiterals.map(lit => ({ resolvedModule: resolveSpec(containingFile, lit.text) }));
		}
	};

	const program = ts.createProgram(Array.from(normalizedFiles.keys()), compilerOptions, host);
	return { program, sourceFiles };
}

interface ExportInfo {
	readonly filePath: string;
	readonly symbol: string;
	readonly line: number;
	readonly isEntryReexport?: boolean;
}

function collectExportsAndImports(sourceFiles: Map<string, ts.SourceFile>, normalizedFiles: Map<string, string>) {
	const exportsList: ExportInfo[] = [];
	const importedTargets = new Set<string>(); // `${targetFile}::${exportedSymbol}`
	const namespaceImportedFiles = new Set<string>();

	for (const [filePath, sf] of sourceFiles.entries()) {
		const isDeclFile = filePath.endsWith('.d.ts');
		if (isDeclFile) {
			continue;
		}

		for (const stmt of sf.statements) {
			const hasExportMod = ts.canHaveModifiers(stmt) &&
				(ts.getModifiers(stmt)?.some(m => m.kind === ts.SyntaxKind.ExportKeyword) ?? false);
			const hasDefaultMod = ts.canHaveModifiers(stmt) &&
				(ts.getModifiers(stmt)?.some(m => m.kind === ts.SyntaxKind.DefaultKeyword) ?? false);

			if (hasExportMod) {
				const line = sf.getLineAndCharacterOfPosition(stmt.getStart(sf)).line + 1;
				if (hasDefaultMod) {
					exportsList.push({ filePath, symbol: 'default', line });
				} else if ((ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt) || ts.isInterfaceDeclaration(stmt) || ts.isTypeAliasDeclaration(stmt) || ts.isEnumDeclaration(stmt)) && stmt.name) {
					exportsList.push({ filePath, symbol: stmt.name.text, line });
				} else if (ts.isVariableStatement(stmt)) {
					for (const decl of stmt.declarationList.declarations) {
						if (ts.isIdentifier(decl.name)) {
							exportsList.push({ filePath, symbol: decl.name.text, line });
						}
					}
				}
			}

			if (ts.isExportDeclaration(stmt) && stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
				const line = sf.getLineAndCharacterOfPosition(stmt.getStart(sf)).line + 1;
				for (const spec of stmt.exportClause.elements) {
					exportsList.push({ filePath, symbol: spec.name.text, line });
				}
			}

			if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
				const targetFile = resolveImportTarget(filePath, stmt.moduleSpecifier.text, normalizedFiles);
				if (targetFile && stmt.importClause) {
					if (stmt.importClause.name) {
						importedTargets.add(`${targetFile}::default`);
					}
					const bindings = stmt.importClause.namedBindings;
					if (bindings && ts.isNamespaceImport(bindings)) {
						namespaceImportedFiles.add(targetFile);
					} else if (bindings && ts.isNamedImports(bindings)) {
						for (const spec of bindings.elements) {
							const exportedName = spec.propertyName ? spec.propertyName.text : spec.name.text;
							importedTargets.add(`${targetFile}::${exportedName}`);
						}
					}
				}
			}

			if (ts.isExportDeclaration(stmt) && stmt.moduleSpecifier && ts.isStringLiteral(stmt.moduleSpecifier)) {
				const targetFile = resolveImportTarget(filePath, stmt.moduleSpecifier.text, normalizedFiles);
				if (targetFile) {
					if (!stmt.exportClause) {
						namespaceImportedFiles.add(targetFile);
					} else if (ts.isNamedExports(stmt.exportClause)) {
						for (const spec of stmt.exportClause.elements) {
							const orig = spec.propertyName ? spec.propertyName.text : spec.name.text;
							importedTargets.add(`${targetFile}::${orig}`);
						}
					}
				}
			}
		}
	}

	return { exportsList, importedTargets, namespaceImportedFiles };
}

interface TopLevelDecl {
	readonly id: string;
	readonly filePath: string;
	readonly symbol: string;
	readonly kind: SlicedDeclaration['kind'];
	readonly line: number;
	readonly code: string;
	readonly node: ts.Statement;
	readonly referencedNames: Set<string>;
}

function collectReferencedNames(node: ts.Node): Set<string> {
	const refs = new Set<string>();
	const locals = new Set<string>();

	const collectLocals = (n: ts.Node) => {
		if (ts.isParameter(n) && ts.isIdentifier(n.name)) {
			locals.add(n.name.text);
		} else if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name)) {
			locals.add(n.name.text);
		}
		ts.forEachChild(n, collectLocals);
	};
	// Collect inner variable/parameter names (excluding the declaration node's own outer name)
	if (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) {
		for (const child of node.getChildren()) {
			collectLocals(child);
		}
	}

	const visit = (n: ts.Node) => {
		if (ts.isIdentifier(n)) {
			const parent = n.parent;
			// Skip property access member name `obj.prop` where identifier is `.prop`
			if (ts.isPropertyAccessExpression(parent) && parent.name === n) {
				return;
			}
			// Skip declaration identifier itself
			if ((ts.isFunctionDeclaration(parent) || ts.isClassDeclaration(parent) || ts.isInterfaceDeclaration(parent) || ts.isTypeAliasDeclaration(parent) || ts.isEnumDeclaration(parent) || ts.isVariableDeclaration(parent) || ts.isParameter(parent)) && parent.name === n) {
				return;
			}
			if (!locals.has(n.text)) {
				refs.add(n.text);
			}
		}
		ts.forEachChild(n, visit);
	};
	ts.forEachChild(node, visit);
	return refs;
}

export class TelolexicProjectAuditor {
	/**
	 * Audits a multi-file TypeScript/JavaScript project for cross-module broken contracts,
	 * unresolved relative imports, missing exported members, formal contract violations,
	 * single-file backward cone anomalies, and unreferenced cross-file exports.
	 */
	static auditProject(
		files: Record<string, string>,
		options: { entryFiles?: readonly string[]; enableTypeChecker?: boolean; includeContracts?: boolean } = {}
	): ProjectAuditResult {
		const normalizedFiles = new Map<string, string>();
		for (const [k, v] of Object.entries(files)) {
			normalizedFiles.set(normalizeVirtualPath(k), v);
		}

		const { program, sourceFiles } = createVirtualProjectProgram(normalizedFiles);
		const enableTypeChecker = options.enableTypeChecker !== false;
		const includeContracts = options.includeContracts !== false;

		const crossModuleDiagnostics: CrossModuleDiagnostic[] = [];
		const contractViolations: ContractViolation[] = [];
		const singleFileIssues: ProjectFileSummary[] = [];

		// 1. Run TypeScript multi-file Program semantic & module resolution diagnostics
		const interestingCodes = new Set([2304, 2305, 2307, 2322, 2339, 2345, 2354, 2554, 2614, 2741]);
		if (enableTypeChecker) {
			const diagnostics = ts.getPreEmitDiagnostics(program);
			const seenDiagKeys = new Set<string>();
			for (const diag of diagnostics) {
				if (!diag.file || diag.start === undefined) {
					continue;
				}
				const filePath = normalizeVirtualPath(diag.file.fileName);
				if (!normalizedFiles.has(filePath)) {
					continue;
				}
				// Focus on cross-module resolution & semantic type mismatches (ignore noise about missing DOM globals in pure snippets)
				if (!interestingCodes.has(diag.code)) {
					continue;
				}
				const msg = ts.flattenDiagnosticMessageText(diag.messageText, ' ');
				const pos = diag.file.getLineAndCharacterOfPosition(diag.start);
				const key = `${filePath}:${pos.line + 1}:${diag.code}:${msg}`;
				if (seenDiagKeys.has(key)) {
					continue;
				}
				seenDiagKeys.add(key);

				const category: CrossModuleDiagnostic['category'] =
					diag.code === 2307 ? 'missing_import'
						: diag.code === 2305 || diag.code === 2614 ? 'missing_export'
							: diag.code === 2304 ? 'unresolved_symbol'
								: 'type_mismatch';

				crossModuleDiagnostics.push({
					filePath,
					line: pos.line + 1,
					column: pos.character + 1,
					code: diag.code,
					category,
					message: msg
				});
			}
		}

		// 2. Run single-file TAP-4.0 AST CPG + formal contract verification per file
		for (const [filePath, code] of normalizedFiles.entries()) {
			const astVerdict = TelolexicAuditorAST.auditCached(code, filePath, {
				enableTransitiveCone: true,
				useTypeChecker: false // multi-file program diagnostics already cover TypeChecker cleanly across modules
			});
			const cv = includeContracts ? verifyFormalContracts(code, filePath) : { isValid: true, violations: [] };
			for (const v of cv.violations) {
				contractViolations.push(v);
			}

			// Filter out unresolved names that are legitimately declared inside imported sibling files (Wait: AST handles local imports, so only unresolved non-imported symbols appear)
			const fileDiagIssues = crossModuleDiagnostics.filter(d => d.filePath === filePath).length;
			const fileBroken = astVerdict.verdict !== 'Verified' || cv.violations.length > 0 || fileDiagIssues > 0;
			singleFileIssues.push({
				filePath,
				verdict: fileBroken ? 'PhysicsViolation' : 'Verified',
				unresolvedDependencies: astVerdict.unresolvedDependencies,
				deadCodeCount: astVerdict.deadCode.length,
				contractViolations: cv.violations.length
			});
		}

		// 3. Cross-file dead export detection (only flagged when entryFiles are provided or multi-module graph exists)
		const crossFileDeadExports: CrossFileDeadExport[] = [];
		const entrySet = new Set((options.entryFiles ?? []).map(normalizeVirtualPath));
		if (entrySet.size > 0) {
			const { exportsList, importedTargets, namespaceImportedFiles } = collectExportsAndImports(sourceFiles, normalizedFiles);
			for (const exp of exportsList) {
				if (entrySet.has(exp.filePath)) {
					continue; // Entry file exports are external API terminals
				}
				if (namespaceImportedFiles.has(exp.filePath)) {
					continue;
				}
				if (!importedTargets.has(`${exp.filePath}::${exp.symbol}`)) {
					crossFileDeadExports.push({
						filePath: exp.filePath,
						symbol: exp.symbol,
						line: exp.line
					});
				}
			}
		}

		const hasSingleFileFailure = singleFileIssues.some(s => s.verdict !== 'Verified');
		const isVerified = crossModuleDiagnostics.length === 0 && contractViolations.length === 0 && !hasSingleFileFailure;
		const totalAnomalies = crossModuleDiagnostics.length + contractViolations.length + crossFileDeadExports.length;
		const confidenceScore = isVerified ? 99 : Math.max(5, 95 - totalAnomalies * 15);

		const summaryParts: string[] = [];
		if (crossModuleDiagnostics.length > 0) {
			summaryParts.push(`${crossModuleDiagnostics.length} cross-module diagnostic(s)`);
		}
		if (contractViolations.length > 0) {
			summaryParts.push(`${contractViolations.length} contract invariant violation(s)`);
		}
		if (crossFileDeadExports.length > 0) {
			summaryParts.push(`${crossFileDeadExports.length} unused cross-file export(s)`);
		}
		if (summaryParts.length === 0) {
			summaryParts.push(`All ${normalizedFiles.size} project module(s) passed TAP-4.0 multi-file verification.`);
		}

		return {
			verdict: isVerified ? 'Verified' : 'PhysicsViolation',
			confidenceScore,
			filesAudited: normalizedFiles.size,
			crossModuleDiagnostics,
			contractViolations,
			singleFileIssues,
			crossFileDeadExports,
			summary: summaryParts.join('; ')
		};
	}

	/**
	 * Extracts the minimal causally reachable backward slice R^-(V_term) across multiple files
	 * for a target entry file and optional target symbol. Useful for pruning irrelevant project context.
	 */
	static extractBackwardSlice(
		files: Record<string, string>,
		entryFile: string,
		targetSymbol?: string
	): BackwardSliceResult {
		const normalizedFiles = new Map<string, string>();
		let originalChars = 0;
		for (const [k, v] of Object.entries(files)) {
			const norm = normalizeVirtualPath(k);
			normalizedFiles.set(norm, v);
			originalChars += v.length;
		}

		const normEntry = normalizeVirtualPath(entryFile);
		const declsByFile = new Map<string, TopLevelDecl[]>();
		const declByKey = new Map<string, TopLevelDecl>(); // `${filePath}::${symbol}`
		const importResolutionMap = new Map<string, Map<string, { targetFile: string; targetSymbol: string }>>();
		let totalDeclCount = 0;

		for (const [filePath, code] of normalizedFiles.entries()) {
			const sf = ts.createSourceFile(filePath, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
			const fileDecls: TopLevelDecl[] = [];
			const fileImports = new Map<string, { targetFile: string; targetSymbol: string }>();

			for (const stmt of sf.statements) {
				const line = sf.getLineAndCharacterOfPosition(stmt.getStart(sf)).line + 1;
				const text = code.slice(stmt.getStart(sf), stmt.getEnd());

				if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
					const targetFile = resolveImportTarget(filePath, stmt.moduleSpecifier.text, normalizedFiles);
					if (targetFile && stmt.importClause) {
						if (stmt.importClause.name) {
							fileImports.set(stmt.importClause.name.text, { targetFile, targetSymbol: 'default' });
						}
						const named = stmt.importClause.namedBindings;
						if (named && ts.isNamedImports(named)) {
							for (const el of named.elements) {
								const local = el.name.text;
								const orig = el.propertyName ? el.propertyName.text : local;
								fileImports.set(local, { targetFile, targetSymbol: orig });
							}
						}
					}
					continue;
				}

				let symbol: string | undefined;
				let kind: SlicedDeclaration['kind'] = 'statement';
				if (ts.isFunctionDeclaration(stmt) && stmt.name) {
					symbol = stmt.name.text;
					kind = 'function';
				} else if (ts.isClassDeclaration(stmt) && stmt.name) {
					symbol = stmt.name.text;
					kind = 'class';
				} else if (ts.isInterfaceDeclaration(stmt)) {
					symbol = stmt.name.text;
					kind = 'interface';
				} else if (ts.isTypeAliasDeclaration(stmt)) {
					symbol = stmt.name.text;
					kind = 'type';
				} else if (ts.isEnumDeclaration(stmt)) {
					symbol = stmt.name.text;
					kind = 'enum';
				} else if (ts.isVariableStatement(stmt)) {
					const firstDecl = stmt.declarationList.declarations[0];
					if (firstDecl && ts.isIdentifier(firstDecl.name)) {
						symbol = firstDecl.name.text;
						kind = 'variable';
					}
				}

				if (symbol) {
					const decl: TopLevelDecl = {
						id: `${filePath}::${symbol}`,
						filePath,
						symbol,
						kind,
						line,
						code: text,
						node: stmt,
						referencedNames: collectReferencedNames(stmt)
					};
					fileDecls.push(decl);
					declByKey.set(decl.id, decl);
					// Support default export matching too
					const isDefault = ts.canHaveModifiers(stmt) && (ts.getModifiers(stmt)?.some(m => m.kind === ts.SyntaxKind.DefaultKeyword) ?? false);
					if (isDefault) {
						declByKey.set(`${filePath}::default`, decl);
					}
					totalDeclCount++;
				}
			}

			declsByFile.set(filePath, fileDecls);
			importResolutionMap.set(filePath, fileImports);
		}

		// Backward BFS over causal AST references across modules
		const visitedIds = new Set<string>();
		const queue: TopLevelDecl[] = [];

		const entryDecls = declsByFile.get(normEntry) ?? [];
		if (targetSymbol) {
			const match = declByKey.get(`${normEntry}::${targetSymbol}`);
			if (match) {
				visitedIds.add(match.id);
				queue.push(match);
			}
		} else {
			for (const decl of entryDecls) {
				visitedIds.add(decl.id);
				queue.push(decl);
			}
		}

		while (queue.length > 0) {
			const current = queue.shift()!;
			const fileImports = importResolutionMap.get(current.filePath);

			for (const refName of current.referencedNames) {
				// 1. Check same-file top-level declaration
				const sameFileDecl = declByKey.get(`${current.filePath}::${refName}`);
				if (sameFileDecl && !visitedIds.has(sameFileDecl.id)) {
					visitedIds.add(sameFileDecl.id);
					queue.push(sameFileDecl);
				}

				// 2. Check cross-file imported declaration
				const imported = fileImports?.get(refName);
				if (imported) {
					const targetDecl = declByKey.get(`${imported.targetFile}::${imported.targetSymbol}`);
					if (targetDecl && !visitedIds.has(targetDecl.id)) {
						visitedIds.add(targetDecl.id);
						queue.push(targetDecl);
					}
				}
			}
		}

		const includedDeclarations: SlicedDeclaration[] = [];
		const includedFileSet = new Set<string>();
		const slicedChunks: string[] = [];

		for (const decl of declByKey.values()) {
			if (!visitedIds.has(decl.id)) {
				continue;
			}
			// Avoid duplicate entry from ::default alias
			if (includedDeclarations.some(d => d.filePath === decl.filePath && d.symbol === decl.symbol && d.line === decl.line)) {
				continue;
			}
			includedFileSet.add(decl.filePath);
			includedDeclarations.push({
				filePath: decl.filePath,
				symbol: decl.symbol,
				kind: decl.kind,
				line: decl.line,
				code: decl.code
			});
			slicedChunks.push(`// [${decl.filePath}:${decl.line}] ${decl.symbol}\n${decl.code}`);
		}

		const slicedContext = slicedChunks.join('\n\n');
		const slicedChars = slicedContext.length;
		const estimatedOriginalTokens = Math.max(1, Math.ceil(originalChars / 4));
		const estimatedSlicedTokens = slicedChars === 0 ? 0 : Math.max(1, Math.ceil(slicedChars / 4));
		const tokenReductionPercent = originalChars > 0
			? Number((((estimatedOriginalTokens - estimatedSlicedTokens) / estimatedOriginalTokens) * 100).toFixed(1))
			: 0;

		return {
			entryFile: normEntry,
			targetSymbol,
			includedFiles: Array.from(includedFileSet).sort(),
			includedDeclarations,
			excludedDeclarationsCount: Math.max(0, totalDeclCount - includedDeclarations.length),
			originalChars,
			slicedChars,
			estimatedOriginalTokens,
			estimatedSlicedTokens,
			tokenReductionPercent,
			slicedContext
		};
	}
}
