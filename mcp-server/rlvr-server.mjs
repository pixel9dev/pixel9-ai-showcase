#!/usr/bin/env node
/**
 * Pixel9 TAP-4.0 RLVR Reward & Constrained Symbol-Masking HTTP Server
 *
 * Endpoints:
 *   GET  /health      : Server health & protocol version
 *   POST /score       : Score single candidate rollout { id, prompt, files, entryFile, testExitCode }
 *   POST /score-batch : Score array of rollouts + optionally return JSONL (`jsonl: true`)
 *   POST /logit-mask  : Build symbol table + return -100 logit bias mask for candidate tokens
 */

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function resolveCoreOutDir() {
	const candidates = [
		path.join(ROOT_DIR, 'packages/tap-core/dist'),
		path.join(ROOT_DIR, 'extensions/telolexic-supervisor/out'),
		path.join(ROOT_DIR, 'reference-verifier/out')
	];
	for (const c of candidates) {
		if (fs.existsSync(path.join(c, 'rlvrVerifier.js'))) {
			return c;
		}
	}
	throw new Error('Could not locate compiled rlvrVerifier.js in packages/tap-core/dist, extensions/telolexic-supervisor/out, or reference-verifier/out.');
}

const coreOut = resolveCoreOutDir();
const {
	scoreCandidateRlvr,
	formatRlvrTrajectoryJsonl,
	formatNemoRlvrTrajectoryJsonl,
	formatRtxLoraSftJsonl
} = require(path.join(coreOut, 'rlvrVerifier.js'));
const { buildProjectSymbolTable, computeSymbolLogitMask } = require(path.join(coreOut, 'logitSymbolMasker.js'));

const MAX_BODY_BYTES = 5 * 1024 * 1024;
const MAX_BATCH_CANDIDATES = 100;

function readJsonBody(req) {
	return new Promise((resolve, reject) => {
		let data = '';
		let byteLength = 0;
		let settled = false;
		req.on('data', chunk => {
			if (settled) {
				return;
			}
			byteLength += chunk.length;
			if (byteLength > MAX_BODY_BYTES) {
				settled = true;
				req.destroy();
				reject(new Error('Request payload exceeds 5MB limit'));
				return;
			}
			data += chunk.toString('utf8');
		});
		req.on('end', () => {
			if (settled) {
				return;
			}
			settled = true;
			try {
				resolve(data ? JSON.parse(data) : {});
			} catch (err) {
				reject(err);
			}
		});
		req.on('error', err => {
			if (!settled) {
				settled = true;
				reject(err);
			}
		});
	});
}

function sendJson(res, statusCode, payload) {
	const body = JSON.stringify(payload);
	res.writeHead(statusCode, {
		'Content-Type': 'application/json',
		'Content-Length': Buffer.byteLength(body, 'utf8')
	});
	res.end(body);
}

export function createRlvrHttpServer() {
	return http.createServer(async (req, res) => {
		const reqUrl = (req.url || '/').split('?')[0];

		if (req.method === 'GET' && reqUrl === '/health') {
			sendJson(res, 200, {
				ok: true,
				service: 'pixel9-tap-rlvr',
				protocolVersion: 'TAP-4.0',
				capabilities: ['rlvr', 'nemo-rl-grpo', 'rtx-lora-export', 'logit-mask']
			});
			return;
		}

		if (req.method === 'POST' && reqUrl === '/score') {
			try {
				const body = await readJsonBody(req);
				const result = scoreCandidateRlvr(body);
				sendJson(res, 200, result);
			} catch (err) {
				sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
			}
			return;
		}

		if (req.method === 'POST' && reqUrl === '/score-batch') {
			try {
				const body = await readJsonBody(req);
				const requests = Array.isArray(body?.candidates) ? body.candidates : [];
				if (requests.length > MAX_BATCH_CANDIDATES) {
					sendJson(res, 400, { error: `Batch candidate limit exceeded: ${requests.length} > ${MAX_BATCH_CANDIDATES}` });
					return;
				}
				const entries = requests.map(request => ({
					request,
					score: scoreCandidateRlvr(request)
				}));
				const response = {
					count: entries.length,
					scores: entries.map(e => e.score),
					...(body?.jsonl ? { jsonl: formatRlvrTrajectoryJsonl(entries) } : {}),
					...(body?.format === 'nemo-rl' ? { nemoRlJsonl: formatNemoRlvrTrajectoryJsonl(entries) } : {})
				};
				sendJson(res, 200, response);
			} catch (err) {
				sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
			}
			return;
		}

		if (req.method === 'POST' && reqUrl === '/export-lora-dataset') {
			try {
				const body = await readJsonBody(req);
				const requests = Array.isArray(body?.candidates) ? body.candidates : [];
				if (requests.length > MAX_BATCH_CANDIDATES) {
					sendJson(res, 400, { error: `Batch candidate limit exceeded: ${requests.length} > ${MAX_BATCH_CANDIDATES}` });
					return;
				}
				const minReward = typeof body?.minReward === 'number' ? body.minReward : 0.85;
				const entries = requests.map(request => ({
					request,
					score: scoreCandidateRlvr(request)
				}));
				const exported = formatRtxLoraSftJsonl(entries, minReward);
				sendJson(res, 200, {
					target: 'nvidia-rtx-ai-toolkit-lora',
					totalEvaluated: entries.length,
					...exported
				});
			} catch (err) {
				sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
			}
			return;
		}

		if (req.method === 'POST' && reqUrl === '/logit-mask') {
			try {
				const body = await readJsonBody(req);
				const files = body?.files && typeof body.files === 'object' ? body.files : {};
				const targetFile = String(body?.targetFile ?? 'index.ts');
				const candidates = Array.isArray(body?.candidateTokens) ? body.candidateTokens : [];
				const table = buildProjectSymbolTable(files, targetFile);
				const decision = computeSymbolLogitMask(table, candidates, body?.context || {});
				sendJson(res, 200, {
					targetFile,
					allowedSymbolCount: table.allowedIdentifierSet.size,
					...decision
				});
			} catch (err) {
				sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
			}
			return;
		}

		sendJson(res, 404, { error: 'Not Found' });
	});
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isMain) {
	const port = Number(process.env.TAP_RLVR_PORT || 8740);
	const host = process.env.TAP_RLVR_HOST || '127.0.0.1';
	const server = createRlvrHttpServer();
	server.listen(port, host, () => {
		console.log(`Pixel9 TAP-4.0 RLVR & Logit-Mask Server listening at http://${host}:${port}`);
	});
}
