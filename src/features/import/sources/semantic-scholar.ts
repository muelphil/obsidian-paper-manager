/**
 * Semantic Scholar: title search only, used as a last fallback. Without an API key the service
 * rate-limits heavily (HTTP 429), so failures here are expected and handled by the caller.
 */
import { HttpError, getJson } from "../../../core/http";
import { apiKeys } from "./keys";
import { arxivPdfAllowed, emptyMetadata, publishedPdfOnly, type PaperMetadata, type PaperSource } from "../types";

interface S2Paper {
	title?: string;
	authors?: { name?: string }[];
	year?: number;
	publicationDate?: string | null;
	abstract?: string | null;
	venue?: string | null;
	url?: string;
	externalIds?: { ArXiv?: string; DOI?: string };
	openAccessPdf?: { url?: string } | null;
}

const FIELDS = "title,authors,year,publicationDate,abstract,venue,url,externalIds,openAccessPdf";

export const semanticScholarSource: PaperSource = {
	id: "semanticscholar",
	name: "Semantic Scholar",

	extract: () => [],
	fetch: async () => new Map(),

	async searchTitle(title: string): Promise<PaperMetadata[]> {
		let data: { data?: S2Paper[] };
		try {
			data = await getJson<{ data?: S2Paper[] }>(
				`https://api.semanticscholar.org/graph/v1/paper/search/match?query=${encodeURIComponent(title)}&fields=${FIELDS}`,
				apiKeys.semanticScholar ? { "x-api-key": apiKeys.semanticScholar } : undefined,
			);
		} catch (e) {
			if (e instanceof HttpError && e.status === 404) return []; // the service answers 404 for "no match"
			throw e;
		}
		return (data.data ?? [])
			.filter((p) => p.title)
			.map((p) => {
				const meta = emptyMetadata("semanticscholar");
				meta.title = p.title ?? "";
				meta.authors = (p.authors ?? []).map((a) => a.name ?? "").filter(Boolean);
				meta.date = p.publicationDate ?? (p.year ? String(p.year) : "");
				meta.abstract = p.abstract ?? "";
				meta.venue = p.venue ?? "";
				meta.arxivId = p.externalIds?.ArXiv ?? "";
				meta.doi = p.externalIds?.DOI ?? "";
				meta.pdfUrl = p.openAccessPdf?.url || (arxivPdfAllowed(meta) ? `https://arxiv.org/pdf/${meta.arxivId}` : "");
				publishedPdfOnly(meta);
				meta.url = meta.arxivId ? `https://arxiv.org/abs/${meta.arxivId}` : (p.url ?? "");
				return meta;
			});
	},
};
