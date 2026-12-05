/**
 * LLM access through OpenAI-compatible endpoints (OpenAI, OpenRouter, Ollama, vLLM, LM Studio, ...).
 * Endpoints are configured in the settings; API keys are stored in Obsidian's secret storage and
 * the settings hold only the name of the secret.
 *
 * A model is referenced as "<endpoint id>::<model id>" (see modelRef / resolveModel).
 */
import type { App } from "obsidian";
import { getJson, postJson } from "./http";
import { canStream, LlmHttpError, streamChat, type StreamProgress } from "./llm-stream";
import type { LlmEndpoint, PaperManagerSettings, ReasoningEffort } from "./settings";

export interface ChatMessage {
	role: "system" | "user" | "assistant";
	content: string;
}

export interface ChatOptions {
	temperature?: number;
	maxTokens?: number;
	/** Structured output: the answer must match this JSON schema (OpenAI-style response_format). */
	jsonSchema?: { name: string; schema: Record<string, unknown> };
	/** Ask the model not to reason/think first (fast extraction tasks). Overridden by reasoning. */
	noReasoning?: boolean;
	/** Reasoning effort; "none" is the same as noReasoning. */
	reasoning?: ReasoningEffort;
	/** Give up (and retry) after this long without any response; default depends on the task. */
	timeoutMs?: number;
	/** Receives a readable log of what happens (request, reasoning setting, timing, retries, errors). */
	trace?: (line: string, level?: TraceLevel) => void;
	/** Live progress while the answer streams in (desktop only). */
	onProgress?: (p: StreamProgress) => void;
	signal?: AbortSignal;
	/** How often to retry after a server error or no response (default 2, quick tasks 3). */
	retries?: number;
	/** Do not throw on an empty answer (model test with a tiny token limit). */
	allowEmpty?: boolean;
}

export type TraceLevel = "info" | "warn" | "error";

/** The last model requests of this session, for "Copy log" and the settings test. */
export const recentLlmLog: string[] = [];
function remember(line: string): void {
	recentLlmLog.push(`${new Date().toLocaleTimeString()} ${line}`);
	if (recentLlmLog.length > 300) recentLlmLog.splice(0, recentLlmLog.length - 300);
}

const SEPARATOR = "::";

export function modelRef(endpoint: LlmEndpoint, model: string): string {
	return `${endpoint.id}${SEPARATOR}${model}`;
}

export function resolveModel(
	settings: PaperManagerSettings,
	ref: string,
): { endpoint: LlmEndpoint; model: string } | null {
	const i = ref.indexOf(SEPARATOR);
	if (i < 0) return null;
	const endpoint = settings.llm.endpoints.find((e) => e.id === ref.slice(0, i));
	const model = ref.slice(i + SEPARATOR.length);
	return endpoint && model ? { endpoint, model } : null;
}

/** All models of all endpoints as [ref, label] pairs, for dropdowns. */
export function modelChoices(settings: PaperManagerSettings): [string, string][] {
	return settings.llm.endpoints.flatMap((e) =>
		e.models.map((m): [string, string] => [modelRef(e, m), `${e.name || e.baseUrl} — ${m}`]),
	);
}

function baseUrl(endpoint: LlmEndpoint): string {
	return endpoint.baseUrl.trim().replace(/\/+$/, "");
}

function headers(app: App, endpoint: LlmEndpoint): Record<string, string> {
	const key = endpoint.secret ? app.secretStorage.getSecret(endpoint.secret) : null;
	return key ? { Authorization: `Bearer ${key}` } : {};
}

/** Asks the endpoint which models it serves (GET /models). */
export async function listModels(app: App, endpoint: LlmEndpoint): Promise<string[]> {
	const data = await getJson<{ data?: { id?: string }[]; models?: { name?: string; id?: string }[] }>(
		`${baseUrl(endpoint)}/models`,
		headers(app, endpoint),
	);
	const ids = [
		...(data.data ?? []).map((m) => m.id),
		...(data.models ?? []).map((m) => m.id ?? m.name),
	].filter((id): id is string => typeof id === "string" && id.length > 0);
	return [...new Set(ids)].sort((a, b) => a.localeCompare(b));
}

interface ChatResponse {
	choices?: { message?: { content?: string | null }; finish_reason?: string }[];
}

/**
 * Optional request parameters, from most to least specific. Endpoints differ in what they accept
 * (OpenAI: reasoning_effort, response_format; vLLM/Qwen: chat_template_kwargs.enable_thinking; others
 * reject unknown fields with HTTP 400). The first level an endpoint accepts is remembered.
 */
const acceptedLevel = new Map<string, number>();

function effortOf(options: ChatOptions): ReasoningEffort {
	return options.reasoning ?? (options.noReasoning ? "none" : "default");
}

