/**
 * Import papers mentioned in a note (e.g. a deep-research report or a reading checklist) and link
 * the mentions to the paper notes afterwards.
 *
 * 1. Mask code, properties and existing links without changing source offsets.
 * 2. Mentions are found by the task LLM if one is configured, otherwise by a heuristic
 *    (links/ids, quoted titles, bold labels).
 * 3. The mentions are resolved and shown in the import dialog (step "Check").
 * 4. After the import, each mention's anchor text becomes the display text of a link to its note:
 *    "**Wallat et al. (2025)**" -> "**[[Correctness is not … (2412.18004v1)|Wallat et al. (2025)]]**".
 */
import { App, MarkdownView, Notice, TFile } from "obsidian";
import { maskCode, protectedLines } from "../../core/markdown-lines";
import { chatJson, taskModel, type ChatOptions } from "../../core/llm";
import { Job } from "../../core/jobs";
import { JobModal } from "../../core/job-modal";
import { isPaper, readPaper, shortcut } from "../../core/paper";
import type PaperManagerPlugin from "../../main";
import { extractReferences } from "../import/parse";
import { LocalLibrary } from "../import/local-match";
import { LibraryIndex, resolveMentions, type Mention } from "../import/resolve";
import { applyApiKeys } from "../import/sources/keys";
import { emptyMetadata, type Candidate, type ImportResult, type Occurrence } from "../import/types";
import { mapLimit } from "../../core/http";

interface NumberedLine {
	n: number;
	external: Map<number, { start: number; markdown: string }>;
	text: string;
}

/** Preserve positions so the preview and write use the same unlinked spans. */
function unlinkedLines(app: App, file: TFile, content: string): NumberedLine[] {
	const excluded = protectedLines(content);
	const cache = app.metadataCache.getFileCache(file);
	const refs = [...(cache?.links ?? []), ...(cache?.embeds ?? [])];
	const characters = content.split("");
	for (const { position, original } of refs) {
		const start = position.start.offset;
		const end = position.end.offset;
		if (content.slice(start, end) !== original || /\]\(https?:\/\//i.test(original)) continue;
		for (let i = start; i < end; i++) if (characters[i] !== "\n") characters[i] = " ";
	}
	const links = /!?(?:\[\[[^\]]+\]\]|\[[^\]]*\]\((?:[^()]|\([^)]*\))*\))/g;
	return characters.join("").split("\n").map((line, n) => {
		const external: NumberedLine["external"] = new Map();
		const text = excluded.has(n) ? "" : maskCode(line).replace(links, (markdown: string, start: number) => {
			// A publisher URL is still useful for lookup. Keep its surrounding Markdown intact.
			const url = /\]\((https?:\/\/[^\s]+)\)$/i.exec(markdown)?.[1];
			if (!url) return " ".repeat(markdown.length);
			const prefix = markdown.lastIndexOf(url);
			external.set(start + prefix, { start, markdown });
			return " ".repeat(prefix) + url + " ";
		});
		return { n, text, external };
	}).filter(({ text }) => text.trim());
}

