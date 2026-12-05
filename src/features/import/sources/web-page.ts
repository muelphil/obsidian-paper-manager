/**
 * Generic publisher/archive landing pages without an id in the URL (IEEE Xplore, ScienceDirect, ACM, …).
 * The page's citation_* / dc.* tags give a DOI (then OpenAlex metadata is preferred) or the metadata itself.
 * Registered last: it only gets links no specific source claimed, and only on known paper hosts, so
 * arbitrary web pages and plain PDF links are never taken for papers.
 */
import { getText } from "../../../core/http";
import { arxivSource } from "./arxiv";
import { doiSource } from "./doi";
import { citationMetadata, doiIn, extractWith, fetchEach } from "./html-meta";
import type { PaperMetadata, PaperSource } from "../types";

const HOSTS = [
	"ieeexplore.ieee.org",
	"computer.org",
	"sciencedirect.com",
	"linkinghub.elsevier.com",
	"cell.com",
	"thelancet.com",
	"link.springer.com",
	"springeropen.com",
	"biomedcentral.com",
	"onlinelibrary.wiley.com",
	"dl.acm.org",
	"nature.com",
	"science.org",
	"pnas.org",
	"journals.plos.org",
	"mdpi.com",
	"frontiersin.org",
	"tandfonline.com",
	"journals.sagepub.com",
	"cambridge.org",
	"academic.oup.com",
	"jstor.org",
	"iopscience.iop.org",
	"journals.aps.org",
	"pubs.acs.org",
	"pubs.rsc.org",
	"researchgate.net",
	"zenodo.org",
	"osf.io",
	"psyarxiv.com",
	"socarxiv.org",
	"chemrxiv.org",
	"ssrn.com",
	"paperswithcode.com",
	"huggingface.co/papers",
	"jmlr.org",
	"ojs.aaai.org",
	"ijcai.org",
	"usenix.org",
];
/** Host names as regex source, with dots and slashes matched literally. */
const HOST_SOURCE = HOSTS.map((h) => h.replace(/[./]/g, "\\$&")).join("|");
const PATTERN = new RegExp(String.raw`https?:\/\/(?:[\w-]+\.)*(?:${HOST_SOURCE})(?:[/?#][^\s"'<>\])}|]*)?`, "gi");

/** Hosts whose citation_pdf_url is openly downloadable; elsewhere it usually leads to a paywall or login. */
const OPEN_PDF_HOSTS = /(?:^|\.)(?:plos\.org|mdpi\.com|frontiersin\.org|zenodo\.org|osf\.io|psyarxiv\.com|socarxiv\.org|chemrxiv\.org|biomedcentral\.com|springeropen\.com|jmlr\.org|ojs\.aaai\.org|ijcai\.org|usenix\.org)$/i;
/** Hosts that refuse automated PDF downloads even for open papers. */
const BROWSER_ONLY_HOSTS = /(?:^|\.)(?:researchgate\.net|ssrn\.com|sciencedirect\.com|ieeexplore\.ieee\.org)$/i;

/** IEEE Xplore has no citation_doi tag; its metadata is a JSON blob in a script. */
function doiInScripts(html: string): string {
	return doiIn(/"doi"\s*:\s*"(10\.\d{4,9}\/[^"]+)"/.exec(html)?.[1] ?? "");
}

async function lookup(url: string): Promise<PaperMetadata | null> {
	const html = await getText(url);
	const doc = new DOMParser().parseFromString(html, "text/html");
	const page = citationMetadata(doc, url, "web");
	const host = new URL(url).hostname;
	const doi = page.doi || doiInScripts(html);
	let meta: PaperMetadata | null = null;
	if (doi) {
		try {
			meta = (await doiSource.fetch([doi])).get(doi) ?? null;
		} catch (e) {
			console.debug("Paper Manager++: DOI lookup for web page failed", e);
		}
	}
	if (!meta && !page.title) {
		// Papers with Code and similar pages link the arXiv version instead of carrying citation tags.
		const arxiv = /arxiv\.org\/(?:abs|pdf)\/(\d{4}\.\d{4,5}(?:v\d+)?)/i.exec(html)?.[1];
		if (arxiv) return (await arxivSource.fetch([arxiv])).get(arxiv) ?? null;
		return null;
	}
	if (meta) {
		// Fill gaps of the DOI record from the page, but keep the record's values otherwise.
		for (const key of ["title", "date", "abstract", "venue"] as const) meta[key] = meta[key] || page[key];
		if (meta.authors.length === 0) meta.authors = page.authors;
	} else {
		meta = page;
		meta.doi = doi;
	}
	meta.url = url;
	if (!meta.pdfUrl && OPEN_PDF_HOSTS.test(host)) meta.pdfUrl = page.pdfUrl;
	if (BROWSER_ONLY_HOSTS.test(safeHost(meta.pdfUrl))) meta.pdfUrl = "";
	return meta;
}

function safeHost(url: string): string {
	try {
		return new URL(url).hostname;
	} catch {
		return "";
	}
}

export const webPageSource: PaperSource = {
	id: "web",
	name: "Publisher page",
	extract: (text) =>
		extractWith("web", text, [PATTERN], (m) => {
			const url = m[0].replace(/[.,;:!]+$/, "");
			// Plain PDFs carry no metadata, and a bare host (no path) is no paper.
			if (/\.pdf(?:$|[?#])/i.test(url) || !/^https?:\/\/[^/]+\/./.test(url)) return null;
			return url;
		}),
	fetch: (ids) => fetchEach(ids, "Web page", lookup),
};
