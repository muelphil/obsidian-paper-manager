/** Step 1 -> 2: turns the input text into references (links/ids) or a list of titles. Pure functions. */
import { arxivBase } from "./similarity";
import { SOURCES } from "./sources";
import type { FoundReference } from "./types";

/**
 * Finds links and identifiers of all sources. Text claimed by an earlier source is not offered to
 * later ones, and each paper is reported once (first occurrence, in text order).
 */
export function extractReferences(text: string): FoundReference[] {
	const claimed: [number, number][] = [];
	const overlaps = (start: number, end: number) => claimed.some(([s, e]) => start < e && end > s);
	const all: FoundReference[] = [];
	for (const source of SOURCES) {
		for (const ref of source.extract(text)) {
			const end = ref.index + ref.original.length;
			if (overlaps(ref.index, end)) continue;
			claimed.push([ref.index, end]);
			all.push(ref);
		}
	}
	all.sort((a, b) => a.index - b.index);
	const seen = new Set<string>();
	return all.filter((ref) => {
		const key = `${ref.sourceId}:${ref.sourceId === "arxiv" ? arxivBase(ref.id) : ref.id.toLowerCase()}`;
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});
}

/**
 * One title per line. List markers, checkboxes, numbering, emphasis and quotes around the line are
 * removed; headings, links-only lines and very short lines are ignored.
 */
export function extractTitles(text: string): string[] {
	const titles: string[] = [];
	const seen = new Set<string>();
	for (const raw of text.split(/\r?\n/)) {
		let line = raw.trim();
		if (!line || line.startsWith("#")) continue;
		line = line
			.replace(/^(?:[-*+]|\d+[.)])\s+/, "")
			.replace(/^\[.\]\s+/, "")
			.replace(/^[*_"'“”‘’`\s]+|[*_"'“”‘’`\s.]+$/g, "")
			.trim();
		if (line.length < 8 || /^https?:\/\/\S+$/.test(line)) continue;
		const key = line.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		titles.push(line);
	}
	return titles;
}

/** Reference-list entries: one per line (or per blank-line-separated block), list markers and "[12]" numbers removed. */
export function extractCitationLines(text: string): string[] {
	const blocks = /\n\s*\n/.test(text.trim()) ? text.split(/\n\s*\n/) : text.split(/\r?\n/);
	return blocks
		.map((b) =>
			b
				.replace(/\s+/g, " ")
				.replace(/^\s*(?:[-*+]|\d+[.)]|\[\d+\])\s+/, "")
				.trim(),
		)
		.filter((b) => b.length >= 20);
}
