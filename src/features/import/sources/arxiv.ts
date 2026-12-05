/** arXiv: ids, arxiv.org / alphaxiv / Hugging Face / Semantic Scholar arXiv links, arXiv DOIs; metadata from the arXiv API. */
import { getText } from "../../../core/http";
import { arxivBase } from "../similarity";
import { emptyMetadata, type FoundReference, type PaperMetadata, type PaperSource } from "../types";

const API = "https://export.arxiv.org/api/query";
const NEW_ID = String.raw`\d{4}\.\d{4,5}(?:v\d+)?`;
const OLD_ID = String.raw`[a-z-]+(?:\.[A-Z]{2})?\/\d{7}(?:v\d+)?`;
const ID = `(?:${NEW_ID}|${OLD_ID})`;

const PATTERNS: RegExp[] = [
	new RegExp(
		String.raw`https?:\/\/(?:www\.|export\.)?(?:arxiv\.org\/(?:abs|pdf|html)|alphaxiv\.org\/(?:abs|overview|pdf)|(?:huggingface|hf)\.co\/papers|semanticscholar\.org\/arxiv)\/(${ID})(?:\.pdf)?`,
		"gi",
	),
	new RegExp(String.raw`(?:https?:\/\/(?:dx\.)?doi\.org\/)?10\.48550\/arxiv\.(${ID})`, "gi"),
	new RegExp(String.raw`arxiv\s*:\s*(${ID})`, "gi"),
	// Bare new-style ids. Old-style ids are too ambiguous without a prefix. The "lead" group stands in
	// for a lookbehind (unsupported on iOS before 16.4) and is cut from the match below.
	new RegExp(String.raw`(?<lead>^|[^\w./-])(?<id>${NEW_ID})(?![\w/-]|\.\d)`, "g"),
];

/** New-style ids start with YYMM; this rejects numbers such as 2024.1234 with an impossible month. */
function plausible(id: string): boolean {
	const m = /^(\d{2})(\d{2})\./.exec(id);
	if (!m) return true;
	const month = Number(m[2]);
	return month >= 1 && month <= 12;
}

function text(parent: Element, tag: string): string {
	return (parent.getElementsByTagName(tag)[0]?.textContent ?? "").replace(/\s+/g, " ").trim();
}

function parseFeed(xml: string): PaperMetadata[] {
	const doc = new DOMParser().parseFromString(xml, "application/xml");
	const papers: PaperMetadata[] = [];
	for (const entry of Array.from(doc.getElementsByTagName("entry"))) {
		const idUrl = text(entry, "id");
		const id = /arxiv\.org\/abs\/(.+)$/.exec(idUrl)?.[1];
		const title = text(entry, "title");
		if (!id || !title) continue; // the API reports errors as an entry without a proper id
		const meta = emptyMetadata("arxiv");
		meta.arxivId = id;
		meta.title = title;
		meta.abstract = text(entry, "summary");
		meta.date = text(entry, "published").slice(0, 16); // YYYY-MM-DDTHH:mm
		meta.authors = Array.from(entry.getElementsByTagName("author")).map((a) => text(a, "name"));
		meta.comments = text(entry, "arxiv:comment");
		meta.doi = text(entry, "arxiv:doi");
		meta.venue = text(entry, "arxiv:journal_ref");
		meta.url = `https://arxiv.org/abs/${id}`;
		meta.pdfUrl = `https://arxiv.org/pdf/${id}`;
		papers.push(meta);
	}
	return papers;
}

export const arxivSource: PaperSource = {
	id: "arxiv",
	name: "arXiv",

	extract(input: string): FoundReference[] {
		const found: FoundReference[] = [];
		for (const pattern of PATTERNS) {
			for (const m of input.matchAll(pattern)) {
				const id = m.groups?.id ?? m[1];
				const lead = m.groups?.lead?.length ?? 0;
				if (!plausible(id)) continue;
				found.push({ sourceId: "arxiv", id, original: m[0].slice(lead), index: (m.index ?? 0) + lead });
			}
		}
		return found;
	},

	async fetch(ids: string[]): Promise<Map<string, PaperMetadata>> {
		const result = new Map<string, PaperMetadata>();
		for (let i = 0; i < ids.length; i += 40) {
			const chunk = ids.slice(i, i + 40);
			const xml = await getText(`${API}?id_list=${chunk.map(encodeURIComponent).join(",")}&max_results=${chunk.length}`);
			const byBase = new Map(parseFeed(xml).map((p) => [arxivBase(p.arxivId), p]));
			for (const id of chunk) {
				const paper = byBase.get(arxivBase(id));
				if (paper) result.set(id, paper);
			}
		}
		return result;
	},

	async searchTitle(title: string): Promise<PaperMetadata[]> {
		const words = title.replace(/[^\p{L}\p{N}]+/gu, " ").trim();
		if (!words) return [];
		const search = async (query: string) =>
			parseFeed(await getText(`${API}?search_query=${encodeURIComponent(query)}&max_results=5`));
		const exact = await search(`ti:"${words}"`);
		if (exact.length > 0) return exact;
		// No phrase match: the given title may be abbreviated or slightly off, so require only
		// its distinctive words.
		const terms = words
			.split(" ")
			.filter((w) => w.length > 3)
			.slice(0, 8);
		if (terms.length < 2) return [];
		return search(terms.map((w) => `ti:${w}`).join(" AND "));
	},
};
