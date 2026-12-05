/**
 * Streaming chat transport (desktop). Obsidian's requestUrl waits for the whole answer and cannot be
 * cancelled, so a request that a shared endpoint never answers looks exactly like a slow one. Streaming
 * through Node's http(s) shows the first byte, every token, reasoning separately from the answer, and
 * lets a stalled request be aborted early. On mobile (no Node) the caller falls back to requestUrl.
 */
import { Platform } from "obsidian";

export interface StreamProgress {
	/** Seconds since the request was sent. */
	elapsed: number;
	/** Seconds until the first byte arrived (null while waiting). */
	firstByte: number | null;
	reasoningChars: number;
	contentChars: number;
	/** Last characters of the answer so far, for a live preview. */
	tail: string;
}

export interface StreamResult {
	content: string;
	reasoning: string;
	finishReason: string | null;
	firstByte: number;
	total: number;
	usage: { prompt_tokens?: number; completion_tokens?: number; completion_tokens_details?: { reasoning_tokens?: number } } | null;
}

/** HTTP error with the server's message; status 0 = no answer (timeout, network). */
export class LlmHttpError extends Error {
	constructor(
		readonly status: number,
		message: string,
		readonly bodyExcerpt = "",
	) {
		super(message);
	}
}

export const canStream = (): boolean => Platform.isDesktopApp && typeof (window as unknown as { require?: unknown }).require === "function";

interface NodeResponse {
	statusCode?: number;
	setEncoding(e: string): void;
	on(event: "data", cb: (chunk: string) => void): void;
	on(event: "end" | "close", cb: () => void): void;
	on(event: "error", cb: (e: Error) => void): void;
}
interface NodeRequest {
	on(event: "error", cb: (e: Error) => void): void;
	destroy(e?: Error): void;
	end(body: string): void;
}
type NodeHttp = { request(url: string, options: Record<string, unknown>, cb: (res: NodeResponse) => void): NodeRequest };

function serverMessage(text: string): string {
	try {
		const parsed = JSON.parse(text) as { error?: { message?: string } | string; message?: string; detail?: unknown };
		const m = typeof parsed.error === "string" ? parsed.error : (parsed.error?.message ?? parsed.message ?? (typeof parsed.detail === "string" ? parsed.detail : ""));
		if (m) return m;
	} catch {
		// not JSON (e.g. a proxy's HTML error page)
	}
	const title = /<title>([^<]*)<\/title>/i.exec(text)?.[1];
	return (title ?? text.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ")).trim().slice(0, 200);
}

/**
 * POSTs a chat completion with stream: true and parses the server-sent events.
 * firstByteMs: give up if the server sends nothing at all for this long.
 * idleMs: give up if an answer that has started stops for this long.
 */
export function streamChat(
	url: string,
	body: Record<string, unknown>,
	headers: Record<string, string>,
	opts: { firstByteMs: number; idleMs: number; onProgress?: (p: StreamProgress) => void; signal?: AbortSignal },
): Promise<StreamResult> {
	const req = (window as unknown as { require: (m: string) => unknown }).require;
	const http = req(url.startsWith("https:") ? "https" : "http") as NodeHttp;
	const payload = JSON.stringify({ ...body, stream: true, stream_options: { include_usage: true } });
	const t0 = performance.now();
	const secs = () => (performance.now() - t0) / 1000;

	return new Promise<StreamResult>((resolve, reject) => {
		let firstByte: number | null = null;
		let content = "";
		let reasoning = "";
		let finishReason: string | null = null;
		let usage: StreamResult["usage"] = null;
		let buffer = "";
		let raw = "";
		let status = 0;
		let settled = false;
		let timer = 0;
		let lastReport = 0;

		const finish = (err: Error | null) => {
			if (settled) return;
			settled = true;
			window.clearTimeout(timer);
			if (err) {
				request.destroy();
				reject(err);
			} else resolve({ content, reasoning, finishReason, firstByte: firstByte ?? secs(), total: secs(), usage });
		};
		const arm = (ms: number, why: string) => {
			window.clearTimeout(timer);
			timer = window.setTimeout(() => finish(new LlmHttpError(0, why)), ms);
		};
		const report = (force = false) => {
			const now = performance.now();
			if (!force && now - lastReport < 200) return;
			lastReport = now;
			opts.onProgress?.({ elapsed: secs(), firstByte, reasoningChars: reasoning.length, contentChars: content.length, tail: content.slice(-160) });
		};
		const handleEvent = (data: string) => {
			if (data === "[DONE]") return;
			let event: {
				choices?: { delta?: { content?: string | null; reasoning_content?: string | null; reasoning?: string | null }; finish_reason?: string | null }[];
				usage?: StreamResult["usage"];
				error?: { message?: string } | string;
			};
			try {
				event = JSON.parse(data) as typeof event;
			} catch {
				return;
			}
			if (event.error) {
				finish(new LlmHttpError(status || 500, typeof event.error === "string" ? event.error : (event.error.message ?? "error in the stream")));
				return;
			}
			const choice = event.choices?.[0];
			const delta = choice?.delta;
			if (delta?.content) content += delta.content;
			if (delta?.reasoning_content) reasoning += delta.reasoning_content;
			else if (delta?.reasoning) reasoning += delta.reasoning;
			if (choice?.finish_reason) finishReason = choice.finish_reason;
			if (event.usage) usage = event.usage;
		};

		const onAbort = () => finish(new LlmHttpError(0, "cancelled"));
		opts.signal?.addEventListener("abort", onAbort, { once: true });

		const request = http.request(
			url,
			{ method: "POST", headers: { "Content-Type": "application/json", Accept: "text/event-stream", ...headers, "Content-Length": new TextEncoder().encode(payload).length } },
			(res) => {
				status = res.statusCode ?? 0;
				res.setEncoding("utf8");
				res.on("data", (chunk: string) => {
					if (firstByte === null) firstByte = secs();
					arm(opts.idleMs, `the answer stopped: no data for ${Math.round(opts.idleMs / 1000)} s`);
					if (status < 200 || status >= 300) {
						raw += chunk;
						return;
					}
					buffer += chunk;
					let nl: number;
					while ((nl = buffer.indexOf("\n")) >= 0) {
						const line = buffer.slice(0, nl).trim();
						buffer = buffer.slice(nl + 1);
						if (line.startsWith("data:")) handleEvent(line.slice(5).trim());
					}
					report();
				});
				res.on("end", () => {
					if (status < 200 || status >= 300) {
						finish(new LlmHttpError(status, `HTTP ${status}: ${serverMessage(raw) || "no details"}`, raw.slice(0, 500)));
						return;
					}
					if (buffer.trim().startsWith("data:")) handleEvent(buffer.trim().slice(5).trim());
					report(true);
					finish(null);
				});
				res.on("error", (e) => finish(new LlmHttpError(0, `connection error: ${e.message}`)));
			},
		);
		request.on("error", (e) => finish(new LlmHttpError(0, `connection error: ${e.message}`)));
		arm(opts.firstByteMs, `no response: the server sent nothing for ${Math.round(opts.firstByteMs / 1000)} s`);
		request.end(payload);
		report(true);
	});
}
