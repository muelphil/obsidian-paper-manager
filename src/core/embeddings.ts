/**
 * Semantic search over papers with an embedding model (OpenAI-compatible POST /embeddings) and an
 * optional reranker (POST /rerank with {model, query, documents}, as served by Jina, Cohere-compatible
 * gateways, vLLM, Infinity, TEI …).
 *
 * Each paper is embedded from: title, authors, year, tags, abstract and its summary block. Vectors are
 * stored in <plugin folder>/embeddings.json together with a hash of that text, so only new or changed
 * papers are embedded again. Used by the table's semantic search, the Papers panel and MCP.
 */
import { App, Notice, TFile, debounce, getFrontMatterInfo, normalizePath } from "obsidian";
import type PaperManagerPlugin from "../main";
import { blockText, findBlock } from "./blocks";
import { postJson } from "./http";
import { resolveModel } from "./llm";
import { isPaper, readPaper, visibleTags } from "./paper";
import type { LlmEndpoint } from "./settings";

interface Stored {
	model: string;
	vectors: Record<string, { hash: string; v: number[] }>;
}

export interface SearchHit {
	file: TFile;
	score: number;
}

function hash(text: string): string {
	let h = 5381;
	for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) >>> 0;
	return `${h.toString(36)}-${text.length}`;
}

