// The Telolexic Method: Transitive Inverse-Recursive AST/CPG Audit Protocol (TAP-4.0)
// Computes backward reachability cones R^-(V_term) across scope-resolved definition-use & control-dependency edges.
// Supports fast-path single-file AST analysis as well as optional TypeScript Compiler API TypeChecker diagnostics.

import * as ts from 'typescript';

const RUNTIME_GLOBALS = new Set([
	'Array', 'Boolean', 'Date', 'Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'URIError', 'EvalError', 'AggregateError',
	'JSON', 'Math', 'Number', 'Object', 'Promise', 'RegExp', 'Set', 'String', 'Symbol',
	'Map', 'WeakMap', 'WeakSet', 'BigInt', 'Intl', 'Reflect', 'Proxy', 'Function',
	'Uint8Array', 'Int8Array', 'Uint16Array', 'Int32Array', 'Float32Array', 'Float64Array', 'ArrayBuffer', 'DataView', 'SharedArrayBuffer', 'Atomics',
	'console', 'globalThis', 'global', 'undefined', 'Infinity', 'NaN', 'window', 'document', 'navigator', 'performance', 'crypto',
	'process', 'Buffer', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate', 'queueMicrotask',
	'fetch', 'URL', 'URLSearchParams', 'AbortController', 'AbortSignal', 'TextEncoder', 'TextDecoder', 'structuredClone', 'atob', 'btoa',
	'Headers', 'Request', 'Response', 'FormData', 'Blob', 'File', 'ReadableStream', 'WritableStream', 'WebSocket', 'Event', 'CustomEvent', 'EventTarget',
	'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'encodeURIComponent', 'decodeURIComponent', 'encodeURI', 'decodeURI',
	'require', 'module', 'exports', '__dirname', '__filename', 'arguments', 'this', 'super'
]);
const MAX_CAUSAL_PATHS = 1_000;
const MAX_VERDICT_CACHE_SIZE = 128;

export interface ASTNode {
	kind: string;
	name?: string;
	line: number;
	column: number;
	text: string;
	children: ASTNode[];
	scope?: ScopeInfo;
}

export interface ScopeInfo {
	type: 'global' | 'function' | 'block' | 'class';
	start: number;
	end: number;
	parent?: ScopeInfo;
	ownerBinding?: VariableBinding;
	variables: Map<string, VariableBinding>;
	imports: Map<string, ImportBinding>;
	typeNames: Set<string>;
}

export interface VariableBinding {
	id?: string;
	name: string;
	kind: 'const' | 'let' | 'var' | 'function' | 'class' | 'parameter' | 'import' | 'enum' | 'catch';
	definedAt: { line: number; column: number };
	usedAt: { line: number; column: number }[];
	type?: string;
	isExported: boolean;
	isHoisted: boolean;
	isTypeOnly?: boolean;
	isIgnoredUnused?: boolean;
	isReachableFromTerminal?: boolean;
}

export interface ImportBinding {
	source: string;
	imported: string[];
	local: string[];
	line: number;
}

export interface CausalPath {
	from: VariableBinding;
	to: VariableBinding;
	chain: VariableBinding[];
	verified: boolean;
	reason?: string;
}

export interface TypeErrorReport {
	variable: string;
	expectedType: string;
	actualType: string;
	line: number;
	severity: 'error' | 'warning';
}

export interface CodeSuggestion {
	type: 'prune' | 'import' | 'type-fix' | 'optimize';
	description: string;
	line: number;
	fix?: string;
}

export interface TAPAuditOptions {
	useTypeChecker?: boolean;
	enableTransitiveCone?: boolean; // Set false for ablation baseline (local ref-count only)
}

export interface TAP3Verdict {
	protocol: string;
	verdict: 'Verified' | 'AnomalyFlagged' | 'PhysicsViolation' | 'TypeMismatch';
	timestamp: string;
	score: number; // 0-100 confidence
	details: string;
	causalPaths: CausalPath[];
	unresolvedDependencies: string[];
	deadCode: VariableBinding[];
	typeErrors: TypeErrorReport[];
	suggestions: CodeSuggestion[];
	reachabilityMetrics?: {
		terminalAnchors: number;
		totalBindings: number;
		backwardReachableCount: number;
		unreachableDeadSubgraphCount: number;
		maxConeDepth: number;
	};
}

/**
 * Advanced AST/CPG Telolexic Auditor using TypeScript compiler API (TAP-4.0)
 * Computes backward reachability cones R^-(V_term) across lexical scopes, def-use chains, and control dependencies.
 */
export class TelolexicAuditorAST {
	private sourceFile: ts.SourceFile;
	private readonly code: string;
	private readonly fileName: string;
	private readonly options: Required<TAPAuditOptions>;
	private readonly globalScope: ScopeInfo;
	private allScopes: ScopeInfo[] = [];
	private sortedScopes: ScopeInfo[] = []; // Sorted by (end - start) ascending for tightest-first lookup
	private nodeScopeMap = new Map<ts.Node, ScopeInfo>();
	private allBindings: VariableBinding[] = [];
	private bindingById = new Map<string, VariableBinding>();
	private incomingEdges = new Map<string, Set<string>>(); // targetBindingId -> Set<precursorBindingId>
	private terminalAnchors = new Set<string>(); // V_term bindingIds
	private nodeToTargetBindings = new Map<ts.Node, VariableBinding[]>();
	private causalPaths: CausalPath[] = [];
	private readonly causalPathKeys = new Set<string>();
	private unresolvedDependencies: Set<string> = new Set();
	private deadVariables: VariableBinding[] = [];
	private typeErrors: TypeErrorReport[] = [];
	private suggestions: CodeSuggestion[] = [];
	private backwardReachableCount = 0;
	private maxConeDepth = 0;

	private static verdictCache: Map<string, TAP3Verdict> = new Map();

	/**
	 * Content-cached audit entry point for sub-millisecond verification
	 */
	public static auditCached(code: string, fileName: string = 'code.ts', options?: TAPAuditOptions): TAP3Verdict {
		const optKey = `${Boolean(options?.useTypeChecker)}:${options?.enableTransitiveCone !== false}`;
		const cacheKey = `${fileName}:${optKey}:${code.length}:${code.slice(0, 64)}:${code.slice(-64)}`;
		const cached = TelolexicAuditorAST.verdictCache.get(cacheKey);
		if (cached && code.length < 100_000) {
			return cached;
		}
		const auditor = new TelolexicAuditorAST(code, fileName, options);
		const verdict = auditor.audit();
		if (TelolexicAuditorAST.verdictCache.size >= MAX_VERDICT_CACHE_SIZE) {
			const oldest = TelolexicAuditorAST.verdictCache.keys().next().value;
			if (oldest !== undefined) {
				TelolexicAuditorAST.verdictCache.delete(oldest);
			}
		}
		TelolexicAuditorAST.verdictCache.set(cacheKey, verdict);
		return verdict;
	}

