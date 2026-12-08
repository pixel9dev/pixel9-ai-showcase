// Ed25519 Asymmetric Cryptographic Provenance & Workspace Merkle Receipts (TAP-4.0)
// Signs workspace Merkle roots with Ed25519 private keys in Node/CI environments so any
// auditor or CI runner can verify human/agent/tool provenance using only the public key.

// Minimal Node crypto loader keeping zero dependency on @types/node in browser/standalone builds
type NodeBytes = Uint8Array & { toString(enc?: string): string };
declare const require: (id: string) => {
	generateKeyPairSync(type: 'ed25519'): {
		publicKey: { export(opts: { type: 'spki'; format: 'pem' }): string };
		privateKey: { export(opts: { type: 'pkcs8'; format: 'pem' }): string };
	};
	sign(algorithm: null, data: NodeBytes, key: string): NodeBytes;
	verify(algorithm: null, data: NodeBytes, key: string, signature: NodeBytes): boolean;
	createHash(alg: 'sha256'): { update(data: string | NodeBytes): { digest(enc: 'hex'): string } };
};
declare const Buffer: { from(str: string, enc?: 'utf8' | 'base64' | 'hex'): NodeBytes };

export interface Ed25519KeyPair {
	readonly keyId: string;
	readonly publicKeyPem: string;
	readonly privateKeyPem: string;
}

export interface Ed25519ProvenanceReceipt {
	readonly receiptId: string;
	readonly protocolVersion: 'TAP-4.0';
	readonly signatureAlgorithm: 'Ed25519+SHA-256';
	readonly keyId: string;
	readonly agentId: string;
	readonly actorRole: 'human' | 'agent' | 'ci';
	readonly timestamp: string;
	readonly verdict: 'Verified' | 'PhysicsViolation';
	readonly merkleWorkspaceRoot: string;
	readonly summary: string;
	readonly signatureBase64: string;
}

function sha256HexNode(input: string): string {
	const crypto = require('crypto');
	return crypto.createHash('sha256').update(input).digest('hex');
}

export function computeEd25519MerkleRoot(files: Record<string, string>): string {
	const entries = Object.entries(files).sort((a, b) => a[0].localeCompare(b[0]));
	if (entries.length === 0) {
		return `0x${sha256HexNode('EMPTY_WORKSPACE')}`;
	}
	let level = entries.map(([filePath, content]) => sha256HexNode(`leaf:${filePath}:${content}`));
	while (level.length > 1) {
		const next: string[] = [];
		for (let i = 0; i < level.length; i += 2) {
			const left = level[i];
			const right = i + 1 < level.length ? level[i + 1] : left;
			next.push(sha256HexNode(`node:${left}:${right}`));
		}
		level = next;
	}
	return `0x${level[0]}`;
}

export function generateEd25519KeyPair(): Ed25519KeyPair {
	const crypto = require('crypto');
	const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
	const publicKeyPem = publicKey.export({ type: 'spki', format: 'pem' });
	const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
	const keyId = `ed25519-${sha256HexNode(publicKeyPem).slice(0, 16)}`;
	return { keyId, publicKeyPem, privateKeyPem };
}

function canonicalPayload(receipt: Omit<Ed25519ProvenanceReceipt, 'signatureBase64'>): string {
	return [
		receipt.receiptId,
		receipt.protocolVersion,
		receipt.signatureAlgorithm,
		receipt.keyId,
		receipt.agentId,
		receipt.actorRole,
		receipt.timestamp,
		receipt.verdict,
		receipt.merkleWorkspaceRoot,
		receipt.summary
	].join('|');
}

/**
 * Signs a TAP-4.0 workspace provenance receipt with an Ed25519 private key.
 */
export function signProvenanceReceipt(
	input: {
		agentId: string;
		actorRole: 'human' | 'agent' | 'ci';
		files: Record<string, string>;
		verdict: 'Verified' | 'PhysicsViolation';
		summary: string;
	},
	privateKeyPem: string,
	keyId: string = 'pixel9-tap-key'
): Ed25519ProvenanceReceipt {
	const crypto = require('crypto');
	const timestamp = new Date().toISOString();
	const receiptId = `tap4-ed25519-${Date.now()}`;
	const merkleWorkspaceRoot = computeEd25519MerkleRoot(input.files);

	const body: Omit<Ed25519ProvenanceReceipt, 'signatureBase64'> = {
		receiptId,
		protocolVersion: 'TAP-4.0',
		signatureAlgorithm: 'Ed25519+SHA-256',
		keyId,
		agentId: input.agentId,
		actorRole: input.actorRole,
		timestamp,
		verdict: input.verdict,
		merkleWorkspaceRoot,
		summary: input.summary
	};

	const sigBuf = crypto.sign(null, Buffer.from(canonicalPayload(body), 'utf8'), privateKeyPem);
	return {
		...body,
		signatureBase64: sigBuf.toString('base64')
	};
}

/**
 * Cryptographically verifies an Ed25519 provenance receipt (and optional workspace files against Merkle root).
 */
export function verifyProvenanceReceipt(
	receipt: Ed25519ProvenanceReceipt,
	publicKeyPem: string,
	files?: Record<string, string>
): boolean {
	if (!receipt || receipt.signatureAlgorithm !== 'Ed25519+SHA-256' || !receipt.signatureBase64) {
		return false;
	}
	if (files) {
		const expectedMerkle = computeEd25519MerkleRoot(files);
		if (expectedMerkle !== receipt.merkleWorkspaceRoot) {
			return false;
		}
	}
	try {
		const crypto = require('crypto');
		const { signatureBase64, ...body } = receipt;
		return crypto.verify(
			null,
			Buffer.from(canonicalPayload(body), 'utf8'),
			publicKeyPem,
			Buffer.from(signatureBase64, 'base64')
		);
	} catch {
		return false;
	}
}
