/**
 * Finds a mentioned paper in the user's own library before anything is searched online:
 * by identifier (arXiv id / DOI), by title similarity (also against aliases), and by first author +
 * year. Ambiguous cases can be decided by an LLM judge.
 */
import type { App, TFile } from "obsidian";
import { chatJson, taskModel } from "../../core/llm";
import { isPaper, lastName, readPaper } from "../../core/paper";
import type { PaperManagerSettings } from "../../core/settings";
import { extractReferences } from "./parse";
import { arxivBase, normalizeTitle, titleSimilarity } from "./similarity";

export interface LocalQuery {
	title?: string;
	firstAuthor?: string;
	year?: string;
	identifier?: string;
	/** The text around the mention, for the LLM judge. */
	context?: string;
}

export interface LocalHit {
	file: TFile;
	/** How it was found, shown to the user. */
	reason: string;
}

interface Entry {
	file: TFile;
	title: string;
	names: string[]; // normalized title + aliases
	author: string; // normalized last name of the first author
	short: string; // name before a colon, e.g. "ragbench" in "RAGBench: …"
	year: string;
	ids: string[]; // arXiv base ids and lowercase DOIs
}

const ARXIV_ID = /^(\d{4}\.\d{4,5}|[a-z-]+(\.[A-Z]{2})?\/\d{7})(v\d+)?$/i;
const ACCEPT_TITLE = 0.9;
const CANDIDATE_TITLE = 0.7;

/** The name of a system/paper before a colon ("RAGLens: Toward …" → "raglens"); "" if there is none. */
function shortName(title: string): string {
	const m = /^\s*([^:]{3,40}):/.exec(title);
	return m ? m[1].toLowerCase().replace(/[^a-z0-9]/g, "") : "";
}

function normName(name: string): string {
	return name
		.normalize("NFKD")
		.replace(/[̀-ͯ]/g, "")
		.replace(/ł/g, "l")
		.toLowerCase()
		.replace(/[^a-z]/g, "");
}

/**
 * The single paper among the entries, also when the vault has several copies of it (same title):
 * then the first by path. Null if the entries are different papers or empty.
 */
function samePaper(entries: Entry[]): Entry | null {
	if (entries.length === 0) return null;
	const titles = new Set(entries.map((e) => normalizeTitle(e.title)));
	return titles.size === 1 ? [...entries].sort((a, b) => a.file.path.localeCompare(b.file.path))[0] : null;
}

export class LocalLibrary {
	private entries: Entry[] = [];

