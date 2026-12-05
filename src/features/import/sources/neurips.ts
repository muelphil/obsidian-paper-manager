/** NeurIPS proceedings (proceedings.neurips.cc, papers.nips.cc): abstract pages and PDFs; metadata from citation_* tags. */
import { metaPageSource } from "./html-meta";

export const neuripsSource = metaPageSource({
	id: "neurips",
	name: "NeurIPS Proceedings",
	// .../paper[_files/paper]/2023/hash/<hash>-Abstract[-Conference].html and .../file/<hash>-Paper[-Conference].pdf
	// (also -Supplemental…); the track suffix is kept because the abstract page name depends on it.
	patterns: [
		/https?:\/\/(?:proceedings\.neurips\.cc|papers\.nips\.cc)\/paper(?:_files\/paper)?\/(\d{4})\/(?:hash|file)\/([0-9a-f]{32})-(?:Abstract|Paper|Supplemental|Reviews|Metadata)((?:-[A-Za-z_]+)?)(?:\.html|\.pdf|\.zip|\.json)?/gi,
	],
	toId: (m) => `${m[1]}/${m[2]}${m[3]}`,
	pageUrl: (id) => {
		const [, year, hash, track] = /^(\d{4})\/([0-9a-f]{32})(.*)$/.exec(id) ?? [];
		return `https://proceedings.neurips.cc/paper_files/paper/${year}/hash/${hash}-Abstract${track ?? ""}.html`;
	},
});
