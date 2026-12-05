/**
 * Blocks of a paper note: named parts that features (and MCP clients) can find, read and replace.
 *
 * - Callout blocks: "> [!summary] …" followed by "> …" lines; name = callout type ("summary").
 * - Heading blocks: a heading and everything up to the next heading of the same or a higher level;
 *   name = heading text ("Methodology").
 * Names are matched case-insensitively. Pure string functions (content = whole note incl. properties).
 */
import { getFrontMatterInfo } from "obsidian";

export interface Block {
	kind: "callout" | "heading";
	name: string;
	/** First line (the callout header or the heading). */
	start: number;
	/** First line after the block. */
	end: number;
}

const CALLOUT = /^>\s*\[!([\w-]+)\][+-]?\s*(.*)$/;
const HEADING = /^(#{1,6})\s+(.+?)\s*#*\s*$/;

function bodyStartLine(content: string): number {
	return content.slice(0, getFrontMatterInfo(content).contentStart).split("\n").length - 1;
}

export function listBlocks(content: string): Block[] {
	const lines = content.split("\n");
	const blocks: Block[] = [];
	let inCode = false;
	for (let i = bodyStartLine(content); i < lines.length; i++) {
		const line = lines[i];
		if (/^\s*(```|~~~)/.test(line)) inCode = !inCode;
		if (inCode) continue;
		const callout = CALLOUT.exec(line);
		if (callout) {
			let end = i + 1;
			while (end < lines.length && lines[end].startsWith(">")) end++;
			blocks.push({ kind: "callout", name: callout[1].toLowerCase(), start: i, end });
			continue;
		}
		const heading = HEADING.exec(line);
		if (heading) {
			const level = heading[1].length;
			let end = i + 1;
			let code = false;
			for (; end < lines.length; end++) {
				if (/^\s*(```|~~~)/.test(lines[end])) code = !code;
				const h = !code && HEADING.exec(lines[end]);
				if (h && h[1].length <= level) break;
			}
			blocks.push({ kind: "heading", name: heading[2].trim(), start: i, end });
		}
	}
	return blocks;
}

export function findBlock(content: string, name: string): Block | null {
	const wanted = name.trim().toLowerCase();
	const blocks = listBlocks(content);
	return blocks.find((b) => b.kind === "callout" && b.name === wanted) ?? blocks.find((b) => b.name.toLowerCase() === wanted) ?? null;
}

/** The block's text without its header line and without callout "> " prefixes. */
export function blockText(content: string, block: Block): string {
	const lines = content.split("\n").slice(block.start, block.end);
	if (block.kind === "callout") {
		const title = CALLOUT.exec(lines[0])?.[2] ?? "";
		return [title, ...lines.slice(1).map((l) => l.replace(/^>\s?/, ""))].join("\n").trim();
	}
	return lines.slice(1).join("\n").trim();
}

/**
 * Replaces the text of a block, or adds the block if it does not exist: a callout at the top of the
 * note body, a heading ("## name") at the end. `kind` decides what to create; default is a callout
 * for the common callout names (summary, abstract, tldr, note, info) and a heading otherwise.
 */
export function setBlock(content: string, name: string, text: string, kind?: "callout" | "heading"): string {
	const lines = content.split("\n");
	const existing = findBlock(content, name);
	const asKind = existing?.kind ?? kind ?? (/^(summary|abstract|tldr|note|info|tip|important)$/i.test(name) ? "callout" : "heading");
	const body = text.trim().split("\n");
	const render = (): string[] => {
		if (asKind === "callout") {
			const type = existing?.name ?? name.trim().toLowerCase();
			return [`> [!${type}]`, ...body.map((l) => (l ? `> ${l}` : ">"))];
		}
		const header = existing ? lines[existing.start] : `## ${name.trim()}`;
		return [header, "", ...body, ""];
	};
	if (existing) {
		lines.splice(existing.start, existing.end - existing.start, ...render());
		return lines.join("\n");
	}
	if (asKind === "callout") {
		const at = bodyStartLine(content);
		lines.splice(at, 0, ...render(), "");
		return lines.join("\n");
	}
	return `${content.trimEnd()}\n\n${render().join("\n")}`;
}
