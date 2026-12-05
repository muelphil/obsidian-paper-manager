/**
 * Helpers for sources whose metadata lives in a landing page's citation_* / dc.* meta tags
 * (Highwire Press tags, read by Google Scholar and therefore set by most publishers and proceedings).
 */
import { getText } from "../../../core/http";
import { emptyMetadata, type FoundReference, type PaperMetadata, type PaperSource } from "../types";

export async function fetchPage(url: string): Promise<Document> {
	return new DOMParser().parseFromString(await getText(url), "text/html");
}

const clean = (s: string) => s.replace(/\s+/g, " ").trim();

/** All non-empty values of <meta name|property="…"> (case-insensitive), in page order. */
export function metaValues(doc: Document, ...names: string[]): string[] {
	const wanted = new Set(names.map((n) => n.toLowerCase()));
	const values: string[] = [];
	for (const el of Array.from(doc.getElementsByTagName("meta"))) {
		const name = (el.getAttribute("name") ?? el.getAttribute("property") ?? "").toLowerCase();
		const content = clean(el.getAttribute("content") ?? "");
		if (wanted.has(name) && content) values.push(content);
	}
	return values;
}

export function metaValue(doc: Document, ...names: string[]): string {
	return metaValues(doc, ...names)[0] ?? "";
}

/** "Vaswani, Ashish" -> "Ashish Vaswani"; names without a comma stay as they are. */
export function flipName(name: string): string {
	const m = /^([^,]+),\s*([^,]+)$/.exec(name.trim());
	return m ? `${m[2]} ${m[1]}` : name.trim();
}

/** "2023/07/03", "2023-07", "2023" -> ISO; anything else is reduced to the year if one is found. */
export function normalizeDate(raw: string): string {
	const m = /^(\d{4})(?:[-/](\d{1,2})(?:[-/](\d{1,2}))?)?/.exec(raw.trim());
	if (m) return [m[1], m[2], m[3]].filter(Boolean).map((p, i) => (i === 0 ? p : p.padStart(2, "0"))).join("-");
	return /\b(19|20)\d{2}\b/.exec(raw)?.[0] ?? "";
}

/** Finds a DOI in a meta value such as "doi:10.1234/x" or "https://doi.org/10.1234/x". */
export function doiIn(value: string): string {
	return (/10\.\d{4,9}\/[^\s"'<>]+/.exec(value)?.[0] ?? "").replace(/[.,;]+$/, "");
}

/** Reads the common citation_* / dc.* tags. The landing page is `pageUrl`; pdfUrl is the page's citation_pdf_url. */
export function citationMetadata(doc: Document, pageUrl: string, provider: string): PaperMetadata {
	const meta = emptyMetadata(provider);
	meta.title = metaValue(doc, "citation_title", "dc.title", "og:title");
	meta.authors = metaValues(doc, "citation_author");
	if (meta.authors.length === 0) meta.authors = metaValues(doc, "dc.creator");
	meta.authors = meta.authors.map(flipName);
	meta.date = normalizeDate(
		metaValue(doc, "citation_publication_date", "citation_date", "citation_online_date", "dc.date", "citation_year"),
	);
	meta.abstract = metaValue(doc, "citation_abstract", "dc.description");
	if (!meta.abstract) {
		const el = doc.querySelector("#abstract, .paper-abstract, .abstract, section.abstract");
		meta.abstract = clean(el?.textContent ?? "").replace(/^abstract\s*/i, "");
	}
	meta.venue = metaValue(doc, "citation_conference_title", "citation_journal_title", "citation_inbook_title", "dc.source");
	meta.doi = doiIn(metaValue(doc, "citation_doi")) || metaValues(doc, "dc.identifier", "prism.doi").map(doiIn).find(Boolean) || "";
	meta.pdfUrl = metaValue(doc, "citation_pdf_url");
	meta.url = pageUrl;
	return meta;
}

/**
 * Runs `lookup` for each id; a failing id is logged and left out. With a single id (how resolve.ts
 * calls non-batch sources) the error is rethrown so the user sees the reason instead of "not found".
 */
export async function fetchEach(
	ids: string[],
	name: string,
	lookup: (id: string) => Promise<PaperMetadata | null>,
): Promise<Map<string, PaperMetadata>> {
	const result = new Map<string, PaperMetadata>();
	for (const id of ids) {
		try {
			const meta = await lookup(id);
			if (meta) result.set(id, meta);
		} catch (e) {
			console.debug(`Paper Manager++: ${name} lookup failed for ${id}`, e);
			if (ids.length === 1) throw e;
		}
	}
	return result;
}

/** Applies each pattern to the text; `toId` turns a match into the source's id (null skips it). */
export function extractWith(
	sourceId: string,
	text: string,
	patterns: RegExp[],
	toId: (m: RegExpMatchArray) => string | null = (m) => m[1],
): FoundReference[] {
	const found: FoundReference[] = [];
	for (const pattern of patterns) {
		for (const m of text.matchAll(pattern)) {
			const id = toId(m);
			// An optional "lead" group (a lookbehind substitute) is not part of the reference.
			const lead = m.groups?.lead?.length ?? 0;
			if (id) found.push({ sourceId, id, original: m[0].slice(lead).replace(/[.,;:]+$/, ""), index: (m.index ?? 0) + lead });
		}
	}
	return found;
}

/**
 * A source for proceedings sites whose pages carry complete citation_* tags (PMLR, NeurIPS, CVF).
 * `pageUrl` maps an id to its HTML landing page.
 */
export function metaPageSource(opts: {
	id: string;
	name: string;
	patterns: RegExp[];
	toId: (m: RegExpMatchArray) => string | null;
	pageUrl: (id: string) => string;
}): PaperSource {
	return {
		id: opts.id,
		name: opts.name,
		extract: (text) => extractWith(opts.id, text, opts.patterns, opts.toId),
		fetch: (ids) =>
			fetchEach(ids, opts.name, async (id) => {
				const url = opts.pageUrl(id);
				const meta = citationMetadata(await fetchPage(url), url, opts.id);
				return meta.title ? meta : null;
			}),
	};
}