	constructor(
		private app: App,
		private settings: PaperManagerSettings,
	) {
		for (const file of app.vault.getMarkdownFiles()) {
			if (!isPaper(app, file, settings)) continue;
			const paper = readPaper(app, file, settings);
			const fm = app.metadataCache.getFileCache(file)?.frontmatter ?? {};
			const aliases = Array.isArray(fm.aliases) ? fm.aliases.map(String) : typeof fm.aliases === "string" ? [fm.aliases] : [];
			const ids = [paper.paperId, String(fm.arxivId ?? ""), String(fm.doi ?? ""), paper.url]
				.flatMap((v) => {
					const t = v.trim();
					if (ARXIV_ID.test(t)) return [arxivBase(t)];
					if (/^10\.\d{4,9}\//.test(t)) return [t.toLowerCase()];
					const url = /arxiv\.org\/(?:abs|pdf)\/([^\s?#]+?)(?:\.pdf)?$/i.exec(t);
					return url ? [arxivBase(url[1])] : [];
				});
			this.entries.push({
				file,
				title: paper.title,
				names: [paper.title, file.basename, ...aliases].map(normalizeTitle).filter(Boolean),
				author: normName(lastName(paper.authors[0] ?? "")),
				short: shortName(paper.title) || shortName(file.basename.replace(/^\(([^)]+)\)\s*/, "$1: ")),
				year: paper.year,
				ids,
			});
		}
	}

	private byIdentifier(identifier: string): Entry | undefined {
		for (const ref of extractReferences(identifier)) {
			const id = ref.sourceId === "arxiv" ? arxivBase(ref.id) : ref.id.toLowerCase();
			const hit = this.entries.find((e) => e.ids.includes(id));
			if (hit) return hit;
		}
		return undefined;
	}

	/** Finds the paper; uses the LLM judge (if a model is configured) for ambiguous cases. */
	async find(q: LocalQuery): Promise<LocalHit | null> {
		if (q.identifier) {
			const hit = this.byIdentifier(q.identifier);
			if (hit) return { file: hit.file, reason: "same identifier" };
		}
		const author = q.firstAuthor ? normName(lastName(q.firstAuthor)) : "";
		const sameAuthorYear = (e: Entry) => !!author && e.author === author && (!q.year || e.year === q.year);
		let candidates: Entry[] = [];
		if (q.title) {
			const t = normalizeTitle(q.title);
			const scored = this.entries
				.map((e) => ({ e, s: Math.max(...e.names.map((n) => (n === t ? 1 : titleSimilarity(n, t)))) }))
				.sort((a, b) => b.s - a.s);
			const best = scored[0];
			if (best && (best.s >= ACCEPT_TITLE || (best.s >= 0.8 && sameAuthorYear(best.e)))) {
				return { file: best.e.file, reason: `title ${Math.round(best.s * 100)}% similar` };
			}
			// Paraphrased titles: the same first author and a moderately similar title are enough.
			const sameAuthor = (e: Entry) => !!author && e.author === author;
			const agreeing = samePaper(scored.filter((x) => x.s >= 0.5 && sameAuthor(x.e)).map((x) => x.e));
			if (agreeing) return { file: agreeing.file, reason: "same first author, similar title" };
			// Named systems: "RAGLens: …" in the note and "(RAGLens) …" / "RAGLens: …" in the library.
			const short = shortName(q.title);
			const named = samePaper(short.length >= 4 ? this.entries.filter((e) => e.short === short) : []);
			if (named && (!author || sameAuthor(named) || !named.author)) {
				return { file: named.file, reason: `same name "${q.title.split(":")[0].trim()}"` };
			}
			candidates = scored.filter((x) => x.s >= CANDIDATE_TITLE).slice(0, 4).map((x) => x.e);
		}
		if (author) {
			const byAuthor = this.entries.filter(sameAuthorYear);
			if (!q.title && byAuthor.length === 1) return { file: byAuthor[0].file, reason: "first author and year" };
			for (const e of byAuthor) if (!candidates.includes(e)) candidates.push(e);
		}
		if (candidates.length === 0) return null;
		return this.judge(q, candidates.slice(0, 6));
	}

	private async judge(q: LocalQuery, candidates: Entry[]): Promise<LocalHit | null> {
		if (!taskModel(this.settings)) return null;
		try {
			const answer = await chatJson<{ index: number | null }>(
				this.app,
				this.settings,
				[
					{
						role: "system",
						content:
							"Decide whether a paper mentioned in a note is one of the papers in the user's library. Answer with JSON {\"index\": <number of the matching library paper, or null if none matches>}. Only choose a paper if you are confident it is the same paper.",
					},
					{
						role: "user",
						content:
							`Mention: ${q.context ?? ""}\nTitle: ${q.title ?? "unknown"}\nFirst author: ${q.firstAuthor ?? "unknown"}\nYear: ${q.year ?? "unknown"}\n\nLibrary papers:\n` +
							candidates.map((c, i) => `${i}: ${c.title} (${c.author || "?"}, ${c.year || "?"})`).join("\n"),
					},
				],
				{
					noReasoning: true,
					jsonSchema: {
						name: "library_match",
						schema: { type: "object", properties: { index: { type: ["integer", "null"] } }, required: ["index"], additionalProperties: false },
					},
				},
			);
			const chosen = typeof answer.index === "number" ? candidates[answer.index] : undefined;
			return chosen ? { file: chosen.file, reason: "matched by the LLM" } : null;
		} catch (e) {
			console.debug("Paper Manager++: LLM judge failed", e);
			return null;
		}
	}
}
