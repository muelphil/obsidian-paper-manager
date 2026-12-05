/**
 * PubMed, PubMed Central and Europe PMC: PMIDs, PMCIDs and their links; metadata (and open-access PDFs)
 * from the Europe PMC REST API, which covers all three. Ids are "MED:<pmid>", "PMC:<pmcid>" or "PPR:<id>".
 */
import { getJson } from "../../../core/http";
import { extractWith, fetchEach } from "./html-meta";
import { emptyMetadata, type PaperMetadata, type PaperSource } from "../types";

const API = "https://www.ebi.ac.uk/europepmc/webservices/rest/search";

const PATTERNS: { re: RegExp; kind: string }[] = [
	{ re: /https?:\/\/(?:www\.)?pubmed\.ncbi\.nlm\.nih\.gov\/(\d{1,9})\/?/gi, kind: "MED" },
	{ re: /https?:\/\/(?:www\.)?ncbi\.nlm\.nih\.gov\/pubmed\/(\d{1,9})\/?/gi, kind: "MED" },
	{ re: /https?:\/\/(?:www\.)?(?:pmc\.ncbi\.nlm\.nih\.gov|ncbi\.nlm\.nih\.gov\/pmc)\/articles\/(PMC\d+)[\w/.?=-]*/gi, kind: "PMC" },
	{ re: /https?:\/\/(?:www\.)?europepmc\.org\/(?:abstract|article)\/(MED|PMC|PPR)\/(\w+)[\w/.?=-]*/gi, kind: "" },
	{ re: /https?:\/\/(?:www\.)?europepmc\.org\/articles\/(PMC\d+)[\w/.?=-]*/gi, kind: "PMC" },
	{ re: /\bPMID\s*:?\s*(\d{1,9})\b/g, kind: "MED" },
	{ re: /\bPMCID\s*:?\s*(PMC\d+)\b/gi, kind: "PMC" },
	// "lead" stands in for a lookbehind (unsupported on iOS before 16.4); extractWith cuts it from the match.
	{ re: /(?<lead>^|[^\w/=])(?<id>PMC\d{5,9})\b/g, kind: "PMC" },
];

interface FullTextUrl {
	availabilityCode?: string;
	documentStyle?: string;
	site?: string;
	url?: string;
}
interface EpmcResult {
	id?: string;
	source?: string;
	pmid?: string;
	pmcid?: string;
	doi?: string;
	title?: string;
	authorString?: string;
	authorList?: { author?: { fullName?: string; firstName?: string; lastName?: string; collectiveName?: string }[] };
	abstractText?: string;
	firstPublicationDate?: string;
	pubYear?: string;
	journalInfo?: { journal?: { title?: string } };
	bookOrReportDetails?: { publisher?: string };
	fullTextUrlList?: { fullTextUrl?: FullTextUrl[] };
	isOpenAccess?: string;
}

/** Open (OA) or free (F) PDFs only; Europe PMC's own rendering first, it is the most reliable download. */
function openPdf(r: EpmcResult): string {
	const pdfs = (r.fullTextUrlList?.fullTextUrl ?? []).filter(
		(u) => u.documentStyle === "pdf" && (u.availabilityCode === "OA" || u.availabilityCode === "F") && u.url,
	);
	pdfs.sort((a, b) => Number(b.site === "Europe_PMC") - Number(a.site === "Europe_PMC"));
	if (pdfs[0]?.url) return pdfs[0].url;
	return r.pmcid && r.isOpenAccess === "Y" ? `https://europepmc.org/articles/${r.pmcid}?pdf=render` : "";
}

function toMeta(r: EpmcResult): PaperMetadata | null {
	if (!r.title) return null;
	const meta = emptyMetadata("europepmc");
	meta.title = r.title.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim().replace(/\.$/, "");
	const authors = r.authorList?.author ?? [];
	meta.authors = authors.length
		? authors.map((a) => a.collectiveName ?? ([a.firstName, a.lastName].filter(Boolean).join(" ") || a.fullName || "")).filter(Boolean)
		: (r.authorString ?? "").replace(/\.$/, "").split(/,\s*/).filter(Boolean);
	meta.date = r.firstPublicationDate ?? r.pubYear ?? "";
	meta.abstract = (r.abstractText ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
	meta.doi = r.doi ?? "";
	meta.venue = r.journalInfo?.journal?.title ?? r.bookOrReportDetails?.publisher ?? "";
	if (r.pmid) meta.comments = `PMID: ${r.pmid}${r.pmcid ? `, ${r.pmcid}` : ""}`;
	meta.url = r.pmid
		? `https://pubmed.ncbi.nlm.nih.gov/${r.pmid}/`
		: r.pmcid
			? `https://pmc.ncbi.nlm.nih.gov/articles/${r.pmcid}/`
			: `https://europepmc.org/article/${r.source ?? "PPR"}/${r.id ?? ""}`;
	meta.pdfUrl = openPdf(r);
	return meta;
}

async function search(query: string, pageSize: number): Promise<EpmcResult[]> {
	const data = await getJson<{ resultList?: { result?: EpmcResult[] } }>(
		`${API}?query=${encodeURIComponent(query)}&resultType=core&format=json&pageSize=${pageSize}`,
	);
	return data.resultList?.result ?? [];
}

async function lookup(id: string): Promise<PaperMetadata | null> {
	const [kind, value] = id.split(":");
	const query = kind === "PMC" ? `PMCID:${value.startsWith("PMC") ? value : `PMC${value}`}` : `EXT_ID:${value} AND SRC:${kind}`;
	const [hit] = await search(query, 1);
	return hit ? toMeta(hit) : null;
}

export const europePmcSource: PaperSource = {
	id: "europepmc",
	name: "PubMed/Europe PMC",

	extract(text) {
		return PATTERNS.flatMap(({ re, kind }) =>
			extractWith("europepmc", text, [re], (m) => (kind ? `${kind}:${(m.groups?.id ?? m[1]).toUpperCase()}` : `${m[1].toUpperCase()}:${m[2]}`)),
		);
	},

	fetch: (ids) => fetchEach(ids, "Europe PMC", lookup),

	async searchTitle(title: string): Promise<PaperMetadata[]> {
		const words = title.replace(/["]+/g, " ").trim();
		if (!words) return [];
		return (await search(`TITLE:"${words}"`, 5)).map(toMeta).filter((m): m is PaperMetadata => m !== null);
	},
};
