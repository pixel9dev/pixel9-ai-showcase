#!/usr/bin/env node
/**
 * Pixel9 TAP-4.0 Standalone Model-Agnostic MCP Verification Server
 *
 * Exposes Telolexic Audit Protocol (TAP-4.0) verification over JSON-RPC 2.0 stdio:
 *   - tap_verify_code         : Single-file TS/JS backward reachability + formal contract audit
 *   - tap_verify_project      : Multi-file cross-module ts.Program + dead export audit
 *   - tap_extract_causal_slice: Minimal backward causal slice R^-(V_term) & token savings
 *   - tap_verify_python       : Python structural, binding & contract verification
 *
 * Supports both Content-Length MCP stdio framing and newline-delimited JSON-RPC.
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const supervisorOut = fs.existsSync(path.join(ROOT_DIR, 'extensions/telolexic-supervisor/out/telolexia-ast.js'))
	? path.join(ROOT_DIR, 'extensions/telolexic-supervisor/out')
	: path.join(ROOT_DIR, 'reference-verifier/out');

const { TelolexicAuditorAST } = require(path.join(supervisorOut, 'telolexia-ast.js'));
const { verifyFormalContracts } = require(path.join(supervisorOut, 'contractVerifier.js'));
const { TelolexicProjectAuditor } = require(path.join(supervisorOut, 'projectAuditor.js'));
const { verifyPythonSource } = require(path.join(supervisorOut, 'pythonAuditor.js'));

const MCP_TOOLS = [
	{
		name: 'tap_verify_code',
		description: 'Verify TypeScript or JavaScript code using TAP-4.0 backward causal reachability R^-(V_term), formal loop/security contracts, and optional compiler type checking.',
		inputSchema: {
			type: 'object',
			properties: {
				code: { type: 'string', description: 'Source code to verify' },
				filePath: { type: 'string', description: 'Logical file path (e.g., src/auth.ts)' },
				useTypeChecker: { type: 'boolean', description: 'Enable TypeScript semantic TypeChecker diagnostics (default true)' },
				enableTransitiveCone: { type: 'boolean', description: 'Enable transitive backward reachability cone (default true)' }
			},
			required: ['code']
		}
	},
	{
		name: 'tap_verify_project',
		description: 'Verify a multi-file TypeScript/JavaScript project for cross-module broken exports, missing imports, type mismatches, formal contracts, and unused internal exports.',
		inputSchema: {
			type: 'object',
			properties: {
				files: {
					type: 'object',
					description: 'Map of relative filePath to UTF-8 source text',
					additionalProperties: { type: 'string' }
				},
				entryFiles: {
					type: 'array',
					items: { type: 'string' },
					description: 'Optional public entrypoint files used to detect unused internal exports'
				}
			},
			required: ['files']
		}
	},
	{
		name: 'tap_extract_causal_slice',
		description: 'Extract the minimal causally reachable backward slice R^-(V_term) across multiple files for an entry file and optional symbol, pruning irrelevant context.',
		inputSchema: {
			type: 'object',
			properties: {
				files: {
					type: 'object',
					description: 'Map of relative filePath to UTF-8 source text',
					additionalProperties: { type: 'string' }
				},
				entryFile: { type: 'string', description: 'Entry module path inside files' },
				targetSymbol: { type: 'string', description: 'Optional function/class/variable name in entryFile to slice backward from' }
			},
			required: ['files', 'entryFile']
		}
	},
	{
		name: 'tap_verify_python',
		description: 'Verify Python source code for syntax delimiters, unresolved call bindings, bare excepts, mutable defaults, unbounded loops, and forbidden eval/exec/shell=True contracts.',
		inputSchema: {
			type: 'object',
			properties: {
				code: { type: 'string', description: 'Python source code' },
				filePath: { type: 'string', description: 'Logical Python file path (default module.py)' }
			},
			required: ['code']
		}
	}
];

function executeMcpTool(name, args) {
	if (name === 'tap_verify_code') {
		const code = String(args?.code ?? '');
		const filePath = String(args?.filePath ?? 'input.ts');
		const ast = TelolexicAuditorAST.auditCached(code, filePath, {
			enableTransitiveCone: args?.enableTransitiveCone !== false,
			useTypeChecker: args?.useTypeChecker !== false
		});
		const contracts = verifyFormalContracts(code, filePath);
		const passed = ast.verdict === 'Verified' && contracts.isValid;
		return {
			verdict: passed ? 'Verified' : 'PhysicsViolation',
			filePath,
			confidenceScore: Math.min(ast.confidenceScore, contracts.confidenceScore),
			backwardReachableCount: ast.backwardReachableCount,
			maxConeDepth: ast.maxConeDepth,
			unresolvedDependencies: ast.unresolvedDependencies,
			deadCode: ast.deadCode.map(d => ({ name: d.name, line: d.definedAt.line, kind: d.kind })),
			typeErrors: ast.typeErrors,
			contractViolations: contracts.violations,
			details: ast.details
		};
	}

	if (name === 'tap_verify_project') {
		const files = args?.files && typeof args.files === 'object' ? args.files : {};
		const entryFiles = Array.isArray(args?.entryFiles) ? args.entryFiles : [];
		return TelolexicProjectAuditor.auditProject(files, { entryFiles });
	}

	if (name === 'tap_extract_causal_slice') {
		const files = args?.files && typeof args.files === 'object' ? args.files : {};
		const entryFile = String(args?.entryFile ?? '');
		const targetSymbol = args?.targetSymbol ? String(args.targetSymbol) : undefined;
		return TelolexicProjectAuditor.extractBackwardSlice(files, entryFile, targetSymbol);
	}

	if (name === 'tap_verify_python') {
		const code = String(args?.code ?? '');
		const filePath = String(args?.filePath ?? 'module.py');
		return verifyPythonSource(code, filePath);
	}

	throw new Error(`Unknown MCP tool: ${name}`);
}

let useContentLengthFraming = false;

function writeMessage(msg) {
	const json = JSON.stringify(msg);
	if (useContentLengthFraming) {
		const byteLen = Buffer.byteLength(json, 'utf8');
		process.stdout.write(`Content-Length: ${byteLen}\r\n\r\n${json}`);
	} else {
		process.stdout.write(`${json}\n`);
	}
}

export function handleJsonRpcMessage(req) {
	if (!req || typeof req !== 'object') {
		return null;
	}
	const { id, method, params } = req;

	// Notifications do not expect responses
	if (id === undefined || id === null) {
		return null;
	}

	if (method === 'initialize') {
		return {
			jsonrpc: '2.0',
			id,
			result: {
				protocolVersion: '2024-11-05',
				capabilities: { tools: {} },
				serverInfo: { name: 'pixel9-tap-mcp', version: '4.0.0' }
			}
		};
	}

	if (method === 'ping') {
		return { jsonrpc: '2.0', id, result: {} };
	}

	if (method === 'tools/list') {
		return { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } };
	}

	if (method === 'tools/call') {
		try {
			const toolName = params?.name;
			const toolArgs = params?.arguments ?? {};
			const result = executeMcpTool(toolName, toolArgs);
			return {
				jsonrpc: '2.0',
				id,
				result: {
					content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
					isError: false
				}
			};
		} catch (err) {
			return {
				jsonrpc: '2.0',
				id,
				result: {
					content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
					isError: true
				}
			};
		}
	}

	return {
		jsonrpc: '2.0',
		id,
		error: { code: -32601, message: `Method not found: ${method}` }
	};
}

export function startMcpStdioServer() {
	let buffer = Buffer.alloc(0);

	process.stdin.on('data', (chunk) => {
		buffer = Buffer.concat([buffer, chunk]);
		while (buffer.length > 0) {
			const headerText = buffer.subarray(0, Math.min(64, buffer.length)).toString('utf8');
			if (/^Content-Length:/i.test(headerText)) {
				useContentLengthFraming = true;
				const headerEnd = buffer.indexOf('\r\n\r\n');
				if (headerEnd === -1) {
					break;
				}
				const rawHeaders = buffer.subarray(0, headerEnd).toString('utf8');
				const match = /Content-Length:\s*(\d+)/i.exec(rawHeaders);
				if (!match) {
					buffer = buffer.subarray(headerEnd + 4);
					continue;
				}
				const len = Number(match[1]);
				const msgStart = headerEnd + 4;
				if (buffer.length < msgStart + len) {
					break;
				}
				const body = buffer.subarray(msgStart, msgStart + len).toString('utf8');
				buffer = buffer.subarray(msgStart + len);
				dispatchRawJson(body);
			} else {
				const nl = buffer.indexOf('\n');
				if (nl === -1) {
					break;
				}
				const line = buffer.subarray(0, nl).toString('utf8').trim();
				buffer = buffer.subarray(nl + 1);
				if (line) {
					dispatchRawJson(line);
				}
			}
		}
	});

	process.stdin.resume();
}

function dispatchRawJson(raw) {
	try {
		const req = JSON.parse(raw);
		const resp = handleJsonRpcMessage(req);
		if (resp) {
			writeMessage(resp);
		}
	} catch (err) {
		writeMessage({
			jsonrpc: '2.0',
			id: null,
			error: { code: -32700, message: `Parse error: ${err instanceof Error ? err.message : String(err)}` }
		});
	}
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isMain) {
	startMcpStdioServer();
}
