/**
 * HTTP helpers on top of Obsidian's requestUrl (no CORS limits, works on mobile).
 * Request starts to the same host are spaced out, and rate-limit responses are retried once.
 */
import { requestUrl, type RequestUrlResponse } from "obsidian";

const MIN_GAP_MS: Record<string, number> = {
	"export.arxiv.org": 3000, // arXiv asks for at most one API request every three seconds
	"arxiv.org": 1000,
	"api.semanticscholar.org": 1100,
	"dblp.org": 1000, // DBLP blocks clients that send bursts of requests
};
const DEFAULT_GAP_MS = 250;

/** Earliest start time of the next request per host. */
const nextStart = new Map<string, number>();

/** requestUrl cannot be aborted; a stalled request is turned into an error after this long. */
const GET_TIMEOUT_MS = 30_000;
const POST_TIMEOUT_MS = 120_000;

/** Rejects if the request does not answer in time, so callers never hang forever. */
function withTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const timer = window.setTimeout(() => reject(new Error(`${what} did not answer within ${Math.round(ms / 1000)} s`)), ms);
		promise.then(
			(v) => (window.clearTimeout(timer), resolve(v)),
			(e: unknown) => (window.clearTimeout(timer), reject(e instanceof Error ? e : new Error(String(e)))),
		);
	});
}

const sleep = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

export class HttpError extends Error {
	constructor(
		readonly status: number,
		readonly url: string,
	) {
		super(`HTTP ${status} for ${url}`);
	}
}

/**
 * Requests to the same host start at least MIN_GAP_MS apart (e.g. arXiv: one request every 3 s), but a
 * slow answer does not hold back the next request — requests overlap, only their starts are spaced.
 */
async function send(url: string, headers?: Record<string, string>): Promise<RequestUrlResponse> {
	const host = new URL(url).host;
	const gap = MIN_GAP_MS[host] ?? DEFAULT_GAP_MS;
	const now = Date.now();
	const start = Math.max(now, nextStart.get(host) ?? 0);
	nextStart.set(host, start + gap);
	if (start > now) await sleep(start - now);
	return withTimeout(requestUrl({ url, headers, throw: false }), GET_TIMEOUT_MS, host);
}
async function request(url: string, headers?: Record<string, string>): Promise<RequestUrlResponse> {
	let response = await send(url, headers);
	if (response.status === 429 || response.status === 503) {
		await sleep(2500);
		response = await send(url, headers);
	}
	if (response.status < 200 || response.status >= 300) throw new HttpError(response.status, url);
	return response;
}

export async function getText(url: string, headers?: Record<string, string>): Promise<string> {
	return (await request(url, headers)).text;
}

export async function getJson<T = unknown>(url: string, headers?: Record<string, string>): Promise<T> {
	return JSON.parse((await request(url, headers)).text) as T;
}

export async function getBinary(url: string, headers?: Record<string, string>): Promise<ArrayBuffer> {
	return (await request(url, headers)).arrayBuffer;
}

/**
 * POSTs JSON and returns the parsed JSON response. Not throttled or retried (used for LLM calls).
 * On an error status the server's message is included in the thrown error.
 */
export async function postJson<T = unknown>(
	url: string,
	body: unknown,
	headers: Record<string, string> = {},
	timeoutMs = POST_TIMEOUT_MS,
): Promise<T> {
	const response = await withTimeout(
		requestUrl({ url, method: "POST", contentType: "application/json", body: JSON.stringify(body), headers, throw: false }),
		timeoutMs,
		`The LLM endpoint (${new URL(url).host})`,
	);
	if (response.status < 200 || response.status >= 300) {
		let detail: string;
		try {
			const parsed = JSON.parse(response.text) as { error?: { message?: string } | string; message?: string };
			detail = typeof parsed.error === "string" ? parsed.error : (parsed.error?.message ?? parsed.message ?? "");
		} catch {
			detail = response.text.slice(0, 200);
		}
		throw new Error(`HTTP ${response.status}${detail ? `: ${detail}` : ""}`);
	}
	return JSON.parse(response.text) as T;
}

/** Runs fn over items with at most `limit` running at once; results keep the input order. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
	const results = new Array<R>(items.length);
	let next = 0;
	const worker = async () => {
		while (next < items.length) {
			const i = next++;
			results[i] = await fn(items[i], i);
		}
	};
	await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
	return results;
}
