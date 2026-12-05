/**
 * Full text from arXiv for the summarizer. arXiv's HTML version (from the LaTeX source) gives cleaner
 * text than PDF extraction: real headings, formulas as LaTeX, tables as rows. Older papers without an
 * HTML version are read from ar5iv. Also reads the arXiv record (latest version and its date), so the
 * summarizer can warn when the preprint is much older than the published paper.
 */
import { getText } from "../../core/http";

export interface ArxivRecord {
	/** Id with the latest version, e.g. "2306.01234v3". */
	id: string;
	version: string;
	/** Date of the latest version. */
	updated: Date;
	/** Date of version 1. */
	published: Date;
	doi: string;
	journalRef: string;
}

/** "2306.01234v2" -> "2306.01234"; old-style ids keep their archive prefix. */
export function arxivBaseId(id: string): string {
	return id.trim().replace(/v\d+$/, "");
}

/** The arXiv id of a paper note: arxivId/arxiv property, an arXiv paper id, or an arXiv URL. */
export function arxivIdOf(frontmatter: Record<string, unknown> | undefined, paperId: string, url: string): string {
	const candidates = [frontmatter?.arxivId, frontmatter?.arxiv, paperId, url].map((v) => (typeof v === "string" ? v : ""));
	for (const c of candidates) {
		const m = /(?:arxiv\.org\/(?:abs|pdf|html)\/|10\.48550\/arxiv\.|^)(\d{4}\.\d{4,5}(?:v\d+)?|[a-z-]+(?:\.[A-Z]{2})?\/\d{7}(?:v\d+)?)$/i.exec(c.trim().replace(/\.pdf$/i, ""));
		if (m) return arxivBaseId(m[1]);
	}
	return "";
}

export async function arxivRecord(id: string): Promise<ArxivRecord | null> {
	const xml = await getText(`https://export.arxiv.org/api/query?id_list=${encodeURIComponent(arxivBaseId(id))}&max_results=1`);
	const entry = new DOMParser().parseFromString(xml, "application/xml").getElementsByTagName("entry")[0];
	if (!entry) return null;
	const text = (tag: string) => (entry.getElementsByTagName(tag)[0]?.textContent ?? "").trim();
	const full = /arxiv\.org\/abs\/(.+)$/.exec(text("id"))?.[1];
	if (!full) return null;
	return {
		id: full,
		version: /v(\d+)$/.exec(full)?.[0] ?? "v1",
		updated: new Date(text("updated")),
		published: new Date(text("published")),
		doi: text("arxiv:doi"),
		journalRef: text("arxiv:journal_ref"),
	};
}

// ---- HTML -> markdown --------------------------------------------------------------------------

const SKIP = new Set(["SCRIPT", "STYLE", "NAV", "HEADER", "FOOTER", "BUTTON", "SVG", "IMG", "NOSCRIPT", "FORM"]);
const SKIP_CLASS = /\b(ltx_bibliography|ltx_page_footer|ltx_page_header|ltx_role_footnote|ltx_TOC|ar5iv-footer|ltx_dates|package-alerts|html-header)\b/;
const BLOCK = new Set(["P", "DIV", "SECTION", "ARTICLE", "LI", "TABLE", "TR", "FIGURE", "FIGCAPTION", "BLOCKQUOTE", "H1", "H2", "H3", "H4", "H5", "H6", "UL", "OL", "DL", "DT", "DD"]);

function inline(node: Node): string {
	if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
	if (node.nodeType !== Node.ELEMENT_NODE) return "";
	const el = node as Element;
	if (SKIP.has(el.tagName.toUpperCase()) || SKIP_CLASS.test(el.className?.toString?.() ?? "")) return "";
	if (el.tagName.toLowerCase() === "math") {
		const tex = el.getAttribute("alttext") ?? el.textContent ?? "";
		return el.getAttribute("display") === "block" ? `\n$$${tex}$$\n` : `$${tex}$`;
	}
	return Array.from(el.childNodes).map(inline).join("");
}

function blocks(el: Element, out: string[]): void {
	const tag = el.tagName.toUpperCase();
	if (SKIP.has(tag) || SKIP_CLASS.test(el.className?.toString?.() ?? "")) return;
	const heading = /^H([1-6])$/.exec(tag);
	if (heading) {
		out.push(`${"#".repeat(Number(heading[1]))} ${inline(el).replace(/\s+/g, " ").trim()}`);
		return;
	}
	if (tag === "TABLE") {
		const rows = Array.from(el.querySelectorAll("tr")).map((tr) =>
			`| ${Array.from(tr.children).map((c) => inline(c).replace(/\s+/g, " ").trim()).join(" | ")} |`,
		);
		if (rows.length) out.push(rows.join("\n"));
		return;
	}
	if (tag === "FIGCAPTION") {
		out.push(`*${inline(el).replace(/\s+/g, " ").trim()}*`);
		return;
	}
	if (tag === "LI") {
		out.push(`- ${inline(el).replace(/\s+/g, " ").trim()}`);
		return;
	}
	const hasBlockChild = Array.from(el.children).some((c) => BLOCK.has(c.tagName.toUpperCase()) || c.tagName.toLowerCase() === "math" && c.getAttribute("display") === "block");
	if (!hasBlockChild) {
		const t = inline(el).replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
		if (t) out.push(t);
		return;
	}
	// Mixed content: text runs between block children become their own paragraphs.
	let run = "";
	const flush = () => {
		const t = run.replace(/[ \t]+/g, " ").trim();
		if (t) out.push(t);
		run = "";
	};
	for (const child of Array.from(el.childNodes)) {
		if (child.nodeType === Node.ELEMENT_NODE && BLOCK.has((child as Element).tagName.toUpperCase())) {
			flush();
			blocks(child as Element, out);
		} else run += inline(child);
	}
	flush();
}

export function htmlToMarkdown(html: string): string {
	const doc = new DOMParser().parseFromString(html, "text/html");
	const root = doc.querySelector("article.ltx_document, .ltx_document, article, main") ?? doc.body;
	const out: string[] = [];
	blocks(root, out);
	return out.join("\n\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** Full text of the arXiv HTML version (arxiv.org/html, else ar5iv), cut to maxChars. */
export async function arxivFullText(id: string, maxChars: number): Promise<{ text: string; truncated: boolean; from: string }> {
	const base = arxivBaseId(id);
	const tries = [`https://arxiv.org/html/${base}`, `https://ar5iv.labs.arxiv.org/html/${base}`];
	let lastError = "";
	for (const url of tries) {
		try {
			const md = htmlToMarkdown(await getText(url));
			// ar5iv answers papers it cannot convert with a short error page.
			if (md.length < 2000) {
				lastError = `${url}: no usable text`;
				continue;
			}
			return { text: md.slice(0, maxChars), truncated: md.length > maxChars, from: url };
		} catch (e) {
			lastError = `${url}: ${e instanceof Error ? e.message : String(e)}`;
		}
	}
	throw new Error(`no arXiv HTML version (${lastError})`);
}

/** Whole months between two dates (b later than a gives a positive number). */
export function monthsBetween(a: Date, b: Date): number {
	return Math.round((b.getTime() - a.getTime()) / (1000 * 60 * 60 * 24 * 30.44));
}
