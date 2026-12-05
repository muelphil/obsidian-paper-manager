/** PMLR (Proceedings of Machine Learning Research): proceedings.mlr.press pages and PDFs; metadata from citation_* tags. */
import { metaPageSource } from "./html-meta";

export const pmlrSource = metaPageSource({
	id: "pmlr",
	name: "PMLR",
	// .../v202/smith23a.html, .../v202/smith23a/smith23a.pdf, .../v202/smith23a/smith23a-supp.pdf
	patterns: [/https?:\/\/proceedings\.mlr\.press\/(v\d+)\/([\w-]+?)(?:\.html|\/[\w.-]+\.pdf|\.pdf)/gi],
	toId: (m) => `${m[1]}/${m[2]}`,
	pageUrl: (id) => `https://proceedings.mlr.press/${id}.html`,
});
