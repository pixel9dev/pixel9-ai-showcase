// NVIDIA RTX Hardware Profiling & Local Engine Discovery for @pixel9/tap-core
// Zero external dependencies (compatible with strict ES2022 builds without @types/node).

declare const require: (id: string) => {
	execFile(
		cmd: string,
		args: string[],
		opts: { timeout?: number; windowsHide?: boolean },
		cb: (err: Error | null, stdout: string) => void
	): void;
	spawnSync(
		cmd: string,
		args: string[],
		opts: { encoding?: string; timeout?: number; windowsHide?: boolean }
	): { status: number | null; stdout?: string };
};
declare const setTimeout: (fn: () => void, ms: number) => unknown;
declare const clearTimeout: (id: unknown) => void;
declare const AbortController: new () => { signal: unknown; abort(): void };
declare const fetch: (
	url: string,
	init?: { signal?: unknown }
) => Promise<{ ok: boolean; json(): Promise<unknown> }>;

export type TapNvidiaArchitecture = 'Blackwell' | 'Ada' | 'Ampere' | 'Turing' | 'Hopper' | 'Other';
export type TapRtxTier = 'blackwell-workstation-24gb+' | 'rtx-pro-16gb' | 'rtx-mid-12gb' | 'rtx-entry-8gb' | 'cpu-only';
export type TapRtxQuantization = 'NVFP4' | 'FP8' | 'INT4-AWQ' | 'Q4_K_M' | 'None';

export interface TapNvidiaGpuInfo {
	readonly index: number;
	readonly name: string;
	readonly architecture: TapNvidiaArchitecture;
	readonly vramTotalMb: number;
	readonly vramFreeMb: number;
	readonly vramUsedMb: number;
	readonly utilizationPct: number;
	readonly temperatureC: number;
	readonly powerDrawW?: number;
	readonly powerLimitW?: number;
	readonly driverVersion?: string;
	readonly cudaVersion?: string;
}

export interface TapRtxEndpointProbe {
	readonly backend: 'tensorrt-rtx' | 'tensorrt-llm' | 'nim' | 'vllm' | 'ollama-cuda';
	readonly baseUrl: string;
	readonly apiDialect: 'openai' | 'ollama';
	readonly healthy: boolean;
	readonly latencyMs: number;
	readonly availableModels: readonly string[];
}

export interface TapRtxEnvironmentReport {
	readonly detected: boolean;
	readonly gpus: readonly TapNvidiaGpuInfo[];
	readonly primaryGpu?: TapNvidiaGpuInfo;
	readonly tier: TapRtxTier;
	readonly recommendedQuantization: TapRtxQuantization;
	readonly recommendedBackend: string;
	readonly recommendedAgentModel: string;
	readonly recommendedTabModel: string;
	readonly supportsLocalSwarm: boolean;
	readonly supportsLocalLoRA: boolean;
	readonly maxParallelLocalBranches: number;
	readonly discoveredEndpoints: readonly TapRtxEndpointProbe[];
	readonly activeEndpoint?: TapRtxEndpointProbe;
	readonly summaryBadge: string;
}

const DEFAULT_RTX_ENDPOINTS: readonly {
	readonly backend: TapRtxEndpointProbe['backend'];
	readonly baseUrl: string;
	readonly probePath: string;
	readonly apiDialect: 'openai' | 'ollama';
}[] = [
	{ backend: 'tensorrt-rtx', baseUrl: 'http://127.0.0.1:8355/v1', probePath: '/models', apiDialect: 'openai' },
	{ backend: 'tensorrt-llm', baseUrl: 'http://127.0.0.1:8000/v1', probePath: '/models', apiDialect: 'openai' },
	{ backend: 'nim', baseUrl: 'http://127.0.0.1:8001/v1', probePath: '/models', apiDialect: 'openai' },
	{ backend: 'vllm', baseUrl: 'http://127.0.0.1:8080/v1', probePath: '/models', apiDialect: 'openai' },
	{ backend: 'ollama-cuda', baseUrl: 'http://127.0.0.1:11434', probePath: '/api/tags', apiDialect: 'ollama' }
];

const BACKEND_PRIORITY: readonly TapRtxEndpointProbe['backend'][] = [
	'tensorrt-rtx',
	'tensorrt-llm',
	'nim',
	'vllm',
	'ollama-cuda'
];

export function detectTapNvidiaArchitecture(gpuName: string): TapNvidiaArchitecture {
	const upper = (gpuName || '').toUpperCase();
	if (/\b(?:RTX\s*50\d{2}|RTX\s*PRO\s*[456]000|B100|B200|GB200|BLACKWELL)\b/.test(upper)) {
		return 'Blackwell';
	}
	if (/\b(?:RTX\s*40\d{2}|RTX\s*[123456]000\s*ADA|L40S?|ADA)\b/.test(upper)) {
		return 'Ada';
	}
	if (/\b(?:RTX\s*30\d{2}|A100|A40|A30|A10G?|A16|A2|AMPERE)\b/.test(upper)) {
		return 'Ampere';
	}
	if (/\b(?:RTX\s*20\d{2}|GTX\s*16\d{2}|T4|QUADRO\s*RTX|TURING)\b/.test(upper)) {
		return 'Turing';
	}
	if (/\b(?:H100|H200|GH200|HOPPER)\b/.test(upper)) {
		return 'Hopper';
	}
	return 'Other';
}

