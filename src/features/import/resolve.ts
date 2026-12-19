/**
 * Step 2: looks up metadata for references or titles and marks papers that are already in the vault.
 */
import { App, TFile } from "obsidian";
import { HttpError, mapLimit } from "../../core/http";
import { isPaper, readPaper } from "../../core/paper";
import type { PaperManagerSettings } from "../../core/settings";
import { arxivBase, normalizeTitle, titleSimilarity } from "./similarity";
import { bibMonth, parseBibAuthors, parseBibtexAll } from "../bibtex/bibtex";
import { extractReferences as extractReferencesFromText } from "./parse";
import { SOURCES, sourceById } from "./sources";
import { searchBibliographic } from "./sources/doi";
import { keyHint } from "./sources/keys";
import { arxivPdfAllowed, emptyMetadata, type Candidate, type FoundReference, type PaperMetadata, type PaperSource } from "./types";

/** At or above this title similarity a search hit is accepted without asking. */
const ACCEPT = 0.85;
/** Below this similarity a search hit is not shown at all. */
const SHOW = 0.5;

const ARXIV_ID = /^(\d{4}\.\d{4,5}|[a-z-]+(\.[A-Z]{2})?\/\d{7})(v\d+)?$/i;

/** Lookup of the papers already in the vault, by arXiv id, DOI and title. */
export class LibraryIndex {
	private byArxiv = new Map<string, TFile>();
	private byDoi = new Map<string, TFile>();
	private byTitle = new Map<string, TFile>();

