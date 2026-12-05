/** ACL Anthology: aclanthology.org links and ACL DOIs; metadata from the paper's .bib file. */
import { getText } from "../../../core/http";
import { bibMonth, parseBibAuthors, parseBibtex } from "../../bibtex/bibtex";
import { emptyMetadata, type FoundReference, type PaperMetadata, type PaperSource } from "../types";

const PATTERNS: RegExp[] = [
	/https?:\/\/(?:www\.)?aclanthology\.org\/([A-Za-z0-9][A-Za-z0-9.-]*?)(?:\.pdf|\.bib|\/)?(?=$|[\s)\]>,;"'])/gi,
	/(?:https?:\/\/(?:dx\.)?doi\.org\/)?10\.18653\/v1\/([A-Za-z0-9][A-Za-z0-9.-]*[A-Za-z0-9])/gi,
];

export const aclSource: PaperSource = {
	id: "acl",
	name: "ACL Anthology",

	extract(input: string): FoundReference[] {
		const found: FoundReference[] = [];
		for (const pattern of PATTERNS) {
			for (const m of input.matchAll(pattern)) {
				found.push({ sourceId: "acl", id: m[1], original: m[0], index: m.index ?? 0 });
			}
		}
		return found;
	},

	async fetch(ids: string[]): Promise<Map<string, PaperMetadata>> {
		const result = new Map<string, PaperMetadata>();
		for (const id of ids) {
			const entry = parseBibtex(await getText(`https://aclanthology.org/${id}.bib`));
			if (!entry?.fields.title) continue;
			const f = entry.fields;
			const meta = emptyMetadata("acl");
			meta.title = f.title;
			meta.authors = parseBibAuthors(f.author ?? "");
			const month = bibMonth(f.month);
			meta.date = f.year ? (month ? `${f.year}-${month}` : f.year) : "";
			meta.abstract = f.abstract ?? "";
			meta.venue = f.booktitle ?? f.journal ?? "";
			meta.doi = f.doi ?? "";
			meta.url = `https://aclanthology.org/${id}/`;
			meta.pdfUrl = `https://aclanthology.org/${id}.pdf`;
			result.set(id, meta);
		}
		return result;
	},
};
