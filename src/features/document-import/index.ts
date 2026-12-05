/**
 * Import papers mentioned in a note (e.g. a deep-research report or a reading checklist) and link
 * the mentions to the paper notes afterwards.
 *
 * 1. Lines that already link to a paper note are skipped, so the command can be run again after
 *    adding more papers to the note.
 * 2. Mentions are found by the task LLM if one is configured, otherwise by a heuristic
 *    (links/ids, quoted titles, bold labels).
 * 3. The mentions are resolved and shown in the import dialog (step "Check").
 * 4. After the import, each mention's anchor text becomes the display text of a link to its note:
 *    "**Wallat et al. (2025)**" -> "**[[Correctness is not … (2412.18004v1)|Wallat et al. (2025)]]**".
 */
import { App, MarkdownView, Notice, TFile, getLinkpath } from "obsidian";
import { chatJson, taskModel, type ChatOptions } from "../../core/llm";
import { Job } from "../../core/jobs";
import { JobModal } from "../../core/job-modal";
import { isPaper, lastName, readPaper, shortcut } from "../../core/paper";
import type PaperManagerPlugin from "../../main";
import { extractReferences } from "../import/parse";
import { LocalLibrary } from "../import/local-match";
import { LibraryIndex, resolveMentions, type Mention } from "../import/resolve";
import { applyApiKeys } from "../import/sources/keys";
import { emptyMetadata, type Candidate, type ImportResult } from "../import/types";
import { mapLimit } from "../../core/http";

interface NumberedLine {
	n: number;
	text: string;
}

/** Lines that do not yet link to a paper note. */
function unlinkedLines(app: App, plugin: PaperManagerPlugin, file: TFile, content: string): NumberedLine[] {
	const lines = content.split("\n");
	const linkedLines = new Set<number>();
	for (const link of app.metadataCache.getFileCache(file)?.links ?? []) {
		const dest = app.metadataCache.getFirstLinkpathDest(getLinkpath(link.link), file.path);
		if (dest && isPaper(app, dest, plugin.settings)) linkedLines.add(link.position.start.line);
	}
	const fmEnd = app.metadataCache.getFileCache(file)?.frontmatterPosition?.end.line ?? -1;
	return lines
		.map((text, n) => ({ n, text }))
		.filter((l) => l.n > fmEnd && !linkedLines.has(l.n) && l.text.trim().length > 0);
}

