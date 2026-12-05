/**
 * Finds the bibliography entry a citation link in a PDF points to, using the pdf.js document of
 * Obsidian's PDF viewer (internal API, accessed defensively).
 *
 * LaTeX (hyperref) PDFs link citations to named destinations such as "cite.lewis2020rag" that
 * sit at the start of the bibliography entry. The entry text is read from that page: lines from
 * the destination downwards, in the destination's column, until the next entry starts (a line
 * at the same left edge as the first one when continuation lines are indented, a vertical gap,
 * or a new "[n]" label).
 */

/** The parts of pdf.js's document API this file uses. */
export interface PdfDocument {
	getDestination(name: string): Promise<unknown[] | null>;
	getPageIndex(ref: unknown): Promise<number>;
	getPage(pageNumber: number): Promise<PdfPage>;
}
interface PdfPage {
	view: number[];
	getTextContent(): Promise<{ items: unknown[] }>;
}
interface PdfTextItem {
	str?: unknown;
	width?: number;
	height?: number;
	transform: number[];
}

interface Item {
	str: string;
	w: number;
	x: number;
	y: number;
	h: number;
}

/** Destinations that are not bibliography entries. */
const NOT_BIB = /^(page|section|subsection|subsubsection|figure|table|equation|appendix|item|hfootnote|doc-start|algorithm|theorem|lemma|chapter|footnote)/i;

export function isCitationDest(dest: string): boolean {
	return !!dest && !NOT_BIB.test(dest) && !/^page=/.test(dest);
}

export async function bibliographyEntry(doc: PdfDocument, dest: string | unknown[]): Promise<string | null> {
	const explicit: unknown[] | null = typeof dest === "string" ? await doc.getDestination(dest) : dest;
	if (!explicit || !explicit[0]) return null;
	const pageIndex: number = typeof explicit[0] === "number" ? explicit[0] : await doc.getPageIndex(explicit[0]);
	const page = await doc.getPage(pageIndex + 1);
	const kind: string = (explicit[1] as { name?: string } | undefined)?.name ?? "XYZ";
	const pageWidth: number = page.view[2];
	const pageHeight: number = page.view[3];
	const destX: number = kind === "XYZ" && typeof explicit[2] === "number" ? explicit[2] : 0;
	const destY: number =
		kind === "XYZ" && typeof explicit[3] === "number" ? explicit[3] : typeof explicit[2] === "number" ? explicit[2] : pageHeight;

	const content = await page.getTextContent();
	const items: Item[] = (content.items as PdfTextItem[])
		.filter((i): i is PdfTextItem & { str: string } => typeof i.str === "string" && i.str.trim() !== "")
		.map((i) => ({ str: i.str, w: i.width ?? 0, x: i.transform[4], y: i.transform[5], h: Math.abs(i.transform[3]) || i.height || 10 }));

	// Column of the destination: in two-column layouts (almost) no text crosses the middle of the
	// page — a few full-width elements such as headers or captions are tolerated.
	const mid = pageWidth / 2;
	const crossing = items.filter((i) => i.x < mid - 10 && i.x + i.w > mid + 10).length;
	const rightSide = items.filter((i) => i.x > mid + 10).length;
	const twoColumns = items.length > 0 && crossing / items.length < 0.05 && rightSide / items.length > 0.15;
	const left = destX > 0 ? destX - 15 : 0;
	const right = twoColumns ? (destX < pageWidth * 0.48 ? pageWidth * 0.5 : pageWidth) : pageWidth;
	// The destination sits about one line height above the entry's first baseline (in some styles it is
	// exactly the previous line's baseline), so the entry starts at least half a line below it.
	const inColumn = items.filter((i) => i.x >= left && i.x < right && i.y <= destY - 0.5 * i.h);

	// Group into lines (top to bottom); within a line, items are joined left to right (items of one
	// line can have slightly different baselines, e.g. a label "[42]").
	const groups: { y: number; h: number; items: Item[] }[] = [];
	for (const item of inColumn.sort((a, b) => b.y - a.y)) {
		const group = groups.find((g) => Math.abs(g.y - item.y) < Math.max(2, item.h * 0.4));
		if (group) group.items.push(item);
		else groups.push({ y: item.y, h: item.h, items: [item] });
	}
	const lines = groups
		.map((g) => {
			const sorted = g.items.sort((a, b) => a.x - b.x);
			let text = "";
			for (const item of sorted) text += (text === "" || text.endsWith("-") || item.str.startsWith(" ") ? "" : " ") + item.str;
			return { y: g.y, h: g.h, x: sorted[0].x, text };
		})
		.sort((a, b) => b.y - a.y);
	if (lines.length === 0) return null;

	const first = lines[0];
	const out = [first.text];
	let previousY = first.y;
	for (const line of lines.slice(1, 10)) {
		const gap = previousY - line.y;
		if (gap > first.h * 2.2) break;
		// A new entry starts at the first line's left edge (continuations are indented),
		// or with a numeric label.
		if (Math.abs(line.x - first.x) < 1.5 && out.length >= 1 && lines.some((l) => l !== first && l.x > first.x + 4)) break;
		if (/^\s*\[\d+\]/.test(line.text)) break;
		out.push(line.text);
		previousY = line.y;
	}
	const text = out
		.join(" ")
		.replace(/(\w)- (\w)/g, "$1$2")
		.replace(/\s+/g, " ")
		.replace(/^\s*\[\d+\]\s*/, "")
		.trim();
	return text.length >= 20 ? text : null;
}
