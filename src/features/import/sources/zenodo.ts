/** Zenodo: record links and 10.5281/zenodo DOIs; metadata and the PDF file link from the Zenodo REST API. */
import { getJson } from "../../../core/http";
import { extractWith, fetchEach, flipName } from "./html-meta";
import { emptyMetadata, type PaperMetadata, type PaperSource } from "../types";

const PATTERNS: RegExp[] = [
	/https?:\/\/(?:www\.|sandbox\.)?zenodo\.org\/(?:records?|deposit)\/(\d+)(?:\/files\/[^\s"'<>\])]*|[?#][^\s"'<>\])]*)?/gi,
	/(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)?10\.5281\/zenodo\.(\d+)/gi,
];

interface ZenodoRecord {
	doi?: string;
	links?: { self_html?: string; html?: string };
	metadata?: {
		title?: string;
		creators?: { name?: string }[];
		publication_date?: string;
		description?: string;
		journal?: { title?: string };
		meeting?: { title?: string };
		resource_type?: { title?: string };
	};
	files?: { key?: string; links?: { self?: string } }[];
}

async function lookup(id: string): Promise<PaperMetadata | null> {
	const r = await getJson<ZenodoRecord>(`https://zenodo.org/api/records/${id}`);
	const m = r.metadata;
	if (!m?.title) return null;
	const meta = emptyMetadata("zenodo");
	meta.title = m.title.replace(/\s+/g, " ").trim();
	meta.authors = (m.creators ?? []).map((c) => flipName(c.name ?? "")).filter(Boolean);
	meta.date = m.publication_date ?? "";
	meta.abstract = new DOMParser().parseFromString(m.description ?? "", "text/html").body.textContent?.replace(/\s+/g, " ").trim() ?? "";
	meta.doi = r.doi ?? "";
	meta.venue = m.journal?.title ?? m.meeting?.title ?? "";
	meta.url = r.links?.self_html ?? r.links?.html ?? `https://zenodo.org/records/${id}`;
	const pdf = (r.files ?? []).find((f) => /\.pdf$/i.test(f.key ?? ""));
	meta.pdfUrl = pdf?.links?.self ?? "";
	return meta;
}

export const zenodoSource: PaperSource = {
	id: "zenodo",
	name: "Zenodo",
	extract: (text) => extractWith("zenodo", text, PATTERNS),
	fetch: (ids) => fetchEach(ids, "Zenodo", lookup),
};