/** "Wallat et al. (2025, ICTIR)" / "Smith and Lee 2024" → first author and year. */
function authorYear(text: string): { firstAuthor?: string; year?: string } {
	const m = /([A-ZÀ-ÖØ-ÞŁ][\p{L}'’-]+)(?:\s+et\s+al\.?|\s+(?:and|&)\s+[A-ZÀ-ÖØ-ÞŁ][\p{L}'’-]+)?,?\s*\(?((?:19|20)\d{2})/u.exec(text);
	return m ? { firstAuthor: m[1], year: m[2] } : {};
}

/** Without an LLM: identifiers, quoted titles and bold author-year labels. */
function heuristicMentions(lines: NumberedLine[]): Mention[] {
	const mentions: Mention[] = [];
	for (const { text } of lines) {
		const refs = extractReferences(text);
		const quoted = /[“"]([^”"]{12,250}?)[.,]?[”"]/.exec(text)?.[1]?.trim();
		const bold = /\*\*([^*]{3,120})\*\*/.exec(text)?.[1]?.trim();
		const ay = authorYear(bold ?? text);
		if (refs.length > 0) {
			// Prefer linking the bold label if there is one; otherwise the link itself gets a link appended.
			mentions.push({ anchor: bold ?? refs[0].original, identifier: refs[0].original, title: quoted, citation: text, ...ay, searchable: true });
		} else if (quoted) {
			mentions.push({ anchor: bold ?? quoted, title: quoted, citation: text, ...ay, searchable: true });
		} else if (bold && ay.firstAuthor) {
			// Only an author-year label: can be matched in the library, not searched online.
			mentions.push({ anchor: bold, citation: text, ...ay, searchable: false });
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

Answer with JSON: {"papers": [[line, anchor, title, first_author, year, identifier], ...]} — one list per specific paper mentioned (not general topics; not datasets or tools without a paper), each paper once (its first mention). Use null for anything the note does not state:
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
		if (!line || !anchor || !line.includes(anchor)) anchor = p.title && line?.includes(p.title) ? p.title : "";
		if (!p.title && !p.identifier && !p.first_author) continue;
		mentions.push({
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
/** True if position i of the line lies inside [[…]] or [..](..). */
function insideLink(line: string, i: number): boolean {
	const before = line.slice(0, i);
	if (before.lastIndexOf("[[") > before.lastIndexOf("]]")) return true;
	const md = before.lastIndexOf("](");
	return md >= 0 && before.lastIndexOf(")") < md;
}

/** "- [ ] " (also nested, quoted, numbered): the part before the task text. */
const TASK_START = /^\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[.\]\s*/;

/** Texts that may name the paper in a line: the anchor, the title as given and as in the note, author-year labels. */
function nameCandidates(app: App, settings: PaperManagerPlugin["settings"], r: ImportResult): (string | RegExp)[] {
	const paper = readPaper(app, r.file, settings);
	const list: (string | RegExp)[] = [];
	if (r.anchor && !/^https?:\/\//.test(r.anchor)) list.push(r.anchor);
	if (r.input && !/^https?:\/\//.test(r.input)) list.push(r.input);
	if (paper.title) list.push(paper.title);
	const last = paper.authors[0] ? lastName(paper.authors[0]) : "";
	if (last && paper.year) {
		const name = last.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		// "Lewis et al. (2020)", "Lewis et al., 2020", "Lewis and Smith 2020", "Lewis (2020, NeurIPS)"
		list.push(new RegExp(`${name}(?:\\s+et\\s+al\\.?|\\s+(?:and|&)\\s+[\\p{L}'’-]+)?,?\\s*\\(?${paper.year}(?:,[^)]*)?\\)?`, "u"));
	}
	return list;
}

/** Position and text of the earliest candidate in line[from..] (case-insensitive for plain strings). */
function earliest(line: string, from: number, candidates: (string | RegExp)[]): { index: number; text: string } | null {
	let best: { index: number; text: string } | null = null;
	const rest = line.slice(from);
	for (const c of candidates) {
		let index = -1;
		let text = "";
		if (typeof c === "string") {
			if (c.length < 3) continue;
			index = rest.toLowerCase().indexOf(c.toLowerCase());
			text = index >= 0 ? rest.slice(index, index + c.length) : "";
		} else {
			const m = c.exec(rest);
			if (m) {
				index = m.index;
				text = m[0];
			}
		}
		while (index >= 0 && insideLink(line, from + index)) index = -1; // already linked: ignore
		if (index >= 0 && (!best || index < best.index || (index === best.index && text.length > best.text.length))) best = { index, text };
	}
	return best ? { index: from + best.index, text: best.text } : null;
}

/** Links the paper name that starts a checklist item in place, or puts a link in front of the item text. */
function linkAtTaskStart(line: string, start: number, candidates: (string | RegExp)[], link: (display: string) => string, fallback: string): string {
	const hit = earliest(line, start, candidates);
	if (hit && line.slice(start, hit.index).replace(/[\s*_~="“'‘]/g, "") === "") {
		return line.slice(0, hit.index) + link(hit.text) + line.slice(hit.index + hit.text.length);
	}
	return line.slice(0, start) + `${link(fallback)}: ` + line.slice(start);
}

/** Links each anchor (first unlinked occurrence) to its note. Returns the number of links placed. */
export async function linkMentions(
	app: App,
	settings: PaperManagerPlugin["settings"],
	source: TFile,
	results: ImportResult[],
): Promise<number> {
	let placed = 0;
	await app.vault.process(source, (data) => {
		const lines = data.split("\n");
		for (const r of results) {
			const anchor = r.anchor;
			if (!anchor) continue;
			const isUrl = /^https?:\/\//.test(anchor);
			for (let n = 0; n < lines.length; n++) {
				const line = lines[n];
				let i = line.indexOf(anchor);
				while (i >= 0 && insideLink(line, i)) i = line.indexOf(anchor, i + 1);
				if (i < 0) continue;
				const task = TASK_START.exec(line);
				// Checklist items count as paper items only when the link starts the item (checklist setting
				// "start"). Then the paper's name that comes first in the item is linked — the title or an
				// author-year label, whichever the item starts with; if neither does, the link goes in front.
				if (task && settings.checklist.mode === "start") {
					lines[n] = linkAtTaskStart(line, task[0].length, nameCandidates(app, settings, r), (display) =>
						app.fileManager.generateMarkdownLink(r.file, source.path, undefined, display),
						shortcut(readPaper(app, r.file, settings)) || r.file.basename,
					);
				} else {
					const display = isUrl ? shortcut(readPaper(app, r.file, settings)) || r.file.basename : anchor;
					const link = app.fileManager.generateMarkdownLink(r.file, source.path, undefined, display);
					lines[n] = isUrl
						? line.slice(0, i + anchor.length) + ` ${link}` + line.slice(i + anchor.length)
						: line.slice(0, i) + link + line.slice(i + anchor.length);
				}
				placed++;
				break;
			}
		}
		return lines.join("\n");
	});
	return placed;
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
	const lines = unlinkedLines(app, plugin, file, content);
	if (lines.length === 0) {
		new Notice("Every line of this note already links to a paper note.");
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
			run.log(i, `${chunk.length} lines without a paper link (${chars.toLocaleString()} characters).`);
			const found = target ? await llmMentions(plugin, chunk, run.llm(i)) : heuristicMentions(chunk);
			for (const m of found) run.log(i, `Mention: ${mentionLabel(m)}`);
			perChunk[i] = found;
			return { message: `${found.length} mention${found.length === 1 ? "" : "s"} found` };
		}
		mentions = perChunk.flat();
		// The same anchor twice would be linked twice to the first occurrence; keep the first.
		const seen = new Set<string>();
		mentions = mentions.filter((m) => {
			const key = (m.anchor || m.title || m.citation || "").toLowerCase();
			if (seen.has(key)) return false;
			seen.add(key);
			return true;
		});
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
			folder: plugin.settings.import.noteFolder,
			onFinished: async (results) => {
				const placed = await linkMentions(app, plugin.settings, file, results);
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
