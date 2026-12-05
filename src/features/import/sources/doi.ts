/**
 * DOIs (any publisher): metadata from OpenAlex, with Crossref as fallback.
 * OpenAlex also serves as a title search for papers that are not on arXiv.
 */
import { getJson } from "../../../core/http";
import { crossrefHeaders, openAlexUrl } from "./keys";
import { emptyMetadata, type FoundReference, type PaperMetadata, type PaperSource } from "../types";

const PATTERN = /(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)?(10\.\d{4,9}\/[^\s"'<>\])}|]+)/gi;
const OPENALEX_FIELDS = "doi,title,publication_date,authorships,best_oa_location,primary_location,locations,abstract_inverted_index";

interface OpenAlexLocation {
	pdf_url?: string | null;
	landing_page_url?: string | null;
	source?: { display_name?: string | null } | null;
}
interface OpenAlexWork {
	doi?: string | null;
	title?: string | null;
	publication_date?: string | null;
	authorships?: { author?: { display_name?: string } }[];
	best_oa_location?: OpenAlexLocation | null;
	primary_location?: OpenAlexLocation | null;
	locations?: OpenAlexLocation[] | null;
	abstract_inverted_index?: Record<string, number[]> | null;
}

/** OpenAlex stores abstracts as word -> positions. */
function abstractFromIndex(index: Record<string, number[]> | null | undefined): string {
	if (!index) return "";
	const words: string[] = [];
	for (const [word, positions] of Object.entries(index)) {
		for (const position of positions) words[position] = word;
	}
	return words.join(" ").replace(/\s+/g, " ").trim();
}

function fromOpenAlex(work: OpenAlexWork): PaperMetadata | null {
	if (!work.title) return null;
	const meta = emptyMetadata("openalex");
	meta.title = work.title.replace(/\s+/g, " ").trim();
	meta.authors = (work.authorships ?? []).map((a) => a.author?.display_name ?? "").filter(Boolean);
	meta.date = work.publication_date ?? "";
	meta.abstract = abstractFromIndex(work.abstract_inverted_index);
	meta.doi = (work.doi ?? "").replace(/^https?:\/\/doi\.org\//i, "");
	meta.venue = work.primary_location?.source?.display_name ?? "";
	meta.url = meta.doi ? `https://doi.org/${meta.doi}` : (work.primary_location?.landing_page_url ?? "");
	const isArxiv = (url: string | null | undefined) => /arxiv\.org\//i.test(url ?? "");
	const locations = [work.best_oa_location, work.primary_location, ...(work.locations ?? [])];
	const arxiv = /^10\.48550\/arxiv\.(.+)$/i.exec(meta.doi);
	if (arxiv) {
		meta.arxivId = arxiv[1];
		meta.pdfUrl = work.best_oa_location?.pdf_url || `https://arxiv.org/pdf/${arxiv[1]}`;
	} else {
		// The published version only; the arXiv preprint is offered in the import dialog instead.
		meta.pdfUrl = locations.map((loc) => loc?.pdf_url ?? "").find((url) => url && !isArxiv(url)) ?? "";
		// Remember the preprint's id (for the summarizer's HTML text and the "Use arXiv PDF" option).
		for (const loc of locations) {
			const id = /arxiv\.org\/(?:abs|pdf)\/([^\s?#/]+(?:\/\d+)?)(?:v\d+)?(?:\.pdf)?/i.exec(`${loc?.landing_page_url ?? ""} ${loc?.pdf_url ?? ""}`)?.[1];
			if (id) {
				meta.arxivId = id.replace(/\.pdf$/, "");
				break;
			}
		}
	}
	return meta;
}

interface CrossrefWork {
	DOI?: string;
	title?: string[];
	author?: { given?: string; family?: string; name?: string }[];
	issued?: { "date-parts"?: number[][] };
	"container-title"?: string[];
	abstract?: string;
}

function crossrefToMeta(work: CrossrefWork | undefined, doi: string): PaperMetadata | null {
	if (!work?.title?.[0]) return null;
	const meta = emptyMetadata("crossref");
	meta.title = work.title[0].replace(/\s+/g, " ").trim();
	meta.authors = (work.author ?? [])
		.map((a) => a.name ?? [a.given, a.family].filter(Boolean).join(" "))
		.filter(Boolean);
	const parts = work.issued?.["date-parts"]?.[0] ?? [];
	meta.date = parts.map((p, i) => String(p).padStart(i === 0 ? 4 : 2, "0")).join("-");
	meta.venue = work["container-title"]?.[0] ?? "";
	meta.abstract = (work.abstract ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
	meta.doi = doi;
	meta.url = `https://doi.org/${doi}`;
	const arxiv = /^10\.48550\/arxiv\.(.+)$/i.exec(doi);
	if (arxiv) {
		meta.arxivId = arxiv[1];
		meta.pdfUrl = `https://arxiv.org/pdf/${arxiv[1]}`;
	}
	return meta;
}

async function fromCrossref(doi: string): Promise<PaperMetadata | null> {
	const data = await getJson<{ message?: CrossrefWork }>(`https://api.crossref.org/works/${encodeURIComponent(doi)}`, crossrefHeaders());
	return crossrefToMeta(data.message, doi);
}

/**
 * Crossref's search for raw reference strings ("Lewis et al. 2020. Retrieval-augmented generation …").
 * Returns the best hits; the caller checks whether a hit really matches.
 */
export async function searchBibliographic(reference: string): Promise<PaperMetadata[]> {
	const data = await getJson<{ message?: { items?: CrossrefWork[] } }>(
		`https://api.crossref.org/works?rows=3&select=DOI,title,author,issued,container-title&query.bibliographic=${encodeURIComponent(reference.slice(0, 500))}`,
		crossrefHeaders(),
	);
	return (data.message?.items ?? [])
		.map((w) => crossrefToMeta(w, w.DOI ?? ""))
		.filter((m): m is PaperMetadata => m !== null);
}

export const doiSource: PaperSource = {
	id: "doi",
	name: "DOI",

	extract(input: string): FoundReference[] {
		// Links often carry tracking parameters (?utm_source=…) that are not part of the DOI.
		const clean = (s: string) => s.replace(/[?#].*$/, "").replace(/[.,;:]+$/, "");
		return Array.from(input.matchAll(PATTERN), (m) => ({
			sourceId: "doi",
			id: clean(m[1]),
			original: m[0].replace(/[.,;:]+$/, ""),
			index: m.index ?? 0,
		}));
	},

	async fetch(ids: string[]): Promise<Map<string, PaperMetadata>> {
		const result = new Map<string, PaperMetadata>();
		for (const doi of ids) {
			let meta: PaperMetadata | null = null;
			try {
				meta = fromOpenAlex(
					await getJson<OpenAlexWork>(
						openAlexUrl(`https://api.openalex.org/works/doi:${encodeURIComponent(doi)}?select=${OPENALEX_FIELDS}`),
					),
				);
			} catch (e) {
				console.debug("Paper Manager++: OpenAlex lookup failed, trying Crossref", e);
			}
			if (!meta) {
				try {
					meta = await fromCrossref(doi);
				} catch (e) {
					console.debug("Paper Manager++: Crossref lookup failed", e);
				}
			}
			if (meta) result.set(doi, meta);
		}
		return result;
	},

	async searchTitle(title: string): Promise<PaperMetadata[]> {
		const data = await getJson<{ results?: OpenAlexWork[] }>(
			openAlexUrl(`https://api.openalex.org/works?search=${encodeURIComponent(title)}&per-page=5&select=${OPENALEX_FIELDS}`),
		);
		return (data.results ?? []).map(fromOpenAlex).filter((m): m is PaperMetadata => m !== null);
	},
};
