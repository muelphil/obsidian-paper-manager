/**
 * DBLP (computer science bibliography): dblp.org/rec/<key> links; metadata from the record's XML and a
 * title search via the DBLP search API. "ee" links are mapped to DOI / arXiv id; with a DOI, OpenAlex
 * adds the abstract and an open-access PDF.
 */
import { getText } from "../../../core/http";
import { extractWith, fetchEach } from "./html-meta";
import { doiSource } from "./doi";
import { arxivPdfAllowed, emptyMetadata, type PaperMetadata, type PaperSource } from "../types";

const PATTERNS: RegExp[] = [
	/https?:\/\/(?:www\.)?dblp\.(?:org|uni-trier\.de|dagstuhl\.de)\/rec\/(?:(?:bibtex|xml|html)\/)?((?:conf|journals|books|series|phd|reference|persons|tr|informal|ms)\/[\w-]+(?:\/[\w-]+)*?)(?:\.html|\.bib|\.xml|\.ris|\.nt|\.ttl|\.rdf)?(?=$|[\s?#)\]>,;"'])/gi,
];

const cleanTitle = (t: string) => t.replace(/\s+/g, " ").trim().replace(/\.$/, "");

/** Fills doi / arxivId / pdfUrl from DBLP's electronic-edition links. */
function applyEe(meta: PaperMetadata, ees: string[]): void {
	for (const ee of ees) {
		const doi = /doi\.org\/(10\.\d{4,9}\/\S+)/i.exec(ee)?.[1];
		const arxiv = /arxiv\.org\/(?:abs|pdf)\/([^\s?#]+?)(?:\.pdf)?$/i.exec(ee)?.[1] ?? /10\.48550\/arxiv\.(\S+)/i.exec(ee)?.[1];
		if (arxiv && !meta.arxivId) meta.arxivId = arxiv;
		else if (doi && !meta.doi) meta.doi = decodeURIComponent(doi);
	}
	if (arxivPdfAllowed(meta)) meta.pdfUrl = `https://arxiv.org/pdf/${meta.arxivId}`;
	if (!meta.doi && meta.arxivId) meta.doi = `10.48550/arXiv.${meta.arxivId.replace(/v\d+$/, "")}`;
	meta.url = ees.find((e) => /^https?:/.test(e)) ?? meta.url;
}

/** OpenAlex knows abstracts and open PDFs that DBLP does not store; DBLP's own fields win otherwise. */
async function enrich(meta: PaperMetadata): Promise<PaperMetadata> {
	if (!meta.doi || /^10\.48550\//i.test(meta.doi)) return meta;
	try {
		const extra = (await doiSource.fetch([meta.doi])).get(meta.doi);
		if (extra) {
			meta.abstract = meta.abstract || extra.abstract;
			meta.pdfUrl = meta.pdfUrl || extra.pdfUrl;
			meta.arxivId = meta.arxivId || extra.arxivId;
			meta.date = extra.date.length > meta.date.length && extra.date.startsWith(meta.date) ? extra.date : meta.date;
		}
	} catch (e) {
		console.debug("Paper Manager++: DBLP enrichment via DOI failed", e);
	}
	return meta;
}

/** DBLP sits behind a bot challenge at times; that answers with an HTML page instead of data. */
function assertNotChallenge(body: string): void {
	if (/^\s*<!doctype html/i.test(body)) throw new Error("DBLP answered with a bot check instead of data; try again later");
}

async function lookup(key: string): Promise<PaperMetadata | null> {
	const xml = await getText(`https://dblp.org/rec/${key}.xml`);
	assertNotChallenge(xml);
	const doc = new DOMParser().parseFromString(xml, "application/xml");
	const rec = doc.documentElement?.firstElementChild;
	if (!rec) return null;
	const all = (tag: string) => Array.from(rec.getElementsByTagName(tag)).map((e) => (e.textContent ?? "").trim());
	const title = cleanTitle(all("title")[0] ?? "");
	if (!title) return null;
	const meta = emptyMetadata("dblp");
	meta.title = title;
	// DBLP disambiguates homonyms with a number suffix ("Wei Wang 0001").
	meta.authors = (all("author").length ? all("author") : all("editor")).map((a) => a.replace(/\s+\d{4}$/, ""));
	meta.date = all("year")[0] ?? "";
	meta.venue = all("booktitle")[0] || all("journal")[0] || "";
	meta.url = `https://dblp.org/rec/${key}.html`;
	applyEe(meta, all("ee"));
	return enrich(meta);
}

interface DblpHit {
	info?: {
		title?: string;
		authors?: { author?: { text?: string } | { text?: string }[] };
		venue?: string | string[];
		year?: string;
		doi?: string;
		ee?: string | string[];
		url?: string;
	};
}

function fromHit(hit: DblpHit): PaperMetadata | null {
	const info = hit.info;
	if (!info?.title) return null;
	const meta = emptyMetadata("dblp");
	meta.title = cleanTitle(info.title);
	const authors = info.authors?.author;
	meta.authors = (Array.isArray(authors) ? authors : authors ? [authors] : []).map((a) => (a.text ?? "").replace(/\s+\d{4}$/, ""));
	meta.date = info.year ?? "";
	meta.venue = Array.isArray(info.venue) ? info.venue.join(", ") : (info.venue ?? "");
	meta.url = info.url ?? "";
	if (info.doi) meta.doi = info.doi;
	applyEe(meta, Array.isArray(info.ee) ? info.ee : info.ee ? [info.ee] : []);
	return meta;
}

export const dblpSource: PaperSource = {
	id: "dblp",
	name: "DBLP",
	extract: (text) => extractWith("dblp", text, PATTERNS),
	fetch: (ids) => fetchEach(ids, "DBLP", lookup),

	async searchTitle(title: string): Promise<PaperMetadata[]> {
		const body = await getText(`https://dblp.org/search/publ/api?format=json&h=5&q=${encodeURIComponent(title)}`);
		assertNotChallenge(body);
		const data = JSON.parse(body) as { result?: { hits?: { hit?: DblpHit[] } } };
		return (data.result?.hits?.hit ?? []).map(fromHit).filter((m): m is PaperMetadata => m !== null);
	},
};