	constructor(code: string, fileName: string = 'code.ts', options?: TAPAuditOptions) {
		this.code = code;
		this.fileName = fileName;
		this.options = {
			useTypeChecker: options?.useTypeChecker ?? false,
			enableTransitiveCone: options?.enableTransitiveCone ?? true
		};

		this.sourceFile = ts.createSourceFile(
			fileName,
			code,
			ts.ScriptTarget.Latest,
			true,
			fileName.endsWith('.tsx') || fileName.endsWith('.jsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
		);

		this.globalScope = {
			type: 'global',
			start: this.sourceFile.getStart(),
			end: this.sourceFile.getEnd(),
			variables: new Map(),
			imports: new Map(),
			typeNames: new Set()
		};

		this.allScopes.push(this.globalScope);
	}

	/**
	 * Performs a comprehensive AST/CPG audit with backward reachability cone traversal
	 */
	public audit(): TAP3Verdict {
		const timestamp = new Date().toISOString();

		try {
			this.resetAuditState();

			// Phase 1: Build hierarchical lexical scope tree & register all declarations
			this.buildScopeTree(this.sourceFile, this.globalScope);

			// Sort scopes by specificity ((end - start) ascending) for tightest enclosing scope resolution
			this.sortedScopes = [...this.allScopes].sort((a, b) => (a.end - a.start) - (b.end - b.start));

			// Phase 2: Resolve dependencies & construct CPG precursor edges (def-use + control dependencies)
			this.resolveDependencies();

			// Phase 3: Compute Vilomapatha Inverse Reachability Cone R^-(V_term) & flag dead subgraphs
			this.detectDeadCode();

			// Phase 4: Static AST + optional Compiler TypeChecker verification
			this.performTypeChecking();

			// Phase 5: Synthesize deterministic repair suggestions
			this.generateSuggestions();

			const verdict = this.determineVerdict();
			const score = this.calculateConfidenceScore();

			return {
				protocol: 'TAP-4.0',
				verdict,
				timestamp,
				score,
				details: this.generateDetailedReport(),
				causalPaths: this.causalPaths,
				unresolvedDependencies: Array.from(this.unresolvedDependencies),
				deadCode: this.deadVariables,
				typeErrors: this.typeErrors,
				suggestions: this.suggestions,
				reachabilityMetrics: {
					terminalAnchors: this.terminalAnchors.size,
					totalBindings: this.allBindings.length,
					backwardReachableCount: this.backwardReachableCount,
					unreachableDeadSubgraphCount: this.deadVariables.length,
					maxConeDepth: this.maxConeDepth
				}
			};
		} catch (error) {
			return {
				protocol: 'TAP-4.0',
				verdict: 'PhysicsViolation',
				timestamp,
				score: 0,
				details: `AST parsing failed: ${error instanceof Error ? error.message : String(error)}`,
				causalPaths: [],
				unresolvedDependencies: [],
				deadCode: [],
				typeErrors: [],
				suggestions: []
			};
		}
	}

	/**
	 * Fast-Fail Streaming Token Verification (TAP-4.0 Interceptor)
	 * Validates an emitted identifier on the fly against active scope and globals.
	 */
	public static verifyStreamingIdentifier(
		identifier: string,
		knownSymbols: Set<string> = new Set()
	): { isValid: boolean; reason?: string } {
		if (RUNTIME_GLOBALS.has(identifier) || knownSymbols.has(identifier)) {
			return { isValid: true };
		}
		if (/^(length|toString|valueOf|map|filter|forEach|reduce|push|pop|shift|unshift|slice|splice|includes|indexOf|catch|then|finally)$/.test(identifier)) {
			return { isValid: true };
		}
		return {
			isValid: false,
			reason: `PhysicsViolation: Streamed identifier '${identifier}' is ungrounded without precursor declaration.`
		};
	}

	private createBinding(
		name: string,
		kind: VariableBinding['kind'],
		node: ts.Node,
		scope: ScopeInfo,
		extra?: Partial<VariableBinding>
	): VariableBinding {
		const { line, character } = this.sourceFile.getLineAndCharacterOfPosition(node.getStart(this.sourceFile));
		const id = `${name}@${line}:${character}:${this.allBindings.length}`;
		const binding: VariableBinding = {
			id,
			name,
			kind,
			definedAt: { line, column: character },
			usedAt: [],
			isExported: false,
			isHoisted: kind === 'function',
			isIgnoredUnused: name.startsWith('_'),
			...extra
		};
		scope.variables.set(name, binding);
		this.allBindings.push(binding);
		this.bindingById.set(id, binding);
		if (!this.incomingEdges.has(id)) {
			this.incomingEdges.set(id, new Set());
		}
		if (binding.isExported) {
			this.terminalAnchors.add(id);
		}
		return binding;
	}

	private hasExportModifier(node: ts.Node): boolean {
		if (!ts.canHaveModifiers(node)) {
			return false;
		}
		const mods = ts.getModifiers(node);
		return Boolean(mods?.some(m => m.kind === ts.SyntaxKind.ExportKeyword || m.kind === ts.SyntaxKind.DeclareKeyword));
	}

	private extractBindingPatternNames(
		nameNode: ts.BindingName,
		kind: VariableBinding['kind'],
		scope: ScopeInfo,
		isExported: boolean,
		targetList: VariableBinding[],
		extra?: Partial<VariableBinding>
	): void {
		if (ts.isIdentifier(nameNode)) {
			const binding = this.createBinding(nameNode.text, kind, nameNode, scope, { isExported, ...extra });
			targetList.push(binding);
		} else if (ts.isObjectBindingPattern(nameNode)) {
			for (const el of nameNode.elements) {
				this.extractBindingPatternNames(el.name, kind, scope, isExported, targetList, extra);
			}
		} else if (ts.isArrayBindingPattern(nameNode)) {
			for (const el of nameNode.elements) {
				if (ts.isBindingElement(el)) {
					this.extractBindingPatternNames(el.name, kind, scope, isExported, targetList, extra);
				}
			}
		}
	}

	private registerParameters(
		parameters: ts.NodeArray<ts.ParameterDeclaration>,
		funcScope: ScopeInfo
	): void {
		for (const parameter of parameters) {
			const targets: VariableBinding[] = [];
			this.extractBindingPatternNames(parameter.name, 'parameter', funcScope, false, targets, {
				// Callback/interface parameters (e.g. (x, idx) => x) may legitimately go unused unless explicitly referenced
				isIgnoredUnused: true
			});
			this.nodeToTargetBindings.set(parameter, targets);
		}
	}

	/**
	 * Recursively builds a scope tree from the AST
	 */
	private buildScopeTree(node: ts.Node, parentScope: ScopeInfo): void {
		this.nodeScopeMap.set(node, parentScope);

		if (ts.isSourceFile(node)) {
			ts.forEachChild(node, child => this.buildScopeTree(child, parentScope));
			return;
		}

		// Record interface / type alias names so references in type annotations or typeof/generics are known
		if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) {
			parentScope.typeNames.add(node.name.text);
			return;
		}

		if (ts.isEnumDeclaration(node)) {
			const isExported = this.hasExportModifier(node);
			const b = this.createBinding(node.name.text, 'enum', node.name, parentScope, { isExported });
			this.nodeToTargetBindings.set(node, [b]);
			return;
		}

		if (ts.isBlock(node)) {
			const blockScope: ScopeInfo = {
				type: 'block',
				start: node.getStart(this.sourceFile),
				end: node.getEnd(),
				parent: parentScope,
				variables: new Map(),
				imports: new Map(),
				typeNames: new Set()
			};
			this.allScopes.push(blockScope);
			ts.forEachChild(node, child => this.buildScopeTree(child, blockScope));
			return;
		}

		if (ts.isForStatement(node) || ts.isForOfStatement(node) || ts.isForInStatement(node)) {
			const loopScope: ScopeInfo = {
				type: 'block',
				start: node.getStart(this.sourceFile),
				end: node.getEnd(),
				parent: parentScope,
				variables: new Map(),
				imports: new Map(),
				typeNames: new Set()
			};
			this.allScopes.push(loopScope);
			ts.forEachChild(node, child => this.buildScopeTree(child, loopScope));
			return;
		}

		if (ts.isCatchClause(node)) {
			const catchScope: ScopeInfo = {
				type: 'block',
				start: node.getStart(this.sourceFile),
				end: node.getEnd(),
				parent: parentScope,
				variables: new Map(),
				imports: new Map(),
				typeNames: new Set()
			};
			this.allScopes.push(catchScope);
			if (node.variableDeclaration) {
				const targets: VariableBinding[] = [];
				this.extractBindingPatternNames(node.variableDeclaration.name, 'catch', catchScope, false, targets, {
					isIgnoredUnused: true
				});
				this.nodeToTargetBindings.set(node.variableDeclaration, targets);
			}
			this.buildScopeTree(node.block, catchScope);
			return;
		}

		if (ts.isVariableDeclaration(node)) {
			this.handleVariableDeclaration(node, parentScope);
		} else if (ts.isFunctionDeclaration(node)) {
			this.handleFunctionDeclaration(node, parentScope);
			return;
		} else if (ts.isFunctionExpression(node) || ts.isArrowFunction(node)) {
			this.handleFunctionLikeExpression(node, parentScope);
			return;
		} else if (ts.isMethodDeclaration(node) || ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node) || ts.isConstructorDeclaration(node)) {
			this.handleMethodLike(node, parentScope);
			return;
		} else if (ts.isClassDeclaration(node)) {
			this.handleClassDeclaration(node, parentScope);
			return;
		} else if (ts.isImportDeclaration(node)) {
			this.handleImportDeclaration(node, parentScope);
			return;
		}

