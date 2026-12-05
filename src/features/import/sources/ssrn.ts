/**
 * SSRN: abstract links and 10.2139/ssrn DOIs. Metadata comes from the DOI source (OpenAlex/Crossref
 * know SSRN's DOIs); pdfUrl stays empty because SSRN blocks automated downloads.
 */
import { extractWith, fetchEach } from "./html-meta";
import { doiSource } from "./doi";
import type { PaperSource } from "../types";

const PATTERNS: RegExp[] = [
	/https?:\/\/(?:papers\.|www\.)?ssrn\.com\/(?:sol3\/(?:papers|Delivery)\.cfm\?[^\s"'<>]*?abstract_?id=|abstract=)(\d+)[^\s"'<>\])]*/gi,
	/(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)?10\.2139\/ssrn\.(\d+)/gi,
];

export const ssrnSource: PaperSource = {
	id: "ssrn",
	name: "SSRN",
	extract: (text) => extractWith("ssrn", text, PATTERNS),
	fetch: (ids) =>
		fetchEach(ids, "SSRN", async (id) => {
			const meta = (await doiSource.fetch([`10.2139/ssrn.${id}`])).get(`10.2139/ssrn.${id}`);
			if (!meta) return null;
			meta.provider = "ssrn";
			meta.venue = meta.venue || "SSRN";
			meta.url = `https://papers.ssrn.com/sol3/papers.cfm?abstract_id=${id}`;
			// OpenAlex may still list a mirror (e.g. arXiv); only SSRN's own delivery links are dropped.
			if (/ssrn\.com/i.test(meta.pdfUrl)) meta.pdfUrl = "";
			return meta;
		}),
};