function cosine(a: number[], b: number[]): number {
	let dot = 0;
	let na = 0;
	let nb = 0;
	for (let i = 0; i < a.length && i < b.length; i++) {
		dot += a[i] * b[i];
		na += a[i] * a[i];
		nb += b[i] * b[i];
	}
	return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

function headers(app: App, endpoint: LlmEndpoint): Record<string, string> {
	const key = endpoint.secret ? app.secretStorage.getSecret(endpoint.secret) : null;
	return key ? { Authorization: `Bearer ${key}` } : {};
}

function base(endpoint: LlmEndpoint): string {
	return endpoint.baseUrl.trim().replace(/\/+$/, "");
}

export async function embed(app: App, endpoint: LlmEndpoint, model: string, inputs: string[]): Promise<number[][]> {
	const data = await postJson<{ data?: { embedding: number[]; index?: number }[] }>(
		`${base(endpoint)}/embeddings`,
		{ model, input: inputs },
		headers(app, endpoint),
	);
	const rows = data.data ?? [];
	if (rows.length !== inputs.length) throw new Error(`The embedding endpoint returned ${rows.length} vectors for ${inputs.length} texts.`);
	return rows.sort((x, y) => (x.index ?? 0) - (y.index ?? 0)).map((r) => r.embedding);
}

export async function rerank(app: App, endpoint: LlmEndpoint, model: string, query: string, documents: string[]): Promise<number[]> {
	const data = await postJson<{ results?: { index: number; relevance_score?: number; score?: number }[] }>(
		`${base(endpoint)}/rerank`,
		{ model, query, documents, top_n: documents.length },
		headers(app, endpoint),
	);
	const scores = new Array<number>(documents.length).fill(-Infinity);
	for (const r of data.results ?? []) scores[r.index] = r.relevance_score ?? r.score ?? 0;
	return scores;
}

export class EmbeddingIndex {
	private stored: Stored = { model: "", vectors: {} };
	private loaded = false;
	private building: Promise<number> | null = null;

	constructor(private plugin: PaperManagerPlugin) {
		const autoUpdate = debounce(() => {
			if (this.configured && plugin.settings.search.autoIndex) void this.update().catch((e) => console.debug("Paper Manager++: index update failed", e));
		}, 30000, true);
		plugin.registerEvent(plugin.app.metadataCache.on("changed", (file) => isPaper(plugin.app, file, plugin.settings) && autoUpdate()));
		plugin.registerEvent(
			plugin.app.vault.on("rename", (file, oldPath) => {
				const entry = this.stored.vectors[oldPath];
				if (entry) {
					delete this.stored.vectors[oldPath];
					this.stored.vectors[file.path] = entry;
					this.saveSoon();
				}
			}),
		);
	}

	private get app(): App {
		return this.plugin.app;
	}

	private get path(): string {
		return normalizePath(`${this.plugin.manifest.dir ?? `${this.app.vault.configDir}/plugins/${this.plugin.manifest.id}`}/embeddings.json`);
	}

	get configured(): boolean {
		return resolveModel(this.plugin.settings, this.plugin.settings.search.embeddingModel) !== null;
	}

	get size(): number {
		return Object.keys(this.stored.vectors).length;
	}

	private async load(): Promise<void> {
		if (this.loaded) return;
		this.loaded = true;
		try {
			if (await this.app.vault.adapter.exists(this.path)) this.stored = JSON.parse(await this.app.vault.adapter.read(this.path)) as Stored;
		} catch (e) {
			console.warn("Paper Manager++: could not read the embedding index; it will be rebuilt", e);
		}
	}

	private saveSoon = debounce(() => void this.app.vault.adapter.write(this.path, JSON.stringify(this.stored)), 2000, true);

	/** The text a paper is embedded from (and shown to the reranker). */
	async textFor(file: TFile): Promise<string> {
		const settings = this.plugin.settings;
		const paper = readPaper(this.app, file, settings);
		const fm = this.app.metadataCache.getFileCache(file)?.frontmatter ?? {};
		const content = await this.app.vault.cachedRead(file);
		const summary = findBlock(content, "summary");
		const body = content.slice(getFrontMatterInfo(content).contentStart);
		return [
			paper.title,
			paper.authors.slice(0, 8).join(", "),
			paper.year,
			visibleTags(paper, settings).join(", "),
			typeof fm.abstract === "string" ? fm.abstract : "",
			summary ? blockText(content, summary) : body.slice(0, 1500),
		]
			.filter(Boolean)
			.join("\n")
			.slice(0, 6000);
	}

	/** Embeds papers that are new or changed. Returns the number of papers embedded. */
	update(onProgress?: (done: number, total: number) => void): Promise<number> {
		this.building ??= this.doUpdate(onProgress).finally(() => (this.building = null));
		return this.building;
	}

	private async doUpdate(onProgress?: (done: number, total: number) => void): Promise<number> {
		await this.load();
		const target = resolveModel(this.plugin.settings, this.plugin.settings.search.embeddingModel);
		if (!target) throw new Error("No embedding model selected (Settings → AI models → Search).");
		const modelKey = `${target.endpoint.baseUrl}::${target.model}`;
		if (this.stored.model !== modelKey) this.stored = { model: modelKey, vectors: {} };
		const papers = this.app.vault.getMarkdownFiles().filter((f) => isPaper(this.app, f, this.plugin.settings));
		const alive = new Set(papers.map((f) => f.path));
		for (const path of Object.keys(this.stored.vectors)) if (!alive.has(path)) delete this.stored.vectors[path];
		const todo: { file: TFile; text: string; hash: string }[] = [];
		for (const file of papers) {
			const text = await this.textFor(file);
			const h = hash(text);
			if (this.stored.vectors[file.path]?.hash !== h) todo.push({ file, text, hash: h });
		}
		for (let i = 0; i < todo.length; i += 32) {
			const batch = todo.slice(i, i + 32);
			const vectors = await embed(this.app, target.endpoint, target.model, batch.map((b) => b.text));
			batch.forEach((b, j) => (this.stored.vectors[b.file.path] = { hash: b.hash, v: vectors[j] }));
			onProgress?.(Math.min(i + 32, todo.length), todo.length);
			this.saveSoon();
		}
		return todo.length;
	}

	/** Papers ranked by similarity to the query (reranked if a reranker is configured). */
	async search(query: string, limit = 50): Promise<SearchHit[]> {
		const target = resolveModel(this.plugin.settings, this.plugin.settings.search.embeddingModel);
		if (!target) throw new Error("No embedding model selected (Settings → AI models → Search).");
		const embedded = await this.update();
		if (embedded > 20) new Notice(`Semantic index: embedded ${embedded} papers.`);
		const [q] = await embed(this.app, target.endpoint, target.model, [query]);
		let hits = Object.entries(this.stored.vectors)
			.map(([path, entry]) => ({ file: this.app.vault.getAbstractFileByPath(path), score: cosine(q, entry.v) }))
			.filter((h): h is SearchHit => h.file instanceof TFile)
			.sort((a, b) => b.score - a.score)
			.slice(0, Math.max(limit, 30));
		const reranker = resolveModel(this.plugin.settings, this.plugin.settings.search.rerankModel);
		if (reranker && hits.length > 1) {
			const top = hits.slice(0, 30);
			const scores = await rerank(this.app, reranker.endpoint, reranker.model, query, await Promise.all(top.map((h) => this.textFor(h.file))));
			hits = top.map((h, i) => ({ file: h.file, score: scores[i] })).sort((a, b) => b.score - a.score).concat(hits.slice(30));
		}
		return hits.slice(0, limit);
	}
}