/** "Wallat et al. (2025, ICTIR)" / "Smith and Lee 2024" → first author and year. */
function authorYear(text: string): { firstAuthor?: string; year?: string } {
	const m = /([A-ZÀ-ÖØ-ÞŁ][\p{L}'’-]+)(?:\s+et\s+al\.?|\s+(?:and|&)\s+[A-ZÀ-ÖØ-ÞŁ][\p{L}'’-]+)?,?\s*\(?((?:19|20)\d{2})/u.exec(text);
	return m ? { firstAuthor: m[1], year: m[2] } : {};
}

/** Without an LLM: identifiers, quoted titles and bold author-year labels. */
function heuristicMentions(lines: NumberedLine[]): Mention[] {
	const mentions: Mention[] = [];
	for (const { text, n } of lines) {
		const refs = extractReferences(text);
		const titles = [...text.matchAll(/[“"]([^”"]{12,250}?)[.,]?[”"]/g)].map((m) => m[1].trim());
		const labels = [...text.matchAll(/\*\*([^*]{3,120})\*\*/g)].map((m) => m[1].trim());
		const count = Math.max(refs.length, titles.length, labels.length);
		for (let i = 0; i < count; i++) {
			const identifier = refs[i]?.original;
			const title = titles[i];
			const bold = labels[i] || undefined;
			const ay = authorYear(bold ?? (count === 1 ? text : ""));
			const anchor = bold ?? title ?? identifier;
			if (!anchor || (!identifier && !title && !ay.firstAuthor)) continue;
			mentions.push({ line: n, anchor, identifier, title, citation: text, ...ay, searchable: !!(identifier || title) });
		}
	}
	return mentions;
}

interface LlmMention {
	line: number;
	anchor: string | null;
	title: string | null;
	first_author: string | null;
	year: number | null;
	identifier: string | null;
}

/**
 * Compact answer format: each paper is a fixed-order list instead of an object, so field names are not
 * repeated per paper (about half the output tokens, i.e. half the time). Structured decoding enforces it.
 */
const EXTRACT_SCHEMA = {
	type: "object",
	properties: {
		papers: {
			type: "array",
			items: {
				type: "array",
				prefixItems: [
					{ type: "integer" },
					{ type: ["string", "null"] },
					{ type: ["string", "null"] },
					{ type: ["string", "null"] },
					{ type: ["integer", "null"] },
					{ type: ["string", "null"] },
				],
				items: false,
				minItems: 6,
				maxItems: 6,
			},
		},
	},
	required: ["papers"],
	additionalProperties: false,
};

const EXTRACT_INSTRUCTIONS = `You extract mentions of specific scientific papers from a researcher's note.
The note is given line by line as "<line number>: <text>".

Answer with JSON: {"papers": [[line, anchor, title, first_author, year, identifier], ...]} — one list per specific paper mentioned (not general topics; not datasets or tools without a paper), include each line where the paper is mentioned. Use null for anything the note does not state:
- line: the line number of the mention.
- anchor: null if the link text should simply be the title. Otherwise a short substring copied EXACTLY from that line that names the paper, e.g. an author-year label such as "Wallat et al. (2025, ICTIR)". No markdown symbols (** or *) at the ends.
- title: the paper's title as stated in the note; null if not given. Do not guess titles.
- first_author: last name of the first author, if given.
- year: if given.
- identifier: a URL, arXiv id or DOI given for this paper on that line.

Example: {"papers": [[3, null, "Attention Is All You Need", "Vaswani", 2017, null], [7, "Wallat et al. (2025)", null, "Wallat", 2025, null]]}`;

/** Accepts the compact list form and, from servers that ignore the schema, the object form. */
function toMention(raw: unknown): LlmMention | null {
	const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
	const num = (v: unknown) => (typeof v === "number" ? v : typeof v === "string" && /^\d+$/.test(v) ? Number(v) : null);
	if (Array.isArray(raw)) {
		const line = num(raw[0]);
		return line === null ? null : { line, anchor: str(raw[1]), title: str(raw[2]), first_author: str(raw[3]), year: num(raw[4]), identifier: str(raw[5]) };
	}
	if (raw && typeof raw === "object") {
		const o = raw as Record<string, unknown>;
		const line = num(o.line);
		return line === null ? null : { line, anchor: str(o.anchor), title: str(o.title), first_author: str(o.first_author), year: num(o.year), identifier: str(o.identifier) };
	}
	return null;
}

/** Splits the note into parts of about 40,000 characters, one model request each. */
function chunkLines(lines: NumberedLine[]): NumberedLine[][] {
	const chunks: NumberedLine[][] = [];
	let current: NumberedLine[] = [];
	let size = 0;
	for (const line of lines) {
		if (size + line.text.length > 40000 && current.length > 0) {
			chunks.push(current);
			current = [];
			size = 0;
		}
		current.push(line);
		size += line.text.length + 8;
	}
	if (current.length > 0) chunks.push(current);

	return chunks;
}

/** Asks the task model for the paper mentions in one part of the note. */
async function llmMentions(plugin: PaperManagerPlugin, chunk: NumberedLine[], llm: ChatOptions = {}): Promise<Mention[]> {
	const byNumber = new Map(chunk.map((l) => [l.n, l.text]));
	const answer = await chatJson<{ papers?: unknown[] }>(
		plugin.app,
		plugin.settings,
		[
			{ role: "system", content: EXTRACT_INSTRUCTIONS },
			{ role: "user", content: chunk.map((l) => `${l.n}: ${l.text}`).join("\n") },
		],
		{ noReasoning: true, jsonSchema: { name: "paper_mentions", schema: EXTRACT_SCHEMA }, ...llm },
	);
	const mentions: Mention[] = [];
	for (const raw of answer.papers ?? []) {
		const p = toMention(raw);
		if (!p) continue;
		const line = byNumber.get(p.line);
		let anchor = (p.anchor ?? "").replace(/^[*_\s]+|[*_\s]+$/g, "");
		// Only keep anchors that really occur in the line, otherwise the link cannot be placed.
		if (!line || !anchor || !line.includes(anchor)) anchor = [p.title, p.identifier].find((s) => s && line?.includes(s)) ?? "";
		if (!p.title && !p.identifier && !p.first_author) continue;
		mentions.push({
			line: p.line,
			anchor,
			title: p.title || undefined,
			identifier: p.identifier || undefined,
			citation: line,
			firstAuthor: p.first_author || undefined,
			year: p.year ? String(p.year) : undefined,
			// Author and year alone are not enough to find the exact paper online.
			searchable: !!p.title || !!p.identifier,
		});
	}
	return mentions;
}

/** Candidate for a paper that is already in the library. */
function libraryCandidate(app: App, settings: PaperManagerPlugin["settings"], m: Mention, file: TFile, reason: string): Candidate {
	const paper = readPaper(app, file, settings);
	const meta = emptyMetadata("library");
	meta.title = paper.title;
	meta.authors = paper.authors;
	meta.date = paper.year;
	meta.url = paper.url;
	return { input: m.title || m.anchor || m.citation || "", anchor: m.anchor, meta, state: "exists", existing: file, message: `in your library (${reason})`, selected: false };
}

/**
 * Library first: every mention is looked up in the user's own papers (identifier, title, first author +
 * year, LLM judge for ambiguous cases). Only the rest is searched online, eight at a time; mentions with
 * too little information (only author and year) are not searched online.
 */
async function resolveFromLibraryFirst(
	plugin: PaperManagerPlugin,
	mentions: Mention[],
	progress: (done: number, total: number, online: number, k: number, c: Candidate) => void,
	started: (k: number) => void = () => undefined,
): Promise<Candidate[]> {
	const { app, settings } = plugin;
	const library = new LocalLibrary(app, settings);
	const index = new LibraryIndex(app, settings);
	let done = 0;
	let online = 0;
	return mapLimit(mentions, 8, async (m, k) => {
		started(k);
		let c: Candidate;
		const hit = await library.find({ title: m.title, firstAuthor: m.firstAuthor, year: m.year, identifier: m.identifier, context: m.citation });
		if (hit) c = libraryCandidate(app, settings, m, hit.file, hit.reason);
		else if (m.searchable === false && !m.title && !m.identifier) {
			c = {
				input: m.anchor || m.citation || "",
				anchor: m.anchor,
				meta: null,
				state: "notfound",
				message: "not in your library; the note gives too little to search online (add a title or link)",
				selected: false,
			};
		} else {
			online++;
			[c] = await resolveMentions([m], index, () => undefined);
		}
		progress(++done, mentions.length, online, k, c);
		return c;
	});
}
/** Combine repeated lookups into one import, keeping every exact source span. */
function groupMentions(mentions: Mention[], lines: NumberedLine[]) {
	const byLine = new Map(lines.map((line) => [line.n, line]));
	const grouped = new Map<string, { mention: Mention; occurrences: Occurrence[] }>();
	const used = new Map<number, Set<number>>();
	const frequencies = new Map<string, number>();
	for (const m of mentions) {
		const key = JSON.stringify([m.line, m.anchor]);
		frequencies.set(key, (frequencies.get(key) ?? 0) + 1);
	}
	for (const mention of mentions) {
		const { line, anchor } = mention;
		const key = (mention.identifier || mention.title || anchor || mention.citation || "").toLowerCase();
		const entry = grouped.get(key) ?? { mention, occurrences: [] };
		grouped.set(key, entry);
		if (line === undefined || !anchor) continue;
		const source = byLine.get(line);
		if (!source) continue;
		const { text } = source;
		const taken = used.get(line) ?? new Set<number>();
		used.set(line, taken);
		for (let offset = text.indexOf(anchor); offset >= 0; offset = text.indexOf(anchor, offset + anchor.length)) {
			const positions = Array.from({ length: anchor.length }, (_, i) => offset + i);
			if (positions.some((pos) => taken.has(pos))) continue;
			positions.forEach((pos) => taken.add(pos));
			const external = source.external.get(offset);
			entry.occurrences.push(external ? { line, offset: external.start, text: external.markdown } : { line, offset, text: anchor });
			if ((frequencies.get(JSON.stringify([line, anchor])) ?? 0) > 1) break;
		}
	}
	return [...grouped.values()];
}

async function linkMentions(
	app: App, settings: PaperManagerPlugin["settings"], source: TFile, original: string, results: ImportResult[],
): Promise<number> {
	const edits = results.flatMap((r) => (r.occurrences ?? []).map((o) => ({ ...o, file: r.file })));
	if (!edits.length) return 0;
	await app.vault.process(source, (data) => {
		if (data !== original) throw new Error("The note changed. Run Import papers mentioned in this note again to review the new positions.");
		const lines = data.split("\n");
		// Work backwards so later replacements never shift an earlier previewed span.
		edits.sort((a, b) => b.line - a.line || b.offset - a.offset);
		for (const [i, { line, offset, text, file }] of edits.entries()) {
			const before = lines[line].slice(0, offset);
			const after = lines[line].slice(offset + text.length);
			if (lines[line].slice(offset, offset + text.length) !== text) throw new Error("The proposed link no longer matches.");
			const url = /^(?:!?\[[^\]]*\]\()?https?:\/\//i.test(text);
			const display = url ? shortcut(readPaper(app, file, settings)) || file.basename : text;
			const link = app.fileManager.generateMarkdownLink(file, source.path, undefined, display);
			const task = /^\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[.\]\s*/.exec(before);
			if (task && settings.checklist.mode === "start" && edits[i + 1]?.line !== line) {
				const prefix = before.slice(task[0].length);
				if (!/\[\[|\]\(/.test(prefix) && (url || /[^\s*_~="“'‘]/.test(prefix))) {
					const label = shortcut(readPaper(app, file, settings)) || file.basename;
					const first = app.fileManager.generateMarkdownLink(file, source.path, undefined, label);
					lines[line] = task[0] + first + ": " + prefix + text + after;
					continue;
				}
			}
			lines[line] = before + (url ? text + " " : "") + link + after;
		}
		return lines.join("\n");
	});
	return edits.length;
}

/** Short text for a mention in the log. */
function mentionLabel(m: Mention): string {
	const who = [m.firstAuthor, m.year].filter(Boolean).join(" ");
	return m.title ? `"${m.title}"${who ? ` (${who})` : ""}` : m.anchor || who || (m.citation ?? "").slice(0, 80);
}

/**
 * Runs as a job with a progress dialog: one step per part of the note (one model request each),
 * then the lookup. Every step keeps a log, so a slow or failing request can be seen and copied.
 */
export async function importFromNote(plugin: PaperManagerPlugin, file: TFile): Promise<void> {
	const { app } = plugin;
	if (plugin.jobs.running) {
		new Notice("Another job is still running. Click its status bar entry to see it.");
		return;
	}
	const content = await app.vault.read(file);
	const lines = unlinkedLines(app, file, content);
	if (lines.length === 0) {
		new Notice("No unlinked text to check.");
		return;
	}
	const target = taskModel(plugin.settings);
	const chunks = target ? chunkLines(lines) : [lines];
	const labels = chunks.map((_, k) =>
		target
			? `Find paper mentions with ${target.model}${chunks.length > 1 ? ` (part ${k + 1} of ${chunks.length})` : ""}`
			: "Find paper mentions (links, ids and quoted titles; no model selected)",
	);
	labels.push("Look up the papers (your library first, then online)");

	// Mentions per part, kept in note order although the parts may finish in any order.
	const perChunk: Mention[][] = chunks.map(() => []);
	let mentions: Mention[] = [];
	let candidates: Candidate[] = [];
	const job = new Job(`Import papers from "${file.basename}"`, labels, async (i, run) => {
		if (i < chunks.length) {
			const chunk = chunks[i];
			const chars = chunk.reduce((n, l) => n + l.text.length, 0);
			run.log(i, `${chunk.length} lines with unlinked text (${chars.toLocaleString()} characters).`);
			const found = target ? await llmMentions(plugin, chunk, run.llm(i)) : heuristicMentions(chunk);
			for (const m of found) run.log(i, `Mention: ${mentionLabel(m)}`);
			perChunk[i] = found;
			return { message: `${found.length} mention${found.length === 1 ? "" : "s"} found` };
		}
		const groups = groupMentions(perChunk.flat(), lines);
		mentions = groups.map((group) => group.mention);
		if (mentions.length === 0) {
			run.log(
				i,
				target
					? "No paper mentions in lines without a link."
					: "Without a model only links, ids and quoted titles are recognized. Choose a model under Settings → LLM endpoints for free-form notes.",
			);
			return { state: "skipped", message: "no new paper mentions" };
		}
		applyApiKeys(app, plugin.settings);
		run.log(i, `Looking up ${mentions.length} paper${mentions.length === 1 ? "" : "s"}: your library first, then online (8 at a time).`);
		run.setEntries(i, mentions.map(mentionLabel));
		candidates = await resolveFromLibraryFirst(
			plugin,
			mentions,
			(done, total, _online, k, c) => {
				run.live(i, `${done} of ${total} looked up`);
				const what =
					c.state === "exists"
						? "already in your library"
						: c.meta
							? `found (${c.meta.provider})`
							: `not found${c.message ? `: ${c.message}` : ""}`;
				run.log(i, `${mentionLabel(mentions[k])} → ${what}`, c.meta || c.existing ? "info" : "warn");
				run.entry(i, k, c.meta || c.existing ? "done" : "failed", c.existing ? "in your library" : c.meta ? "" : "not found");
			},
			(k) => run.entry(i, k, "running"),
		);
		// Preserve a bare source URL without appending another link on the next run.
		const existingLinks = app.metadataCache.getFileCache(file)?.links ?? [];
		candidates.forEach((c, i) => {
			c.occurrences = groups[i].occurrences.filter(({ line, offset, text }) => {
				if (!c.existing || !/^(?:!?\[[^\]]*\]\()?https?:\/\//i.test(text)) return true;
				return !existingLinks.some((ref) => ref.position.start.line === line
					&& ref.position.start.col === offset + text.length + 1
					&& app.metadataCache.getFirstLinkpathDest(ref.link, file.path) === c.existing);
			});
		});
		const identified = candidates.filter((c) => c.meta || c.existing).length;
		return { message: `${identified} of ${candidates.length} identified` };
	});
	// The parts of a long note go to the model at the same time (Settings → Parallel requests).
	job.parallel = target ? plugin.settings.llm.maxParallel : 1;
	job.parallelUntil = chunks.length;
	let modal: JobModal | null = null;
	job.reopen = () => {
		modal = new JobModal(app, job, () => plugin.jobs.dismiss());
		modal.open();
	};
	job.on("finished", () => {
		if (job.cancelled || job.failed || candidates.length === 0) return;
		// Everything worked: continue in the import dialog (step "Check").
		plugin.jobs.dismiss();
		modal?.close();
		plugin.runImport({
			candidates,
			title: `Import papers from "${file.basename}"`,
			onFinished: async (results) => {
				const placed = await linkMentions(app, plugin.settings, file, content, results);
				return `Linked ${placed} mention${placed === 1 ? "" : "s"} in "${file.basename}".`;
			},
		});
	});
	plugin.jobs.start(job, { show: true });
}

export function registerDocumentImport(plugin: PaperManagerPlugin): void {
	const { app } = plugin;
	plugin.addCommand({
		id: "import-from-note",
		name: "Import papers mentioned in this note and link them",
		checkCallback: (checking) => {
			const file = app.workspace.getActiveViewOfType(MarkdownView)?.file;
			if (!file) return false;
			if (!checking) void importFromNote(plugin, file);
			return true;
		},
	});
	plugin.registerEvent(
		app.workspace.on("file-menu", (menu, file) => {
			if (!(file instanceof TFile) || file.extension !== "md" || isPaper(app, file, plugin.settings)) return;
			menu.addItem((item) =>
				item
					.setSection("action")
					.setTitle("Paper Manager++: import papers mentioned here")
					.setIcon("file-search")
					.onClick(() => void importFromNote(plugin, file)),
			);
		}),
	);
}