function extras(options: ChatOptions, level: number): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	const effort = effortOf(options);
	if (options.jsonSchema && level <= 3) {
		out.response_format = { type: "json_schema", json_schema: { name: options.jsonSchema.name, strict: true, schema: options.jsonSchema.schema } };
	}
	// Level 1: models that cannot switch reasoning off (GPT-OSS rejects "none") get the lowest effort.
	if (effort === "none") {
		if (level <= 1) out.reasoning_effort = level === 0 ? "none" : "low";
		if (level <= 2) out.chat_template_kwargs = { enable_thinking: false };
	} else if (effort !== "default") {
		// Level 1 and 2: the endpoint rejected reasoning_effort; thinking-switch models then just think.
		if (level === 0) out.reasoning_effort = effort;
		else if (level <= 2) out.chat_template_kwargs = { enable_thinking: true };
	}
	return out;
}
const LAST_LEVEL = 4;
/**
 * Quick tasks (extraction, matching) have short answers. Shared endpoints sometimes never answer a request
 * (Blablador: no bytes at all, then HTTP 502 after 60 s, while good requests start within ~1 s), so
 * these give up early and retry instead of waiting a minute.
 */
const QUICK_TIMEOUT_MS = 20_000;
/** Gateway errors and stalled requests are usually transient on shared endpoints (e.g. Blablador's proxy). */
const isTransient = (e: unknown) =>
	(e instanceof LlmHttpError && (e.status === 0 || e.status >= 500)) || (e instanceof Error && /HTTP (502|503|504)|did not answer/.test(e.message));

/** What the reasoning setting of a level means, for the log. */
function levelText(options: ChatOptions, level: number): string {
	const effort = effortOf(options);
	if (effort === "default") return "reasoning: model default";
	if (effort !== "none") return level === 0 ? `reasoning_effort=${effort}` : level <= 2 ? "reasoning_effort rejected; enable_thinking=true" : "endpoint accepts no reasoning setting; model default";
	return ["reasoning off requested (reasoning_effort=none, enable_thinking=false)", "reasoning_effort=none rejected; using reasoning_effort=low (lowest this model accepts)", "reasoning_effort rejected; only enable_thinking=false", "endpoint accepts no reasoning setting; model default", "endpoint accepts no extra parameters; model default"][level] ?? "";
}

interface Answer {
	content: string;
	reasoning: string;
	finishReason: string | null;
	firstByte: number | null;
	total: number;
	reasoningTokens: number | null;
	completionTokens: number | null;
}

/** One chat completion (POST /chat/completions); returns the assistant's text. */
export async function chat(
	app: App,
	endpoint: LlmEndpoint,
	model: string,
	messages: ChatMessage[],
	options: ChatOptions = {},
): Promise<string> {
	return (await chatDetailed(app, endpoint, model, messages, options)).content;
}