function parseNum(raw: string | undefined): number | undefined {
	if (!raw) return undefined;
	const t = raw.trim();
	if (!t || /^\[?(?:N\/A|Not Supported)\]?$/i.test(t)) return undefined;
	const v = Number(t);
	return Number.isFinite(v) ? v : undefined;
}

export function parseTapNvidiaSmiCsv(csv: string, cudaVersion?: string): TapNvidiaGpuInfo[] {
	if (!csv || !csv.trim()) return [];
	const out: TapNvidiaGpuInfo[] = [];
	for (const rawLine of csv.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line) continue;
		const cols = line.split(',').map(c => c.trim());
		if (cols.length < 7) continue;
		const index = parseNum(cols[0]) ?? out.length;
		const name = cols[1] || `NVIDIA GPU ${index}`;
		const vramTotalMb = parseNum(cols[2]) ?? 0;
		const vramFreeMb = parseNum(cols[3]) ?? 0;
		const vramUsedMb = parseNum(cols[4]) ?? Math.max(0, vramTotalMb - vramFreeMb);
		out.push({
			index,
			name,
			architecture: detectTapNvidiaArchitecture(name),
			vramTotalMb,
			vramFreeMb,
			vramUsedMb,
			utilizationPct: parseNum(cols[5]) ?? 0,
			temperatureC: parseNum(cols[6]) ?? 0,
			powerDrawW: parseNum(cols[7]),
			powerLimitW: parseNum(cols[8]),
			driverVersion: cols[9] && !/^\[?N\/A\]?$/i.test(cols[9]) ? cols[9] : undefined,
			cudaVersion
		});
	}
	return out;
}

export function buildTapRtxReport(
	gpus: readonly TapNvidiaGpuInfo[],
	discoveredEndpoints: readonly TapRtxEndpointProbe[] = []
): TapRtxEnvironmentReport {
	const healthy = discoveredEndpoints.filter(e => e.healthy);
	const activeEndpoint = BACKEND_PRIORITY.map(b => healthy.find(e => e.backend === b)).find(Boolean);

	if (!gpus || gpus.length === 0) {
		return {
			detected: false,
			gpus: [],
			tier: 'cpu-only',
			recommendedQuantization: 'None',
			recommendedBackend: activeEndpoint?.backend ?? 'cloud-only',
			recommendedAgentModel: 'pixel-synthesizer-v4',
			recommendedTabModel: 'pixel-edge-slm',
			supportsLocalSwarm: false,
			supportsLocalLoRA: false,
			maxParallelLocalBranches: 1,
			discoveredEndpoints,
			activeEndpoint,
			summaryBadge: activeEndpoint ? `Local Engine: ${activeEndpoint.backend}` : 'CPU / Cloud Mode'
		};
	}

	const sorted = [...gpus].sort((a, b) => b.vramTotalMb - a.vramTotalMb);
	const primaryGpu = sorted[0];
	const isBlackwell = primaryGpu.architecture === 'Blackwell' || primaryGpu.architecture === 'Hopper';

	let tier: TapRtxTier = 'cpu-only';
	let recommendedQuantization: TapRtxQuantization = 'None';
	let recommendedAgentModel = 'pixel-synthesizer-v4';
	let recommendedTabModel = 'pixel-edge-slm';
	let supportsLocalSwarm = false;
	let supportsLocalLoRA = false;
	let maxParallelLocalBranches = 1;

	if (primaryGpu.vramTotalMb >= 22_000) {
		tier = 'blackwell-workstation-24gb+';
		recommendedQuantization = isBlackwell ? 'NVFP4' : 'FP8';
		recommendedAgentModel = 'nvidia/llama-3.3-nemotron-super-49b-v1';
		recommendedTabModel = isBlackwell ? 'qwen2.5-coder-7b-mtp-nvfp4' : 'qwen2.5-coder-7b-fp8';
		supportsLocalSwarm = true;
		supportsLocalLoRA = true;
		maxParallelLocalBranches = 5;
	} else if (primaryGpu.vramTotalMb >= 14_500) {
		tier = 'rtx-pro-16gb';
		recommendedQuantization = isBlackwell ? 'NVFP4' : 'INT4-AWQ';
		recommendedAgentModel = 'qwen2.5-coder-14b-instruct-awq';
		recommendedTabModel = 'qwen2.5-coder-3b-mtp';
		supportsLocalSwarm = true;
		supportsLocalLoRA = true;
		maxParallelLocalBranches = 3;
	} else if (primaryGpu.vramTotalMb >= 10_500) {
		tier = 'rtx-mid-12gb';
		recommendedQuantization = isBlackwell ? 'NVFP4' : 'INT4-AWQ';
		recommendedAgentModel = 'qwen2.5-coder-7b-instruct-awq';
		recommendedTabModel = 'qwen2.5-coder-1.5b-mtp';
		maxParallelLocalBranches = 2;
	} else if (primaryGpu.vramTotalMb >= 6_000) {
		tier = 'rtx-entry-8gb';
		recommendedQuantization = isBlackwell ? 'NVFP4' : 'Q4_K_M';
		recommendedAgentModel = 'qwen2.5-coder-7b-q4';
		recommendedTabModel = 'qwen2.5-coder-1.5b-q4';
	}

	const recommendedBackend = activeEndpoint?.backend ?? (primaryGpu.vramTotalMb >= 22_000 ? 'tensorrt-llm' : 'tensorrt-rtx');
	const vramGb = Math.max(1, Math.round(primaryGpu.vramTotalMb / 1024));
	const summaryBadge = `${primaryGpu.name} · ${vramGb} GB · ${recommendedQuantization}${activeEndpoint ? ` · ${activeEndpoint.backend}` : ''}`;

	return {
		detected: true,
		gpus: sorted,
		primaryGpu,
		tier,
		recommendedQuantization,
		recommendedBackend,
		recommendedAgentModel,
		recommendedTabModel,
		supportsLocalSwarm,
		supportsLocalLoRA,
		maxParallelLocalBranches,
		discoveredEndpoints,
		activeEndpoint,
		summaryBadge
	};
}

