/** Builds plain-text scientific references from papers. Pure functions, no Obsidian UI. */
import { lastName, type Paper } from "../../core/paper";

const ARXIV_ID = /^(\d{4}\.\d{4,5}|[a-z-]+(\.[A-Z]{2})?\/\d{7})(v\d+)?$/i;

function identifier(paper: Paper): string {
	const id = paper.paperId.trim();
	if (ARXIV_ID.test(id)) return `arXiv: ${id}`;
	if (/^10\.\d{4,9}\//.test(id)) return `doi: ${id}`;
	const arxivUrl = /arxiv\.org\/(?:abs|pdf)\/([^\s?#]+?)(?:\.pdf)?$/i.exec(paper.url);
	if (arxivUrl) return `arXiv: ${arxivUrl[1]}`;
	const doiUrl = /doi\.org\/(10\.[^\s?#]+)/i.exec(paper.url);
	if (doiUrl) return `doi: ${doiUrl[1]}`;
	return id || paper.url;
}

/** "Friel et al. (2024) RAGBench: Explainable Benchmark for ... arXiv: 2407.11005v2" */
export function formatReference(paper: Paper): string {
	const parts: string[] = [];
	if (paper.authors.length === 1) parts.push(lastName(paper.authors[0]));
	else if (paper.authors.length === 2) {
		parts.push(`${lastName(paper.authors[0])} and ${lastName(paper.authors[1])}`);
	} else if (paper.authors.length > 2) parts.push(`${lastName(paper.authors[0])} et al.`);
	if (paper.year) parts.push(`(${paper.year})`);

	const title = paper.title.trim();
	parts.push(/[.?!]$/.test(title) ? title : `${title}.`);

	const id = identifier(paper);
	if (id) parts.push(id);
	return parts.join(" ");
}

export function formatReferences(papers: Paper[]): string {
	return papers.map(formatReference).join("\n");
}