/** chat() with timing and reasoning details (used by the model test in the settings). */
export async function chatDetailed(
	app: App,
	endpoint: LlmEndpoint,
	model: string,
	messages: ChatMessage[],
	options: ChatOptions = {},
): Promise<Answer & { levelNote: string }> {
	const log = (line: string, level: TraceLevel = "info") => {
		remember(`[${model}] ${line}`);
		options.trace?.(line, level);
	};
	const body: Record<string, unknown> = { model, messages };
	if (options.temperature !== undefined) body.temperature = options.temperature;
	if (options.maxTokens) body.max_tokens = options.maxTokens;
	// What an endpoint accepts depends on the parameters asked for, so it is remembered per effort.
	const key = `${endpoint.baseUrl}::${model}::${effortOf(options)}`;
	const quick = effortOf(options) === "none";
	const wantsExtras = !!options.jsonSchema || effortOf(options) !== "default";
	let level = wantsExtras ? (acceptedLevel.get(key) ?? 0) : LAST_LEVEL;
	let retries = options.retries ?? (quick ? 3 : 2);
	const promptChars = messages.reduce((n, m) => n + m.content.length, 0);
	// Quick tasks: answers start within ~1-2 s; long prompts (summaries) need time to read the paper first.
	const firstByteMs = options.timeoutMs ?? (quick ? QUICK_TIMEOUT_MS : promptChars > 60_000 ? 120_000 : 60_000);
	const url = `${baseUrl(endpoint)}/chat/completions`;
	const streaming = canStream();
	log(`Request to ${endpoint.name || baseUrl(endpoint)}: ${promptChars.toLocaleString()} characters of prompt${streaming ? ", streaming" : ""}.`);
	let answer: Answer;
	for (let attempt = 1; ; attempt++) {
		const extra = extras(options, level);
		if (wantsExtras) log(levelText(options, level));
		try {
			if (options.signal?.aborted) throw new LlmHttpError(0, "cancelled");
			if (streaming) {
				const r = await streamChat(url, { ...body, ...extra }, headers(app, endpoint), {
					firstByteMs,
					idleMs: 60_000,
					onProgress: options.onProgress,
					signal: options.signal,
				});
				answer = {
					content: r.content,
					reasoning: r.reasoning,
					finishReason: r.finishReason,
					firstByte: r.firstByte,
					total: r.total,
					reasoningTokens: r.usage?.completion_tokens_details?.reasoning_tokens ?? null,
					completionTokens: r.usage?.completion_tokens ?? null,
				};
			} else {
				const t0 = performance.now();
				const data = await postJson<ChatResponse>(url, { ...body, ...extra }, headers(app, endpoint), firstByteMs);
				const choice = data.choices?.[0];
				const message = choice?.message as { content?: string | null; reasoning_content?: string; reasoning?: string } | undefined;
				answer = {
					content: message?.content ?? "",
					reasoning: message?.reasoning_content ?? message?.reasoning ?? "",
					finishReason: choice?.finish_reason ?? null,
					firstByte: null,
					total: (performance.now() - t0) / 1000,
					reasoningTokens: null,
					completionTokens: null,
				};
			}
			if (wantsExtras) acceptedLevel.set(key, level);
			if (options.jsonSchema) {
				log(level <= 3 ? "Structured output (JSON schema) accepted by the server." : "The server does not support structured output; the answer is parsed as free JSON.", level <= 3 ? "info" : "warn");
			}
			break;
		} catch (e) {
			const message = e instanceof Error ? e.message : String(e);
			if (message === "cancelled") {
				log("Cancelled.", "warn");
				throw e;
			}
			// HTTP 400/422: an optional parameter is not supported; retry with fewer.
			if (level < LAST_LEVEL && /HTTP (400|422)/.test(message)) {
				log(`Server rejected the parameters (${message}); trying with fewer.`, "warn");
				level++;
				continue;
			}
			if (retries-- > 0 && isTransient(e)) {
				log(`Attempt ${attempt} failed: ${message}. Retrying…`, "warn");
				continue;
			}
			log(`Failed: ${message}`, "error");
			throw e;
		}
	}
	const timing = `${answer.firstByte !== null ? `first byte after ${answer.firstByte.toFixed(1)} s, ` : ""}done after ${answer.total.toFixed(1)} s`;
	const reasoningInfo =
		answer.reasoning.length > 0 || (answer.reasoningTokens ?? 0) > 0
			? `reasoning: ${answer.reasoningTokens ?? "~" + Math.round(answer.reasoning.length / 4)} tokens`
			: "reasoning: none";
	log(`Answer: ${answer.content.length.toLocaleString()} characters (${timing}; ${reasoningInfo}${answer.completionTokens ? `; ${answer.completionTokens} output tokens` : ""}).`);
	if (answer.finishReason === "length") log("The answer was cut off at the token limit.", "warn");
	const levelNote = levelText(options, level);
	// Some reasoning models put their thoughts into the answer despite the request.
	answer.content = answer.content.replace(/^\s*<think>[\s\S]*?<\/think>\s*/, "");
	if (!answer.content.trim() && !options.allowEmpty) {
		log("The model returned an empty answer.", "error");
		throw new Error(answer.finishReason === "length" ? "The model used up its token limit before answering (reasoning?)." : "The model returned an empty answer.");
	}
	return { ...answer, levelNote };
}
/** The model for a task: the task model, otherwise the summarizer model. */
export function taskModel(settings: PaperManagerSettings): { endpoint: LlmEndpoint; model: string } | null {
	return resolveModel(settings, settings.llm.taskModel) ?? resolveModel(settings, settings.summarizer.model);
}

/** Parses the first JSON object or array in a model answer (tolerates code fences and prose). */
export function parseJsonAnswer<T>(answer: string): T {
	const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(answer);
	const text = (fenced ? fenced[1] : answer).trim();
	const start = text.search(/[[{]/);
	if (start < 0) throw new Error("The model did not answer with JSON.");
	const open = text[start];
	const close = open === "[" ? "]" : "}";
	const end = text.lastIndexOf(close);
	if (end <= start) throw new Error("The model's JSON answer is incomplete.");
	return JSON.parse(text.slice(start, end + 1)) as T;
}

/** Chat with the task model and parse a JSON answer. Throws a readable error if no model is set. */
export async function chatJson<T>(
	app: App,
	settings: PaperManagerSettings,
	messages: ChatMessage[],
	options: ChatOptions = {},
): Promise<T> {
	const target = taskModel(settings);
	if (!target) throw new Error("No model selected. Choose one under Settings → Paper Manager++ → LLM endpoints.");
	const answer = await chat(app, target.endpoint, target.model, messages, { temperature: 0, ...options, reasoning: settings.llm.taskReasoning });
	return parseJsonAnswer<T>(answer);
}
