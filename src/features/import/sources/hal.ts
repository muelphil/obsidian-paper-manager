/** HAL (French open archive): hal.science / *.hal.science / hal.archives-ouvertes.fr links; metadata from the HAL search API. */
import { getJson } from "../../../core/http";
import { extractWith, fetchEach } from "./html-meta";
import { arxivPdfAllowed, emptyMetadata, type PaperMetadata, type PaperSource } from "../types";

// HAL ids are a portal prefix plus eight digits: hal-01234567, tel-…, inria-…, halshs-…, hal-pasteur-…
const ID = String.raw`[a-z]+(?:-[a-z]+)*-\d{8}`;
const PATTERNS: RegExp[] = [
	new RegExp(
		String.raw`https?:\/\/(?:[\w-]+\.)*(?:hal\.science|hal\.archives-ouvertes\.fr|hal\.inria\.fr)\/(?:view\/index\/identifiant\/)?(${ID})(?:v\d+)?(?:\/[^\s"'<>\])]*)?`,
		"gi",
	),
];
const FIELDS = "halId_s,uri_s,title_s,authFullName_s,abstract_s,producedDate_s,publicationDate_s,doiId_s,arxivId_s,fileMain_s,journalTitle_s,conferenceTitle_s,bookTitle_s";

interface HalDoc {
	halId_s?: string;
	uri_s?: string;
	title_s?: string[];
	authFullName_s?: string[];
	abstract_s?: string[];
	producedDate_s?: string;
	publicationDate_s?: string;
	doiId_s?: string;
	arxivId_s?: string;
	fileMain_s?: string;
	journalTitle_s?: string;
	conferenceTitle_s?: string;
	bookTitle_s?: string;
}

async function lookup(id: string): Promise<PaperMetadata | null> {
	const data = await getJson<{ response?: { docs?: HalDoc[] } }>(
		`https://api.archives-ouvertes.fr/search/?q=halId_s:${encodeURIComponent(id)}&wt=json&fl=${FIELDS}`,
	);
	const d = data.response?.docs?.[0];
	if (!d?.title_s?.[0]) return null;
	const meta = emptyMetadata("hal");
	meta.title = d.title_s[0].replace(/\s+/g, " ").trim();
	meta.authors = d.authFullName_s ?? [];
	meta.date = (d.publicationDate_s ?? d.producedDate_s ?? "").slice(0, 10);
	meta.abstract = (d.abstract_s?.[0] ?? "").replace(/\s+/g, " ").trim();
	meta.doi = d.doiId_s ?? "";
	meta.arxivId = d.arxivId_s ?? "";
	meta.venue = d.journalTitle_s ?? d.conferenceTitle_s ?? d.bookTitle_s ?? "";
	meta.url = d.uri_s ?? `https://hal.science/${id}`;
	meta.pdfUrl = d.fileMain_s ?? (arxivPdfAllowed(meta) ? `https://arxiv.org/pdf/${meta.arxivId}` : "");
	return meta;
}

export const halSource: PaperSource = {
	id: "hal",
	name: "HAL",
	extract: (text) => extractWith("hal", text, PATTERNS, (m) => m[1].toLowerCase()),
	fetch: (ids) => fetchEach(ids, "HAL", lookup),
};