	constructor(app: App, settings: PaperManagerSettings) {
		for (const file of app.vault.getMarkdownFiles()) {
			if (!isPaper(app, file, settings)) continue;
			const paper = readPaper(app, file, settings);
			const fm = app.metadataCache.getFileCache(file)?.frontmatter ?? {};
			const ids = [paper.paperId, String(fm.arxivId ?? ""), String(fm.doi ?? "")];
			for (const id of ids) {
				if (ARXIV_ID.test(id.trim())) this.byArxiv.set(arxivBase(id), file);
				else if (/^10\.\d{4,9}\//.test(id.trim())) this.byDoi.set(id.trim().toLowerCase(), file);
			}
			const doiUrl = /doi\.org\/(10\.\d{4,9}\/[^?#\s]+)/i.exec(paper.url);
			if (doiUrl) this.byDoi.set(doiUrl[1].toLowerCase(), file);
			const arxivUrl = /arxiv\.org\/(?:abs|pdf)\/([^\s?#]+?)(?:\.pdf)?$/i.exec(paper.url);
			if (arxivUrl) this.byArxiv.set(arxivBase(arxivUrl[1]), file);
			const title = normalizeTitle(paper.title);
			if (title) this.byTitle.set(title, file);
		}
	}

	find(meta: PaperMetadata): TFile | undefined {
		return (
			(meta.arxivId ? this.byArxiv.get(arxivBase(meta.arxivId)) : undefined) ??
			(meta.doi ? this.byDoi.get(meta.doi.toLowerCase()) : undefined) ??
			this.byTitle.get(normalizeTitle(meta.title))
		);
	}
}

function candidate(input: string, meta: PaperMetadata, index: LibraryIndex): Candidate {
	const existing = index.find(meta);
	return {
		input,
		meta,
		state: existing ? "exists" : "new",
		existing,
		message: existing ? "already in the vault" : "",
		selected: !existing,
	};
}

function errorText(e: unknown): string {
	return e instanceof Error ? e.message : String(e);
}

/** A paper from another platform counts as the same arXiv paper at this title similarity. */
const SAME_PAPER = 0.92;

/**
 * Papers found on another platform (ACL Anthology, a publisher DOI, ...) usually have an arXiv
 * version. If so, the arXiv id is attached (the PDF only for unpublished papers); link, venue, DOI and date stay those of the
 * platform the user pointed to.
 */
async function attachArxivVersion(meta: PaperMetadata): Promise<void> {
	// Only papers without an openly accessible PDF need it (for "Use arXiv PDF"); this saves an arXiv
	// request (3 s apart) for every other paper.
	if (meta.provider === "arxiv" || meta.arxivId || meta.pdfUrl) return;
	try {
		const hit = best(meta.title, (await sourceById("arxiv")?.searchTitle?.(meta.title)) ?? []);
		if (!hit || hit.similarity < SAME_PAPER) return;
		meta.arxivId = hit.meta.arxivId;
		// The arXiv PDF only for papers without a published version (see arxivPdfAllowed).
		if (!meta.pdfUrl && arxivPdfAllowed(meta)) meta.pdfUrl = hit.meta.pdfUrl;
		meta.abstract = meta.abstract || hit.meta.abstract;
		meta.comments = meta.comments || hit.meta.comments;
	} catch (e) {
		console.debug("Paper Manager++: arXiv lookup for a non-arXiv paper failed", e);
	}
}

/** Resolves links/ids; the result has one candidate per reference, in input order. */
export async function resolveReferences(
	refs: FoundReference[],
	index: LibraryIndex,
	onProgress: (done: number, total: number) => void,
): Promise<Candidate[]> {
	const results = new Map<FoundReference, Candidate>();
	let done = 0;
	const tasks: { source: PaperSource; batch: FoundReference[] }[] = [];
	for (const source of SOURCES) {
		const mine = refs.filter((r) => r.sourceId === source.id);
		if (mine.length === 0) continue;
		// Sources with a batch API get all ids at once; a failure then affects only that source.
		for (const batch of source.id === "arxiv" ? [mine] : mine.map((r) => [r])) tasks.push({ source, batch });
	}
	// Lookups run in parallel (four at a time); requests to the same service keep their spacing.
	await mapLimit(tasks, 4, async ({ source, batch }) => {
		{
			try {
				const found = await source.fetch(batch.map((r) => r.id));
				for (const ref of batch) {
					const meta = found.get(ref.id);
					if (meta) await attachArxivVersion(meta);
					results.set(
						ref,
						meta
							? candidate(ref.original, meta, index)
							: { input: ref.original, meta: null, state: "notfound", message: `not found on ${source.name}`, selected: false },
					);
				}
			} catch (e) {
				for (const ref of batch) {
					results.set(ref, { input: ref.original, meta: null, state: "error", message: errorText(e), selected: false });
				}
			}
			done += batch.length;
			onProgress(done, refs.length);
		}
	});
	return refs.map((r) => results.get(r)).filter((c): c is Candidate => c !== undefined);
}

interface Hit {
	meta: PaperMetadata;
	similarity: number;
}

function best(title: string, hits: PaperMetadata[]): Hit | null {
	let top: Hit | null = null;
	for (const meta of hits) {
		const similarity = titleSimilarity(title, meta.title);
		if (!top || similarity > top.similarity) top = { meta, similarity };
	}
	return top;
}


/** Sources that refused service (rate limit, bot check, outage) are skipped until this time. */
const sourceDownUntil = new Map<string, number>();
/** A title search on one source that takes longer is given up (Europe PMC sometimes needs 30 s). */
const TITLE_TIMEOUT_MS = 8000;

function timeout<T>(promise: Promise<T>, ms: number): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const timer = window.setTimeout(() => reject(new Error(`no answer within ${ms / 1000} s`)), ms);
		promise.then(
			(v) => (window.clearTimeout(timer), resolve(v)),
			(e: unknown) => (window.clearTimeout(timer), reject(e instanceof Error ? e : new Error(String(e)))),
		);
	});
}

/**
 * Searches all title sources at the same time and stops waiting as soon as one gives a good match
 * (ACCEPT), so one slow or failing service does not hold up every paper. arXiv (one request every
 * 3 s) is only asked when no other source found the paper. A source that refuses service is skipped
 * for five minutes.
 */
async function searchTitle(title: string): Promise<{ hit: Hit | null; errors: string[] }> {
	// Set inside the callbacks below; the cast keeps TypeScript from narrowing it to null.
	let top = null as Hit | null;
	const errors: string[] = [];
	// Sources still answering after the search ended must not change its result.
	let settled = false;
	const usable = (s: PaperSource) => !!s.searchTitle && (sourceDownUntil.get(s.id) ?? 0) < Date.now();
	const ask = async (source: PaperSource): Promise<void> => {
		try {
			const hit = best(title, (await timeout(source.searchTitle!(title), TITLE_TIMEOUT_MS)) ?? []);
			if (!settled && hit && (!top || hit.similarity > top.similarity)) top = hit;
		} catch (e) {
			const refused = e instanceof HttpError && (e.status === 429 || e.status === 403 || e.status === 202 || e.status >= 500);
			const badAnswer = e instanceof SyntaxError; // e.g. a bot-check page instead of JSON
			if (refused || badAnswer) sourceDownUntil.set(source.id, Date.now() + 5 * 60_000);
			const hint = e instanceof HttpError && (e.status === 429 || e.status === 403) ? keyHint(source.id) : "";
			if (!settled) {
				errors.push(
					(e instanceof HttpError ? `${source.name} unavailable (HTTP ${e.status})` : `${source.name}: ${errorText(e)}`) + (hint ? `: ${hint}` : ""),
				);
			}
		}
	};
	const good = () => !!top && top.similarity >= ACCEPT;
	const first = SOURCES.filter((s) => s.id !== "arxiv" && usable(s));
	await new Promise<void>((resolve) => {
		let pending = first.length;
		if (pending === 0) resolve();
		for (const source of first) {
			void ask(source).then(() => {
				pending--;
				if (good() || pending === 0) resolve();
			});
		}
	});
	const arxiv = sourceById("arxiv");
	if (!good() && arxiv && usable(arxiv)) await ask(arxiv);
	settled = true;
	// A preprint found elsewhere is upgraded to arXiv's own metadata (abstract, PDF, exact id). Published
	// papers keep their published metadata.
	if (top && top.meta.provider !== "arxiv" && top.meta.arxivId && arxivPdfAllowed(top.meta)) {
		try {
			const full = (await sourceById("arxiv")?.fetch([top.meta.arxivId]))?.get(top.meta.arxivId);
			if (full) top = { meta: full, similarity: top.similarity };
		} catch (e) {
			errors.push(`arXiv: ${errorText(e)}`);
		}
	}
	return { hit: top, errors };
}

/** Searches each title on the sources that support search and rates the best hit by similarity. */
export async function resolveTitles(
	titles: string[],
	index: LibraryIndex,
	onProgress: (done: number, total: number) => void,
): Promise<Candidate[]> {
	let done = 0;
	return mapLimit(titles, 8, async (title): Promise<Candidate> => {
		const { hit, errors } = await searchTitle(title);
		onProgress(++done, titles.length);
		if (!hit || hit.similarity < SHOW) {
			return {
				input: title,
				meta: null,
				state: "notfound",
				message: "no matching paper found" + (errors.length > 0 ? ` (${errors.join("; ")})` : ""),
				selected: false,
			};
		}
		{
			const c = candidate(title, hit.meta, index);
			c.similarity = hit.similarity;
			if (c.state === "new" && hit.similarity < ACCEPT) {
				c.state = "uncertain";
				c.selected = false;
				c.message = `title differs (${Math.round(hit.similarity * 100)}% match), please check`;
			}
			return c;
		}
	});
}

// ---- Reference-list entries, BibTeX, mentions ------------------------------------------------

/**
 * The probable title inside a reference string: the longest ". "-separated (or quoted) segment
 * that reads like prose — several words, not an author list.
 */
export function guessTitle(reference: string): string {
	const segments = reference
		.replace(/\s+/g, " ")
		// Sentence ends are marked first; a lookbehind would fail on iOS before 16.4.
		.replace(/([a-z0-9)\]"”])\.\s+/gi, "$1\uE000")
		.split(/\uE000|["“”]/)
		.map((s) => s.replace(/^[\s,;:]+|[\s,;:.]+$/g, ""))
		.filter((s) => s.split(" ").length >= 4 && !/\bet al\b/i.test(s) && !/^(in|proceedings|arxiv)\b/i.test(s));
	// Author lists are mostly short tokens separated by commas.
	const prose = segments.filter((s) => (s.match(/,/g) ?? []).length < s.split(" ").length / 3);
	return (prose.length ? prose : segments).sort((x, y) => y.length - x.length)[0] ?? "";
}

/** How well a found paper matches a free-text reference (0..1). */
function referenceMatch(meta: PaperMetadata, reference: string, guess: string): number {
	const t = normalizeTitle(meta.title);
	const r = normalizeTitle(reference);
	if (!t) return 0;
	let sim = guess ? titleSimilarity(meta.title, guess) : 0;
	// Verbatim containment only counts if the title is about as long as the guessed title:
	// a generic short title ("Retrieval-Augmented Generation") is contained in many references.
	if (r.includes(t) && (!guess || t.length >= normalizeTitle(guess).length * 0.8)) sim = Math.max(sim, 1);
	const refYear = /\b(19|20)\d{2}\b/.exec(reference)?.[0];
	const hitYear = /\d{4}/.exec(meta.date)?.[0];
	if (refYear && hitYear && Math.abs(Number(refYear) - Number(hitYear)) > 1) sim *= 0.8;
	return sim;
}

/** Resolves one free-text reference (a bibliography entry or a citation in a note). */
async function resolveCitation(reference: string, index: LibraryIndex): Promise<Candidate> {
	// Identifiers in the reference win.
	const refs = extractReferencesFromText(reference);
	if (refs.length > 0) {
		const [c] = await resolveReferences([refs[0]], index, () => undefined);
		if (c) return { ...c, input: reference };
	}
	const guess = guessTitle(reference);
	const found: PaperMetadata[] = [];
	const errors: string[] = [];
	const collect = async (name: string, run: () => Promise<PaperMetadata[] | undefined>) => {
		try {
			found.push(...((await run()) ?? []));
		} catch (e) {
			errors.push(e instanceof HttpError ? `${name} unavailable (HTTP ${e.status})` : `${name}: ${errorText(e)}`);
		}
	};
	await collect("Crossref", () => searchBibliographic(reference));
	if (guess) await collect("arXiv", async () => sourceById("arxiv")?.searchTitle?.(guess));
	let hits = found.map((meta) => ({ meta, similarity: referenceMatch(meta, reference, guess) }));
	if (guess && !hits.some((h) => h.similarity >= ACCEPT)) {
		await collect("OpenAlex", async () => sourceById("doi")?.searchTitle?.(guess));
		hits = found.map((meta) => ({ meta, similarity: referenceMatch(meta, reference, guess) }));
	}
	// Prefer the arXiv record on ties (it carries the PDF).
	hits.sort((a, b) => b.similarity - a.similarity || (a.meta.provider === "arxiv" ? -1 : 1));
	const top = hits[0];
	if (!top || top.similarity < SHOW) {
		return {
			input: reference,
			meta: null,
			state: "notfound",
			message: "no matching paper found" + (errors.length ? ` (${errors.join("; ")})` : ""),
			selected: false,
		};
	}
	await attachArxivVersion(top.meta);
	const c = candidate(reference, top.meta, index);
	c.similarity = top.similarity;
	if (c.state === "new" && top.similarity < ACCEPT) {
		c.state = "uncertain";
		c.selected = false;
		c.message = `title only partly matches (${Math.round(top.similarity * 100)}%), please check`;
	}
	return c;
}

export async function resolveCitations(
	references: string[],
	index: LibraryIndex,
	onProgress: (done: number, total: number) => void,
): Promise<Candidate[]> {
	let done = 0;
	return mapLimit(references, 8, async (reference) => {
		const c = await resolveCitation(reference, index);
		onProgress(++done, references.length);
		return c;
	});
}

/** BibTeX entries become candidates directly; arXiv ids / DOIs in them are looked up for full metadata. */
export async function resolveBibtex(
	source: string,
	index: LibraryIndex,
	onProgress: (done: number, total: number) => void,
): Promise<Candidate[]> {
	const entries = parseBibtexAll(source);
	let done = 0;
	return mapLimit(entries, 8, async (entry): Promise<Candidate> => {
		const f = entry.fields;
		const input = `@${entry.type}{${entry.key}}`;
		const ids = [f.eprint && /arxiv/i.test(f.archiveprefix ?? f.eprinttype ?? "arxiv") ? `arXiv:${f.eprint}` : "", f.doi ? `doi:${f.doi}` : "", f.url ?? ""].join(" ");
		const refs = extractReferencesFromText(ids);
		let c: Candidate | undefined;
		if (refs.length > 0) {
			[c] = await resolveReferences([refs[0]], index, () => undefined);
		}
		if (!c?.meta) {
			if (!f.title) {
				onProgress(++done, entries.length);
				return { input, meta: null, state: "notfound", message: "entry has no title", selected: false };
			}
			const meta = emptyMetadata("bibtex");
			meta.title = f.title;
			meta.authors = parseBibAuthors(f.author ?? "");
			const month = bibMonth(f.month);
			meta.date = f.year ? (month ? `${f.year}-${month}` : f.year) : "";
			meta.abstract = f.abstract ?? "";
			meta.venue = f.booktitle ?? f.journal ?? "";
			meta.doi = f.doi ?? "";
			meta.url = f.url ?? (meta.doi ? `https://doi.org/${meta.doi}` : "");
			await attachArxivVersion(meta);
			c = candidate(input, meta, index);
		}
		onProgress(++done, entries.length);
		return { ...c, input };
	});
}

/** Something that names a paper inside a note: the exact text to link, plus what is known about it. */
export interface Mention {
	line?: number;
	/** Exact text in the note that becomes the link's display text (or, for URLs, gets a link appended). */
	anchor: string;
	title?: string;
	/** A link, arXiv id or DOI if the note gives one. */
	identifier?: string;
	/** A free-text citation, e.g. "Lewis et al. (2020) Retrieval-augmented generation …". */
	citation?: string;
	firstAuthor?: string;
	year?: string;
	/** False if the mention alone is not enough to find the paper online (e.g. only "Smith et al. 2024"). */
	searchable?: boolean;
}

export async function resolveMentions(
	mentions: Mention[],
	index: LibraryIndex,
	onProgress: (done: number, total: number) => void,
): Promise<Candidate[]> {
	const out: Candidate[] = [];
	for (const m of mentions) {
		let c: Candidate | undefined;
		const refs = m.identifier ? extractReferencesFromText(m.identifier) : [];
		if (refs.length > 0) [c] = await resolveReferences([refs[0]], index, () => undefined);
		if ((!c || !c.meta) && m.title) [c] = await resolveTitles([m.title], index, () => undefined);
		if ((!c || !c.meta) && m.citation) c = await resolveCitation(m.citation, index);
		c ??= { input: m.anchor, meta: null, state: "notfound", message: "nothing to search for", selected: false };
		out.push({ ...c, input: m.title || m.anchor, anchor: m.anchor });
		onProgress(out.length, mentions.length);
	}
	return out;
}