		ts.forEachChild(node, child => this.buildScopeTree(child, parentScope));
	}

	private handleVariableDeclaration(node: ts.VariableDeclaration, scope: ScopeInfo): void {
		const list = ts.isVariableDeclarationList(node.parent) ? node.parent : undefined;
		const stmt = list && ts.isVariableStatement(list.parent) ? list.parent : undefined;
		const isExported = Boolean(stmt && this.hasExportModifier(stmt));
		const kind = list ? this.getVariableKind(list) : 'const';

		const targets: VariableBinding[] = [];
		this.extractBindingPatternNames(node.name, kind, scope, isExported, targets);
		this.nodeToTargetBindings.set(node, targets);

		// If initializer is a function expression/arrow function, link its function scope owner to the variable binding
		if (node.initializer && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer)) && targets.length === 1) {
			(node.initializer as any).__assignedBinding = targets[0];
		}
	}

	private handleFunctionDeclaration(node: ts.FunctionDeclaration, scope: ScopeInfo): void {
		const name = node.name?.getText(this.sourceFile) || `anonymous_${node.getStart(this.sourceFile)}`;
		const isExported = this.hasExportModifier(node);
		const binding = this.createBinding(name, 'function', node.name ?? node, scope, { isExported });
		this.nodeToTargetBindings.set(node, [binding]);

		const funcScope: ScopeInfo = {
			type: 'function',
			start: node.getStart(this.sourceFile),
			end: node.getEnd(),
			parent: scope,
			ownerBinding: binding,
			variables: new Map(),
			imports: new Map(),
			typeNames: new Set()
		};
		this.allScopes.push(funcScope);
		this.registerParameters(node.parameters, funcScope);

		if (node.body) {
			this.buildScopeTree(node.body, funcScope);
		}
	}

	private handleFunctionLikeExpression(node: ts.FunctionExpression | ts.ArrowFunction, parentScope: ScopeInfo): void {
		const assignedBinding = (node as any).__assignedBinding as VariableBinding | undefined;
		const funcScope: ScopeInfo = {
			type: 'function',
			start: node.getStart(this.sourceFile),
			end: node.getEnd(),
			parent: parentScope,
			ownerBinding: assignedBinding ?? this.findOwnerBinding(parentScope),
			variables: new Map(),
			imports: new Map(),
			typeNames: new Set()
		};
		this.allScopes.push(funcScope);

		if (ts.isFunctionExpression(node) && node.name) {
			this.createBinding(node.name.text, 'function', node.name, funcScope, { isIgnoredUnused: true });
		}

		this.registerParameters(node.parameters, funcScope);
		this.buildScopeTree(node.body, funcScope);
	}

	private handleMethodLike(
		node: ts.MethodDeclaration | ts.GetAccessorDeclaration | ts.SetAccessorDeclaration | ts.ConstructorDeclaration,
		classScope: ScopeInfo
	): void {
		const methodScope: ScopeInfo = {
			type: 'function',
			start: node.getStart(this.sourceFile),
			end: node.getEnd(),
			parent: classScope,
			ownerBinding: classScope.ownerBinding,
			variables: new Map(),
			imports: new Map(),
			typeNames: new Set()
		};
		this.allScopes.push(methodScope);
		this.registerParameters(node.parameters, methodScope);
		if (node.body) {
			this.buildScopeTree(node.body, methodScope);
		}
	}

	private handleClassDeclaration(node: ts.ClassDeclaration, scope: ScopeInfo): void {
		const name = node.name?.getText(this.sourceFile) || `anonymous_class_${node.getStart(this.sourceFile)}`;
		const isExported = this.hasExportModifier(node);
		const binding = this.createBinding(name, 'class', node.name ?? node, scope, { isExported });
		this.nodeToTargetBindings.set(node, [binding]);

		const classScope: ScopeInfo = {
			type: 'class',
			start: node.getStart(this.sourceFile),
			end: node.getEnd(),
			parent: scope,
			ownerBinding: binding,
			variables: new Map(),
			imports: new Map(),
			typeNames: new Set()
		};
		this.allScopes.push(classScope);

		ts.forEachChild(node, child => this.buildScopeTree(child, classScope));
	}

	private handleImportDeclaration(node: ts.ImportDeclaration, scope: ScopeInfo): void {
		const source = ts.isStringLiteral(node.moduleSpecifier) ? node.moduleSpecifier.text : node.moduleSpecifier.getText(this.sourceFile);
		const { line } = this.sourceFile.getLineAndCharacterOfPosition(node.getStart(this.sourceFile));
		const isTypeOnlyClause = Boolean(node.importClause?.isTypeOnly);

		const imported: string[] = [];
		const local: string[] = [];

		if (node.importClause) {
			if (node.importClause.name) {
				const defName = node.importClause.name.text;
				imported.push('default');
				local.push(defName);
				this.createBinding(defName, 'import', node.importClause.name, scope, { isTypeOnly: isTypeOnlyClause });
			}

			const namedBindings = node.importClause.namedBindings;
			if (namedBindings && ts.isNamedImports(namedBindings)) {
				for (const element of namedBindings.elements) {
					const name = element.name.text;
					imported.push(element.propertyName?.text || name);
					local.push(name);
					this.createBinding(name, 'import', element.name, scope, {
						isTypeOnly: isTypeOnlyClause || element.isTypeOnly
					});
				}
			} else if (namedBindings && ts.isNamespaceImport(namedBindings)) {
				const nsName = namedBindings.name.text;
				imported.push('*');
				local.push(nsName);
				this.createBinding(nsName, 'import', namedBindings.name, scope, { isTypeOnly: isTypeOnlyClause });
			}
		}

		scope.imports.set(source, { source, imported, local, line });
	}

	private getVariableKind(node: ts.VariableDeclarationList): 'const' | 'let' | 'var' {
		if (node.flags & ts.NodeFlags.Const) return 'const';
		if (node.flags & ts.NodeFlags.Let) return 'let';
		return 'var';
	}

	/**
	 * Determines causal target bindings that a reference identifier flows into (def-use, return/export, side-effect, control)
	 */
	private addPrecursorEdgesForReference(refNode: ts.Identifier, precursor: VariableBinding, scope: ScopeInfo): void {
		const precursorId = precursor.id!;
		let current: ts.Node | undefined = refNode.parent;
		let reachedFunctionBoundary = false;

		while (current && !ts.isSourceFile(current)) {
			// 1. Heritage extends clause: `class Derived extends Base {}` -> `Base` feeds `Derived`
			if (ts.isHeritageClause(current) && current.token === ts.SyntaxKind.ExtendsKeyword && ts.isClassDeclaration(current.parent)) {
				const derivedTargets = this.nodeToTargetBindings.get(current.parent);
				if (derivedTargets) {
					for (const target of derivedTargets) {
						if (target.id && target.id !== precursorId) {
							this.incomingEdges.get(target.id)!.add(precursorId);
							this.recordCausalPath(precursor, target);
						}
					}
					return;
				}
			}

			// 2. Export statements: export default foo / export { a, b }
			if (ts.isExportAssignment(current) || ts.isExportSpecifier(current)) {
				this.terminalAnchors.add(precursorId);
				return;
			}

			// 2. Variable declaration initializer: const target = ...precursor...
			if (ts.isVariableDeclaration(current)) {
				const targets = this.nodeToTargetBindings.get(current);
				if (targets && targets.length > 0) {
					for (const target of targets) {
						if (target.id && target.id !== precursorId) {
							this.incomingEdges.get(target.id)!.add(precursorId);
							this.recordCausalPath(precursor, target);
						}
					}
					return;
				}
			}

			// 3. Binary assignment (x = expr or obj.prop = expr)
			if (ts.isBinaryExpression(current) && this.isAssignmentOperator(current.operatorToken.kind)) {
				const lhsRoot = this.extractLeftRootIdentifier(current.left);
				if (lhsRoot) {
					const lhsScope = this.findScopeForPosition(lhsRoot.getStart(this.sourceFile));
					const lhsBinding = lhsScope ? this.resolveIdentifier(lhsRoot.text, lhsScope) : undefined;
					if (lhsBinding?.id && lhsBinding.id !== precursorId) {
						this.incomingEdges.get(lhsBinding.id)!.add(precursorId);
						this.recordCausalPath(precursor, lhsBinding);
					} else if (lhsRoot.text === 'module' || lhsRoot.text === 'exports') {
						this.terminalAnchors.add(precursorId);
					}
					if (!lhsBinding && RUNTIME_GLOBALS.has(lhsRoot.text)) {
						this.terminalAnchors.add(precursorId);
					}
				}
			}

			// 4. Return / Throw / Concise Arrow return: flows to enclosing function owner (or terminal if top-level)
			if (ts.isReturnStatement(current) || ts.isThrowStatement(current) || (ts.isArrowFunction(current) && !ts.isBlock(current.body))) {
				const owner = this.findOwnerBinding(scope);
				if (owner?.id && owner.id !== precursorId) {
					this.incomingEdges.get(owner.id)!.add(precursorId);
					this.recordCausalPath(precursor, owner);
				} else {
					this.terminalAnchors.add(precursorId);
				}
				return;
			}

			// 5. Call expression: console.log(x), arr.push(x), helper(x)
			if (ts.isCallExpression(current)) {
				const calleeRoot = this.extractLeftRootIdentifier(current.expression);
				if (calleeRoot) {
					const calleeScope = this.findScopeForPosition(calleeRoot.getStart(this.sourceFile));
					const calleeBinding = calleeScope ? this.resolveIdentifier(calleeRoot.text, calleeScope) : undefined;
					if (calleeBinding?.id) {
						// Method/mutating call (e.g., arr.push(val))
						if (calleeBinding.id !== precursorId && ts.isPropertyAccessExpression(current.expression)) {
							this.incomingEdges.get(calleeBinding.id)!.add(precursorId);
							this.recordCausalPath(precursor, calleeBinding);
						}
						// Calling a callback parameter or an imported external module function causes external side effects
						if (calleeBinding.kind === 'parameter' || calleeBinding.kind === 'import') {
							const owner = this.findOwnerBinding(scope);
							if (owner?.id && owner.id !== precursorId) {
								this.incomingEdges.get(owner.id)!.add(precursorId);
								this.recordCausalPath(precursor, owner);
								// Imported function itself is reachable from owner
								if (calleeBinding.id !== owner.id) {
									this.incomingEdges.get(owner.id)!.add(calleeBinding.id);
									this.recordCausalPath(calleeBinding, owner);
								}
							} else {
								this.terminalAnchors.add(precursorId);
								this.terminalAnchors.add(calleeBinding.id);
							}
							return;
						}
					} else if (RUNTIME_GLOBALS.has(calleeRoot.text)) {
						// External global side effect (console.log, expect, fetch, assert, process)
						const owner = this.findOwnerBinding(scope);
						if (owner?.id && owner.id !== precursorId) {
							this.incomingEdges.get(owner.id)!.add(precursorId);
							this.recordCausalPath(precursor, owner);
						} else {
							this.terminalAnchors.add(precursorId);
						}
						return;
					}
				}
			}

			// 6. Control-flow & Loop Data/Control Dependencies (CDG/DDG):
			//    a) `for (const x of iter)` / `for (const k in obj)`: iterable/object expression feeds loop variable bindings + any mutated targets
			if (
				(ts.isForOfStatement(current) || ts.isForInStatement(current)) &&
				refNode.getStart(this.sourceFile) >= current.expression.getStart(this.sourceFile) &&
				refNode.getEnd() <= current.expression.getEnd()
			) {
				if (ts.isVariableDeclarationList(current.initializer)) {
					for (const decl of current.initializer.declarations) {
						const loopTargets = this.nodeToTargetBindings.get(decl);
						if (loopTargets) {
							for (const lt of loopTargets) {
								if (lt.id && lt.id !== precursorId) {
									this.incomingEdges.get(lt.id)!.add(precursorId);
									this.recordCausalPath(precursor, lt);
								}
							}
						}
					}
				}
				for (const mutTarget of this.collectMutatedBindingsInSubtree(current.statement)) {
					if (mutTarget.id && mutTarget.id !== precursorId) {
						this.incomingEdges.get(mutTarget.id)!.add(precursorId);
						this.recordCausalPath(precursor, mutTarget);
					}
				}
				if (this.subtreeHasTerminalEffect(current)) {
					const owner = this.findOwnerBinding(scope);
					if (owner?.id && owner.id !== precursorId) {
						this.incomingEdges.get(owner.id)!.add(precursorId);
						this.recordCausalPath(precursor, owner);
					} else {
						this.terminalAnchors.add(precursorId);
					}
				}
				return;
			}

			//    b) `if (cond)` / `while (cond)` / `switch (expr)`: condition expression feeds mutated targets & terminal effects in branch
			if (
				(ts.isIfStatement(current) || ts.isWhileStatement(current) || ts.isSwitchStatement(current)) &&
				refNode.getStart(this.sourceFile) >= current.expression.getStart(this.sourceFile) &&
				refNode.getEnd() <= current.expression.getEnd()
			) {
				const bodyTargets = ts.isIfStatement(current)
					? [
						...this.collectMutatedBindingsInSubtree(current.thenStatement),
						...(current.elseStatement ? this.collectMutatedBindingsInSubtree(current.elseStatement) : [])
					]
					: this.collectMutatedBindingsInSubtree(current);
				for (const mutTarget of bodyTargets) {
					if (mutTarget.id && mutTarget.id !== precursorId) {
						this.incomingEdges.get(mutTarget.id)!.add(precursorId);
						this.recordCausalPath(precursor, mutTarget);
					}
				}
				if (this.subtreeHasTerminalEffect(current)) {
					const owner = this.findOwnerBinding(scope);
					if (owner?.id && owner.id !== precursorId) {
						this.incomingEdges.get(owner.id)!.add(precursorId);
						this.recordCausalPath(precursor, owner);
					} else {
						this.terminalAnchors.add(precursorId);
					}
				}
				if (bodyTargets.length > 0 || this.subtreeHasTerminalEffect(current)) {
					return;
				}
			}

			//    c) `for (init; cond; incr)` condition expression
			if (
				ts.isForStatement(current) &&
				current.condition &&
				refNode.getStart(this.sourceFile) >= current.condition.getStart(this.sourceFile) &&
				refNode.getEnd() <= current.condition.getEnd()
			) {
				for (const mutTarget of this.collectMutatedBindingsInSubtree(current.statement)) {
					if (mutTarget.id && mutTarget.id !== precursorId) {
						this.incomingEdges.get(mutTarget.id)!.add(precursorId);
						this.recordCausalPath(precursor, mutTarget);
					}
				}
				if (this.subtreeHasTerminalEffect(current)) {
					const owner = this.findOwnerBinding(scope);
					if (owner?.id && owner.id !== precursorId) {
						this.incomingEdges.get(owner.id)!.add(precursorId);
						this.recordCausalPath(precursor, owner);
					} else {
						this.terminalAnchors.add(precursorId);
					}
				}
				return;
			}

			// 7. Function boundary reached without earlier return/assignment target
			if (ts.isFunctionDeclaration(current) || ts.isClassDeclaration(current)) {
				reachedFunctionBoundary = true;
				break;
			}

			current = current.parent;
		}

		// Top-level standalone expression statements (e.g., main(); or importedFn(x); or JSX) act as terminal entrypoints
		if (!reachedFunctionBoundary && ts.isSourceFile(current || this.sourceFile)) {
			const topStmt = this.findTopLevelStatement(refNode);
			if (topStmt && ts.isExpressionStatement(topStmt)) {
				this.terminalAnchors.add(precursorId);
			}
		}
	}

	private findTopLevelStatement(node: ts.Node): ts.Statement | undefined {
		let cur: ts.Node | undefined = node;
		while (cur && cur.parent && !ts.isSourceFile(cur.parent)) {
			cur = cur.parent;
		}
		return cur && ts.isStatement(cur) ? cur : undefined;
	}

	private collectMutatedBindingsInSubtree(node: ts.Node): VariableBinding[] {
		const result: VariableBinding[] = [];
		const seenIds = new Set<string>();
		const visit = (n: ts.Node) => {
			if (ts.isBinaryExpression(n) && this.isAssignmentOperator(n.operatorToken.kind)) {
				const root = this.extractLeftRootIdentifier(n.left);
				if (root) {
					const sc = this.findScopeForPosition(root.getStart(this.sourceFile));
					const b = sc ? this.resolveIdentifier(root.text, sc) : undefined;
					if (b?.id && !seenIds.has(b.id)) {
						seenIds.add(b.id);
						result.push(b);
					}
				}
			} else if (ts.isPostfixUnaryExpression(n) || (ts.isPrefixUnaryExpression(n) && (n.operator === ts.SyntaxKind.PlusPlusToken || n.operator === ts.SyntaxKind.MinusMinusToken))) {
				const root = ts.isIdentifier(n.operand) ? n.operand : undefined;
				if (root) {
					const sc = this.findScopeForPosition(root.getStart(this.sourceFile));
					const b = sc ? this.resolveIdentifier(root.text, sc) : undefined;
					if (b?.id && !seenIds.has(b.id)) {
						seenIds.add(b.id);
						result.push(b);
					}
				}
			}
			ts.forEachChild(n, visit);
		};
		visit(node);
		return result;
	}

	private subtreeHasTerminalEffect(node: ts.Node): boolean {
		let found = false;
		const visit = (n: ts.Node) => {
			if (found) return;
			if (ts.isReturnStatement(n) || ts.isThrowStatement(n) || ts.isCallExpression(n)) {
				found = true;
				return;
			}
			ts.forEachChild(n, visit);
		};
		visit(node);
		return found;
	}

	private isAssignmentOperator(kind: ts.SyntaxKind): boolean {
		return kind === ts.SyntaxKind.EqualsToken ||
			kind === ts.SyntaxKind.PlusEqualsToken ||
			kind === ts.SyntaxKind.MinusEqualsToken ||
			kind === ts.SyntaxKind.AsteriskEqualsToken ||
			kind === ts.SyntaxKind.SlashEqualsToken;
	}

	private extractLeftRootIdentifier(expr: ts.Expression): ts.Identifier | undefined {
		let cur: ts.Expression = expr;
		while (ts.isPropertyAccessExpression(cur) || ts.isElementAccessExpression(cur)) {
			cur = cur.expression;
		}
		return ts.isIdentifier(cur) ? cur : undefined;
	}

	/**
	 * Resolves dependencies and builds CPG causal precursor edges
	 */
	private resolveDependencies(): void {
		const identifierVisitor = (node: ts.Node) => {
			if (ts.isIdentifier(node) && !this.isSyntaxNonReference(node)) {
				const name = node.text;
				const pos = node.getStart(this.sourceFile);
				const scope = this.findScopeForPosition(pos) || this.globalScope;

				if (!this.isInTypePosition(node)) {
					if (!RUNTIME_GLOBALS.has(name) && !this.isKnownTypeName(name, scope)) {
						const { line, character } = this.sourceFile.getLineAndCharacterOfPosition(pos);
						const binding = this.resolveIdentifier(name, scope);
						if (binding) {
							binding.usedAt.push({ line, column: character });
							this.buildCausalPath(binding, scope);
							this.addPrecursorEdgesForReference(node, binding, scope);
						} else {
							this.unresolvedDependencies.add(name);
						}
					}
				} else {
					const binding = this.resolveIdentifier(name, scope);
					if (binding && binding.kind === 'import') {
						const { line, character } = this.sourceFile.getLineAndCharacterOfPosition(pos);
						binding.usedAt.push({ line, column: character });
						binding.isTypeOnly = true;
						const owner = this.findOwnerBinding(scope);
						if (owner?.id && binding.id && owner.id !== binding.id) {
							this.incomingEdges.get(owner.id)!.add(binding.id);
							this.recordCausalPath(binding, owner);
						}
					}
				}
			}
			ts.forEachChild(node, identifierVisitor);
		};

		identifierVisitor(this.sourceFile);
	}

	private isKnownTypeName(name: string, scope: ScopeInfo): boolean {
		let cur: ScopeInfo | undefined = scope;
		while (cur) {
			if (cur.typeNames.has(name)) {
				return true;
			}
			cur = cur.parent;
		}
		return false;
	}

	/**
	 * Tightest enclosing scope lookup
	 */
	private findScopeForPosition(pos: number): ScopeInfo | undefined {
		const len = this.sortedScopes.length;
		for (let i = 0; i < len; i++) {
			const s = this.sortedScopes[i];
			if (s.start <= pos && pos <= s.end) {
				return s;
			}
		}
		return this.globalScope;
	}

	private isSyntaxNonReference(node: ts.Identifier): boolean {
		const parent = node.parent;
		if (!parent) return true;

		if ((ts.isVariableDeclaration(parent) || ts.isParameter(parent) || ts.isFunctionDeclaration(parent) ||
			ts.isFunctionExpression(parent) || ts.isClassDeclaration(parent) || ts.isInterfaceDeclaration(parent) ||
			ts.isTypeAliasDeclaration(parent) || ts.isEnumDeclaration(parent) || ts.isTypeParameterDeclaration(parent)) &&
			parent.name === node) {
			return true;
		}

		// Method / property declaration names & enum member names
		if ((ts.isMethodDeclaration(parent) || ts.isPropertyDeclaration(parent) || ts.isPropertySignature(parent) ||
			ts.isMethodSignature(parent) || ts.isGetAccessorDeclaration(parent) || ts.isSetAccessorDeclaration(parent) ||
			ts.isEnumMember(parent)) && parent.name === node) {
			return true;
		}

		// Object destructuring property key: const { propKey: localVar } = obj -> 'propKey' is a key name
		if (ts.isBindingElement(parent)) {
			if (parent.propertyName === node || parent.name === node) {
				return true;
			}
		}

		if (ts.isImportSpecifier(parent) || ts.isImportClause(parent) || ts.isNamespaceImport(parent)) {
			return true;
		}
		if (ts.isExportSpecifier(parent)) {
			// Re-exports `export { x } from './mod'` reference external module exports, not local bindings
			if (ts.isNamedExports(parent.parent) && ts.isExportDeclaration(parent.parent.parent) && parent.parent.parent.moduleSpecifier) {
				return true;
			}
			// In `export { local as alias }`, propertyName is the local identifier; in `export { local }`, name is.
			return !(parent.propertyName ? parent.propertyName === node : parent.name === node);
		}
		if (ts.isPropertyAccessExpression(parent) && parent.name === node) {
			return true;
		}
		if (ts.isPropertyAssignment(parent) && parent.name === node) {
			return true;
		}
		if ((ts.isLabeledStatement(parent) || ts.isBreakStatement(parent) || ts.isContinueStatement(parent)) && parent.label === node) {
			return true;
		}

		return false;
	}

	private isInTypePosition(node: ts.Node): boolean {
		for (let current: ts.Node | undefined = node.parent; current; current = current.parent) {
			// `typeof x` in a type position references runtime value `x`
			if (ts.isTypeQueryNode(current)) {
				return false;
			}
			// `class Derived extends Base {}` expression in HeritageClause is a runtime value reference
			if (ts.isExpressionWithTypeArguments(current) && ts.isHeritageClause(current.parent)) {
				if (current.parent.token === ts.SyntaxKind.ExtendsKeyword && ts.isClassDeclaration(current.parent.parent)) {
					// If inside the expression itself (not its typeArguments), it's runtime!
					return false;
				}
				return true;
			}
			if (ts.isTypeNode(current) || ts.isTypeParameterDeclaration(current) || ts.isHeritageClause(current)) {
				if (ts.isHeritageClause(current) && current.token === ts.SyntaxKind.ExtendsKeyword && ts.isClassDeclaration(current.parent)) {
					return false;
				}
				return true;
			}
			if (ts.isExpression(current) || ts.isStatement(current)) {
				return false;
			}
		}
		return false;
	}

	private resetAuditState(): void {
		this.globalScope.variables.clear();
		this.globalScope.imports.clear();
		this.globalScope.typeNames.clear();
		this.allScopes = [this.globalScope];
		this.sortedScopes = [];
		this.nodeScopeMap.clear();
		this.allBindings = [];
		this.bindingById.clear();
		this.incomingEdges.clear();
		this.terminalAnchors.clear();
		this.nodeToTargetBindings.clear();
		this.causalPaths = [];
		this.causalPathKeys.clear();
		this.unresolvedDependencies.clear();
		this.deadVariables = [];
		this.typeErrors = [];
		this.suggestions = [];
		this.backwardReachableCount = 0;
		this.maxConeDepth = 0;
	}

	private resolveIdentifier(name: string, scope: ScopeInfo): VariableBinding | undefined {
		let current: ScopeInfo | undefined = scope;
		while (current) {
			if (current.variables.has(name)) {
				return current.variables.get(name);
			}
			current = current.parent;
		}
		return undefined;
	}

	private findOwnerBinding(scope: ScopeInfo): VariableBinding | undefined {
		let current: ScopeInfo | undefined = scope;
		while (current) {
			if (current.ownerBinding) {
				return current.ownerBinding;
			}
			current = current.parent;
		}
		return undefined;
	}

	private buildCausalPath(binding: VariableBinding, scope: ScopeInfo): void {
		const owner = this.findOwnerBinding(scope) ?? binding;
		this.recordCausalPath(binding, owner);
	}

	private recordCausalPath(from: VariableBinding, to: VariableBinding): void {
		if (this.causalPaths.length >= MAX_CAUSAL_PATHS) {
			return;
		}
		const pathKey = `${from.id}->${to.id}`;
		if (this.causalPathKeys.has(pathKey)) {
			return;
		}
		this.causalPathKeys.add(pathKey);
		this.causalPaths.push({
			from,
			to,
			chain: from === to ? [from] : [from, to],
			verified: true
		});
	}

	/**
	 * Computes the Vilomapatha Inverse-Recursive Reachability Cone R^-(V_term)
	 * and classifies unreachable declarations (including transitive dead subgraphs) as ExigenesisAnomaly.
	 */
	private detectDeadCode(): void {
		if (!this.options.enableTransitiveCone) {
			// Ablation baseline mode: local reference count only (misses transitive dead subgraphs a -> b)
			for (const binding of this.allBindings) {
				if (binding.usedAt.length === 0 && !binding.isExported && !binding.isTypeOnly && !binding.isIgnoredUnused && binding.name !== 'main') {
					this.deadVariables.push(binding);
					this.suggestions.push({
						type: 'prune',
						description: `Variable '${binding.name}' is declared but never used (Local Exigenesis)`,
						line: binding.definedAt.line
					});
				}
			}
			return;
		}

		// If module has no explicit exports and no top-level script calls, seed top-level function/class declarations
		// as library entrypoints (preserving full backward dead-subgraph detection inside their bodies!)
		if (this.terminalAnchors.size === 0) {
			for (const binding of this.globalScope.variables.values()) {
				if ((binding.kind === 'function' || binding.kind === 'class' || binding.kind === 'enum') && binding.id) {
					this.terminalAnchors.add(binding.id);
				}
			}
		}

		// Inverse-Recursive BFS from all V_term anchors across incomingEdges (precursor closures)
		const visited = new Set<string>();
		const depthMap = new Map<string, number>();
		const queue: string[] = [];

		for (const anchorId of this.terminalAnchors) {
			if (!visited.has(anchorId)) {
				visited.add(anchorId);
				depthMap.set(anchorId, 0);
				queue.push(anchorId);
			}
		}

		let head = 0;
		let maxDepth = 0;
		while (head < queue.length) {
			const curr = queue[head++];
			const currDepth = depthMap.get(curr) ?? 0;
			if (currDepth > maxDepth) {
				maxDepth = currDepth;
			}
			const precursors = this.incomingEdges.get(curr);
			if (precursors) {
				for (const prevId of precursors) {
					if (!visited.has(prevId)) {
						visited.add(prevId);
						depthMap.set(prevId, currDepth + 1);
						queue.push(prevId);
					}
				}
			}
		}

		this.backwardReachableCount = visited.size;
		this.maxConeDepth = maxDepth;

		for (const binding of this.allBindings) {
			const id = binding.id;
			const inCone = Boolean(id && visited.has(id));
			binding.isReachableFromTerminal = inCone;

			if (binding.isExported || binding.isTypeOnly || binding.isIgnoredUnused || binding.name === 'main') {
				continue;
			}

			// Flag if never used OR not transitively reachable from any terminal anchor V_term!
			if (!inCone) {
				const reason = binding.usedAt.length > 0
					? `Declaration '${binding.name}' feeds only unreachable dead subgraph (not in backward cone R^-(V_term))`
					: `Declaration '${binding.name}' is never used (Exigenesis)`;
				this.deadVariables.push(binding);
				this.suggestions.push({
					type: 'prune',
					description: reason,
					line: binding.definedAt.line
				});
			}
		}
	}

	/**
	 * Performs static AST type checking and optional full TypeScript Compiler API TypeChecker diagnostics
	 */
	private performTypeChecking(): void {
		const recordedLines = new Set<string>();

		// Fast-path AST literal & return-type mismatch checks
		const checkVisitor = (node: ts.Node) => {
			if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.type && node.initializer) {
				const declaredType = node.type.getText(this.sourceFile).trim();
				const actualType = this.inferInitializerLiteralType(node.initializer);
				if (actualType && this.isIncompatiblePrimitiveType(declaredType, actualType)) {
					const { line } = this.sourceFile.getLineAndCharacterOfPosition(node.getStart(this.sourceFile));
					const varName = node.name.text;
					const key = `${varName}:${line}`;
					if (!recordedLines.has(key)) {
						recordedLines.add(key);
						this.typeErrors.push({
							variable: varName,
							expectedType: declaredType,
							actualType,
							line,
							severity: 'error'
						});
						this.suggestions.push({
							type: 'type-fix',
							description: `Type mismatch on '${varName}': expected '${declaredType}' but initialized with '${actualType}'`,
							line
						});
					}
				}
			}

			// Check explicit return statements in typed functions for primitive mismatch
			if (ts.isReturnStatement(node) && node.expression) {
				const actualReturnType = this.inferInitializerLiteralType(node.expression);
				if (actualReturnType) {
					const enclosingFn = this.findEnclosingFunctionWithReturnType(node);
					if (enclosingFn?.type) {
						const expectedReturn = enclosingFn.type.getText(this.sourceFile).trim();
						if (this.isIncompatiblePrimitiveType(expectedReturn, actualReturnType)) {
							const { line } = this.sourceFile.getLineAndCharacterOfPosition(node.getStart(this.sourceFile));
							const fnName = (enclosingFn as any).name?.getText(this.sourceFile) || 'return';
							const key = `${fnName}:${line}`;
							if (!recordedLines.has(key)) {
								recordedLines.add(key);
								this.typeErrors.push({
									variable: fnName,
									expectedType: expectedReturn,
									actualType: actualReturnType,
									line,
									severity: 'error'
								});
								this.suggestions.push({
									type: 'type-fix',
									description: `Return type mismatch in '${fnName}': expected '${expectedReturn}' but returned '${actualReturnType}'`,
									line
								});
							}
						}
					}
				}
			}

			ts.forEachChild(node, checkVisitor);
		};
		checkVisitor(this.sourceFile);

		// Optional full TypeScript Compiler API TypeChecker diagnostics
		if (this.options.useTypeChecker) {
			this.runCompilerTypeChecker(recordedLines);
		}
	}

	private findEnclosingFunctionWithReturnType(node: ts.Node): ts.SignatureDeclaration | undefined {
		let cur: ts.Node | undefined = node.parent;
		while (cur) {
			if (ts.isFunctionDeclaration(cur) || ts.isFunctionExpression(cur) || ts.isArrowFunction(cur) || ts.isMethodDeclaration(cur)) {
				return cur;
			}
			cur = cur.parent;
		}
		return undefined;
	}

	private runCompilerTypeChecker(recordedLines: Set<string>): void {
		const compilerOptions: ts.CompilerOptions = {
			noEmit: true,
			strict: true,
			noLib: true,
			target: ts.ScriptTarget.ES2022,
			module: ts.ModuleKind.ESNext
		};
		const stubLibContent = [
			'declare var console: { log(...a: any[]): void; error(...a: any[]): void; warn(...a: any[]): void; };',
			'interface Array<T> { length: number; map<U>(fn: (v: T, i: number) => U): U[]; filter(fn: (v: T) => boolean): T[]; reduce<U>(fn: (acc: U, v: T) => U, init: U): U; push(...items: T[]): number; }',
			'interface String { length: number; trim(): string; split(sep: string): string[]; slice(s?: number, e?: number): string; includes(s: string): boolean; }',
			'interface Number { toFixed(n?: number): string; }',
			'interface Promise<T> { then<U>(fn: (v: T) => U): Promise<U>; catch(fn: (e: any) => any): Promise<T>; }',
			'declare var Promise: { resolve<T>(v: T): Promise<T>; all<T>(p: Promise<T>[]): Promise<T[]>; };',
			'declare var Math: { max(...v: number[]): number; min(...v: number[]): number; round(x: number): number; floor(x: number): number; };',
			'declare var JSON: { stringify(v: any): string; parse(s: string): any; };',
			'declare class Error { constructor(msg?: string); message: string; }',
			'declare class Map<K, V> { get(k: K): V | undefined; set(k: K, v: V): this; has(k: K): boolean; size: number; }',
			'declare class Set<T> { add(v: T): this; has(v: T): boolean; size: number; }'
		].join('\n');

		const virtualFiles = new Map<string, ts.SourceFile>([
			[this.fileName, this.sourceFile],
			['lib.pixel.d.ts', ts.createSourceFile('lib.pixel.d.ts', stubLibContent, ts.ScriptTarget.Latest, true)]
		]);

		const host: ts.CompilerHost = {
			getSourceFile: (f) => virtualFiles.get(f),
			getDefaultLibFileName: () => 'lib.pixel.d.ts',
			writeFile: () => { },
			getCurrentDirectory: () => '',
			getDirectories: () => [],
			fileExists: (f) => virtualFiles.has(f),
			readFile: (f) => f === this.fileName ? this.code : stubLibContent,
			getCanonicalFileName: (f) => f,
			useCaseSensitiveFileNames: () => true,
			getNewLine: () => '\n'
		};

		const program = ts.createProgram([this.fileName, 'lib.pixel.d.ts'], compilerOptions, host);
		const diagnostics = program.getSemanticDiagnostics(this.sourceFile);

		// Targeted semantic type diagnostic codes (TS2322 assignability, TS2345 param type, TS2365 operator, TS2554 arg count, TS2355 missing return)
		const TYPE_DIAGNOSTIC_CODES = new Set([2322, 2345, 2365, 2554, 2355]);
		for (const diag of diagnostics) {
			if (!TYPE_DIAGNOSTIC_CODES.has(diag.code) || diag.start === undefined) {
				continue;
			}
			const { line } = this.sourceFile.getLineAndCharacterOfPosition(diag.start);
			const msg = ts.flattenDiagnosticMessageText(diag.messageText, ' ');
			const key = `TS${diag.code}:${line}`;
			if (!recordedLines.has(key)) {
				recordedLines.add(key);
				this.typeErrors.push({
					variable: `TS${diag.code}`,
					expectedType: 'Compatible Type',
					actualType: msg,
					line,
					severity: 'error'
				});
				this.suggestions.push({
					type: 'type-fix',
					description: msg,
					line
				});
			}
		}
	}

	private inferInitializerLiteralType(init: ts.Expression): string | undefined {
		if (ts.isStringLiteral(init) || ts.isNoSubstitutionTemplateLiteral(init) || ts.isTemplateExpression(init)) {
			return 'string';
		}
		if (ts.isNumericLiteral(init)) {
			return 'number';
		}
		if (init.kind === ts.SyntaxKind.TrueKeyword || init.kind === ts.SyntaxKind.FalseKeyword) {
			return 'boolean';
		}
		if (ts.isArrayLiteralExpression(init)) {
			return 'array';
		}
		return undefined;
	}

	private isIncompatiblePrimitiveType(declared: string, actual: string): boolean {
		const norm = declared.toLowerCase();
		if (norm === 'any' || norm === 'unknown' || norm.includes('|')) {
			return false;
		}
		if (norm === 'number' && actual !== 'number') {
			return true;
		}
		if (norm === 'string' && actual !== 'string') {
			return true;
		}
		if (norm === 'boolean' && actual !== 'boolean') {
			return true;
		}
		return false;
	}

	private generateSuggestions(): void {
		for (const dep of this.unresolvedDependencies) {
			this.suggestions.push({
				type: 'import',
				description: `'${dep}' is not defined in scope. Consider importing or defining it locally.`,
				line: 0
			});
		}
	}

	private determineVerdict(): 'Verified' | 'AnomalyFlagged' | 'PhysicsViolation' | 'TypeMismatch' {
		if (this.unresolvedDependencies.size > 0) {
			return 'PhysicsViolation';
		}
		if (this.typeErrors.length > 0) {
			return 'TypeMismatch';
		}
		if (this.deadVariables.length > 0) {
			return 'AnomalyFlagged';
		}
		return 'Verified';
	}

	private calculateConfidenceScore(): number {
		let score = 100;
		score -= this.unresolvedDependencies.size * 20;
		score -= this.typeErrors.length * 10;
		score -= this.deadVariables.length * 5;
		return Math.max(0, score);
	}

	private generateDetailedReport(): string {
		const parts: string[] = [];

		if (this.unresolvedDependencies.size > 0) {
			parts.push(`Unresolved dependencies (PhysicsViolation): ${Array.from(this.unresolvedDependencies).join(', ')}`);
		}

		if (this.deadVariables.length > 0) {
			parts.push(`Dead code / Unreachable subgraph (Exigenesis): ${this.deadVariables.map(v => v.name).join(', ')}`);
		}

		if (this.typeErrors.length > 0) {
			parts.push(`Type errors: ${this.typeErrors.length} detected`);
		}

		if (parts.length === 0) {
			parts.push(`Code audit passed (TAP-4.0 Verified). R^-(V_term) grounded ${this.backwardReachableCount} binding(s) up to depth ${this.maxConeDepth}.`);
		}

		return parts.join('\n');
	}
}

