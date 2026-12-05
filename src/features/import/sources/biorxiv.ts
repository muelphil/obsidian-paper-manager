/** bioRxiv / medRxiv: content links and 10.1101 preprint DOIs; metadata from api.biorxiv.org. */
import { getJson } from "../../../core/http";
import { extractWith, fetchEach, flipName } from "./html-meta";
import { emptyMetadata, type PaperMetadata, type PaperSource } from "../types";

// Preprint DOIs are 10.1101/YYYY.MM.DD.NNNNNN (older ones 10.1101/NNNNNN). Other 10.1101 DOIs belong to
// Cold Spring Harbor journals (e.g. 10.1101/gr.123) and are left to the DOI source.
const DOI = String.raw`10\.1101\/(?:\d{4}\.\d{2}\.\d{2}\.)?\d{6,8}`;
const PATTERNS: RegExp[] = [
	new RegExp(String.raw`https?:\/\/(?:www\.|connect\.)?(?:bio|med)rxiv\.org\/content\/(?:early\/[\d/]+\/)?(${DOI})(?:v\d+)?(?:[\w.+-]*)?`, "gi"),
	new RegExp(String.raw`(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)?(${DOI})(?![\d.])`, "gi"),
];

interface Preprint {
	doi?: string;
	title?: string;
	authors?: string;
	date?: string;
	version?: string;
	abstract?: string;
	published?: string;
	server?: string;
}

/** The API answers per server, so a DOI is tried on bioRxiv first, then on medRxiv. */
async function lookup(doi: string): Promise<PaperMetadata | null> {
	for (const server of ["biorxiv", "medrxiv"]) {
		const data = await getJson<{ collection?: Preprint[] }>(`https://api.biorxiv.org/details/${server}/${doi}`);
		const latest = data.collection?.[data.collection.length - 1];
		if (!latest?.title) continue;
		const meta = emptyMetadata(server);
		meta.title = latest.title.replace(/\s+/g, " ").trim();
		meta.authors = (latest.authors ?? "").split(";").map((a) => flipName(a)).filter(Boolean);
		// The first version's date is the preprint's publication date.
		meta.date = data.collection?.[0]?.date ?? latest.date ?? "";
		meta.abstract = (latest.abstract ?? "").replace(/\s+/g, " ").trim();
		meta.doi = doi;
		meta.venue = latest.server ?? (server === "biorxiv" ? "bioRxiv" : "medRxiv");
		if (latest.published && latest.published !== "NA") meta.comments = `Published as doi:${latest.published}`;
		const v = latest.version ? `v${latest.version}` : "";
		meta.url = `https://www.${server}.org/content/${doi}${v}`;
		meta.pdfUrl = `https://www.${server}.org/content/${doi}${v}.full.pdf`;
		return meta;
	}
	return null;
}

export const biorxivSource: PaperSource = {
	id: "biorxiv",
	name: "bioRxiv/medRxiv",
	extract: (text) => extractWith("biorxiv", text, PATTERNS),
	fetch: (ids) => fetchEach(ids, "bioRxiv", lookup),
};