function execSafeAsync(cmd: string, args: readonly string[], timeoutMs: number = 1_500): Promise<string | undefined> {
	return new Promise((resolve) => {
		try {
			const cp = require('child_process');
			cp.execFile(cmd, [...args], { timeout: timeoutMs, windowsHide: true }, (err: Error | null, stdout: string) => {
				resolve(err || !stdout ? undefined : stdout);
			});
		} catch {
			resolve(undefined);
		}
	});
}

export async function probeNvidiaRtxEnvironment(options: { probeEndpoints?: boolean; timeoutMs?: number } = {}): Promise<TapRtxEnvironmentReport> {
	const [csvOut, smiSummary] = await Promise.all([
		execSafeAsync('nvidia-smi', [
			'--query-gpu=index,name,memory.total,memory.free,memory.used,utilization.gpu,temperature.gpu,power.draw,power.limit,driver_version',
			'--format=csv,noheader,nounits'
		]),
		execSafeAsync('nvidia-smi', [])
	]);

	let cudaVersion = smiSummary?.match(/CUDA Version:\s*([0-9]+\.[0-9]+)/i)?.[1];
	if (!cudaVersion) {
		try {
			const cp = require('child_process');
			const nvcc = cp.spawnSync('nvcc', ['--version'], { encoding: 'utf8', timeout: 1_000, windowsHide: true });
			if (nvcc.status === 0 && nvcc.stdout) {
				cudaVersion = nvcc.stdout.match(/release\s+([0-9]+\.[0-9]+)/i)?.[1];
			}
		} catch {
			// nvcc not installed
		}
	}

	const gpus = csvOut ? parseTapNvidiaSmiCsv(csvOut, cudaVersion) : [];
	let endpoints: TapRtxEndpointProbe[] = [];

	if (options.probeEndpoints !== false) {
		const timeoutMs = options.timeoutMs ?? 300;
		endpoints = await Promise.all(DEFAULT_RTX_ENDPOINTS.map(async (c): Promise<TapRtxEndpointProbe> => {
			const start = Date.now();
			const controller = new AbortController();
			const timer = setTimeout(() => controller.abort(), timeoutMs);
			try {
				const res = await fetch(`${c.baseUrl}${c.probePath}`, { signal: controller.signal });
				const latencyMs = Math.max(1, Date.now() - start);
				if (!res.ok) {
					return { backend: c.backend, baseUrl: c.baseUrl, apiDialect: c.apiDialect, healthy: false, latencyMs, availableModels: [] };
				}
				const json = await res.json().catch(() => ({})) as { data?: Array<{ id?: string }>; models?: Array<{ name?: string; model?: string }> };
				const availableModels = c.apiDialect === 'ollama'
					? (json.models ?? []).map(m => m.name || m.model || '').filter(Boolean)
					: (json.data ?? []).map(m => m.id || '').filter(Boolean);
				return { backend: c.backend, baseUrl: c.baseUrl, apiDialect: c.apiDialect, healthy: true, latencyMs, availableModels };
			} catch {
				return { backend: c.backend, baseUrl: c.baseUrl, apiDialect: c.apiDialect, healthy: false, latencyMs: Math.max(1, Date.now() - start), availableModels: [] };
			} finally {
				clearTimeout(timer);
			}
		}));
	}

	return buildTapRtxReport(gpus, endpoints);
}