/**
 * Visualizer data structure for rendering causal flows
 */
export interface CausalFlowVisualization {
	nodes: {
		id: string;
		label: string;
		line: number;
		status: 'verified' | 'exigenesis' | 'unresolved';
		type: 'variable' | 'function' | 'class' | 'import';
	}[];
	edges: {
		from: string;
		to: string;
		label: string;
		status: 'verified' | 'exigenesis' | 'unresolved';
	}[];
	layout: 'hierarchical' | 'force-directed';
}

export function generateVisualization(verdict: TAP3Verdict): CausalFlowVisualization {
	const nodes: CausalFlowVisualization['nodes'] = [];
	const seenNodeIds = new Set<string>();
	const edges: CausalFlowVisualization['edges'] = [];

	const addNode = (node: CausalFlowVisualization['nodes'][0]) => {
		if (!seenNodeIds.has(node.id)) {
			seenNodeIds.add(node.id);
			nodes.push(node);
		}
	};

	for (const path of verdict.causalPaths) {
		addNode({
			id: `${path.from.name}_${path.from.definedAt.line}`,
			label: path.from.name,
			line: path.from.definedAt.line,
			status: path.verified ? 'verified' : 'unresolved',
			type: path.from.kind === 'function' ? 'function' : path.from.kind === 'class' ? 'class' : path.from.kind === 'import' ? 'import' : 'variable'
		});
		addNode({
			id: `${path.to.name}_${path.to.definedAt.line}`,
			label: path.to.name,
			line: path.to.definedAt.line,
			status: path.verified ? 'verified' : 'unresolved',
			type: path.to.kind === 'function' ? 'function' : path.to.kind === 'class' ? 'class' : path.to.kind === 'import' ? 'import' : 'variable'
		});
	}

	for (const dead of verdict.deadCode) {
		addNode({
			id: `${dead.name}_${dead.definedAt.line}_dead`,
			label: dead.name,
			line: dead.definedAt.line,
			status: 'exigenesis',
			type: dead.kind === 'function' ? 'function' : dead.kind === 'class' ? 'class' : 'variable'
		});
	}

	for (const unresolved of verdict.unresolvedDependencies) {
		addNode({
			id: `${unresolved}_unresolved`,
			label: unresolved,
			line: 0,
			status: 'unresolved',
			type: 'variable'
		});
	}

	for (const path of verdict.causalPaths) {
		edges.push({
			from: `${path.from.name}_${path.from.definedAt.line}`,
			to: `${path.to.name}_${path.to.definedAt.line}`,
			label: `depends on`,
			status: path.verified ? 'verified' : 'unresolved'
		});
	}

	return {
		nodes,
		edges,
		layout: 'hierarchical'
	};
}
