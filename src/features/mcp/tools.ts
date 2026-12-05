/**
 * Tools the MCP server offers. Each tool has a JSON schema (shown to the client) and a handler that
 * returns JSON-serializable data. Handlers throw on bad input; the server turns that into an error
 * result the model can read.
 */
import { editFrontmatter } from "../../core/frontmatter";
import { TFile, getFrontMatterInfo, normalizePath } from "obsidian";
import { setRating, setStatus } from "../../core/actions";
import { blockText, findBlock, listBlocks, setBlock } from "../../core/blocks";
import { collectionName, collectionOf, inCollection, listCollections, paperFolderOf } from "../../core/collections";
import { isPaper, normalizeTag, readPaper, resolvePdf, shortcut, toText, visibleTags, writeKey } from "../../core/paper";
import type PaperManagerPlugin from "../../main";
import { extractCitationLines, extractReferences, extractTitles } from "../import/parse";
import { LibraryIndex, resolveCitations, resolveReferences, resolveTitles } from "../import/resolve";
import { applyApiKeys } from "../import/sources/keys";
import { PaperWriter } from "../import/writer";
import { extractPdfText } from "../summarizer/pdf-text";

export interface Tool {
	name: string;
	description: string;
	inputSchema: Record<string, unknown>;
	run(args: Record<string, unknown>): Promise<unknown>;
}

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const strList = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);

export function buildTools(plugin: PaperManagerPlugin): Tool[] {
	const { app } = plugin;
	const settings = () => plugin.settings;

	const papers = () => app.vault.getMarkdownFiles().filter((f) => isPaper(app, f, settings()));
	const summary = (file: TFile) => {
		const p = readPaper(app, file, settings());
		return {
			path: file.path,
			title: p.title,
			shortcut: shortcut(p),
			authors: p.authors,
			year: p.year,
			status: p.status,
			rating: p.rating,
			tags: visibleTags(p, settings()),
			collection: collectionOf(file, settings()),
			has_pdf: !!resolvePdf(app, p),
		};
	};
	const paperFile = (path: unknown): TFile => {
		const file = app.vault.getAbstractFileByPath(normalizePath(str(path)));
		if (!(file instanceof TFile) || !isPaper(app, file, settings())) throw new Error(`No paper note at "${str(path)}".`);
		return file;
	};

	return [
		{
			name: "search_papers",
			description:
				"Search the paper notes in the Obsidian vault. All filters are optional and combined with AND. Returns path, title, authors, year, status, rating, tags and collection of each paper.",
			inputSchema: {
				type: "object",
				properties: {
					query: { type: "string", description: "Words that must all occur in title, authors, tags or year (keyword search)." },
					semantic_query: {
						type: "string",
						description: "Search by meaning (needs an embedding model in the plugin settings); results are ranked by relevance and include a score.",
					},
					has_block: { type: "string", description: "Only papers that have this block, e.g. 'summary' (a [!summary] callout) or a heading such as 'Methodology'." },
					missing_block: { type: "string", description: "Only papers that lack this block, e.g. 'summary' to find papers still to summarize." },
					status: { type: "string" },
					tag: { type: "string", description: "Tag without '#'." },
					collection: { type: "string", description: "Folder path of a collection." },
					limit: { type: "number", default: 50 },
				},
			},
			run: async (args) => {
				const words = str(args.query).toLowerCase().split(/\s+/).filter(Boolean);
				const tag = normalizeTag(str(args.tag)).toLowerCase();
				const out = papers()
					.filter((f) => !args.collection || inCollection(f, str(args.collection)))
					.map(summary)
					.filter((p) => !args.status || p.status === str(args.status))
					.filter((p) => !tag || p.tags.some((t) => t.toLowerCase() === tag))
					.filter((p) => {
						const hay = `${p.title} ${p.authors.join(" ")} ${p.tags.join(" ")} ${p.year}`.toLowerCase();
						return words.every((w) => hay.includes(w));
					});
				const limit = typeof args.limit === "number" ? args.limit : 50;
				let result: (ReturnType<typeof summary> & { score?: number })[] = out;
				if (args.has_block || args.missing_block) {
					const kept = [];
					for (const p of result) {
						const content = await app.vault.cachedRead(paperFile(p.path));
						if (args.has_block && !findBlock(content, str(args.has_block))) continue;
						if (args.missing_block && findBlock(content, str(args.missing_block))) continue;
						kept.push(p);
					}
					result = kept;
				}
				if (str(args.semantic_query)) {
					const hits = await plugin.embeddings.search(str(args.semantic_query), Math.max(limit, 100));
					const scores = new Map(hits.map((h) => [h.file.path, h.score]));
					result = result
						.filter((p) => scores.has(p.path))
						.map((p) => ({ ...p, score: Math.round((scores.get(p.path) ?? 0) * 1000) / 1000 }))
						.sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
				}
				return { total: result.length, papers: result.slice(0, limit) };
			},
		},
		{
			name: "get_paper",
			description: "Read one paper note: its properties and its markdown content (summary, notes).",
			inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
			run: async (args) => {
				const file = paperFile(args.path);
				const content = await app.vault.cachedRead(file);
				return {
					...summary(file),
					blocks: listBlocks(content).map((b) => (b.kind === "callout" ? `[!${b.name}]` : b.name)),
					properties: app.metadataCache.getFileCache(file)?.frontmatter ?? {},
					content: content.slice(getFrontMatterInfo(content).contentStart).slice(0, 60000),
				};
			},
		},
		{
			name: "get_paper_fulltext",
			description: "Text of the PDF linked from a paper note (for reading or summarizing the paper).",
			inputSchema: {
				type: "object",
				properties: { path: { type: "string" }, max_chars: { type: "number", default: 100000 } },
				required: ["path"],
			},
			run: async (args) => {
				const paper = readPaper(app, paperFile(args.path), settings());
				const pdf = resolvePdf(app, paper);
				if (!pdf) throw new Error("This paper has no linked PDF.");
				const max = typeof args.max_chars === "number" ? args.max_chars : 100000;
				return extractPdfText(app, pdf, max);
			},
		},
		{
			name: "list_tags",
			description: "All tags used on paper notes with the number of papers per tag. Use it to reuse existing tags.",
			inputSchema: { type: "object", properties: {} },
			run: async () => {
				const counts = new Map<string, number>();
				for (const f of papers()) {
					for (const t of visibleTags(readPaper(app, f, settings()), settings())) counts.set(t, (counts.get(t) ?? 0) + 1);
				}
				return [...counts].sort((a, b) => b[1] - a[1]).map(([tag, count]) => ({ tag, count }));
			},
		},
		{
			name: "list_collections",
			description: "Collections (folders with paper notes) and the number of papers in each.",
			inputSchema: { type: "object", properties: {} },
			run: async () =>
				listCollections(app, settings()).map((path) => ({
					path,
					name: collectionName(path),
					papers: papers().filter((f) => collectionOf(f, settings()) === path).length,
				})),
		},
		{
			name: "list_statuses",
			description: "The reading statuses configured in the plugin, in their order.",
			inputSchema: { type: "object", properties: {} },
			run: async () => settings().statuses.map((s) => s.name),
		},
		{
			name: "update_paper",
			description:
				"Change properties of a paper note: status, rating (0-5), tags (add/remove/replace; without '#'), or any other property.",
			inputSchema: {
				type: "object",
				properties: {
					path: { type: "string" },
					status: { type: "string" },
					rating: { type: "number" },
					add_tags: { type: "array", items: { type: "string" } },
					remove_tags: { type: "array", items: { type: "string" } },
					set_tags: { type: "array", items: { type: "string" }, description: "Replaces all tags except the paper tag." },
					properties: { type: "object", description: "Other properties to set, e.g. {\"method\": \"…\"}." },
				},
				required: ["path"],
			},
			run: async (args) => {
				const file = paperFile(args.path);
				if (typeof args.status === "string") await setStatus(app, settings(), file, args.status);
				if (typeof args.rating === "number") await setRating(app, settings(), file, Math.max(0, Math.min(5, Math.round(args.rating))));
				const add = strList(args.add_tags).map(normalizeTag);
				const remove = new Set(strList(args.remove_tags).map((t) => normalizeTag(t).toLowerCase()));
				const set = Array.isArray(args.set_tags) ? strList(args.set_tags).map(normalizeTag) : null;
				const props = args.properties && typeof args.properties === "object" ? (args.properties as Record<string, unknown>) : {};
				if (add.length || remove.size || set || Object.keys(props).length) {
					await editFrontmatter(app, file, (fm: Record<string, unknown>) => {
						const key = writeKey(fm, settings().properties.tags);
						const current = (Array.isArray(fm[key]) ? (fm[key] as unknown[]).map(toText) : fm[key] ? [toText(fm[key])] : []).map(normalizeTag);
						const paperTag = normalizeTag(settings().paperTag);
						let tags = set ? [paperTag, ...set] : current;
						tags = [...tags, ...add].filter((t) => !remove.has(t.toLowerCase()) || t === paperTag);
						fm[key] = [...new Set(tags)];
						for (const [k, v] of Object.entries(props)) fm[k] = v;
					});
				}
				return summary(file);
			},
		},
		{
			name: "get_block",
			description:
				"Read one block of a paper note: a callout by type (e.g. 'summary' for > [!summary]) or a section by heading text (e.g. 'Methodology').",
			inputSchema: { type: "object", properties: { path: { type: "string" }, block: { type: "string" } }, required: ["path", "block"] },
			run: async (args) => {
				const content = await app.vault.cachedRead(paperFile(args.path));
				const block = findBlock(content, str(args.block));
				if (!block) throw new Error(`No block "${str(args.block)}" in this note. Blocks: ${listBlocks(content).map((b) => b.name).join(", ") || "none"}.`);
				return { block: block.name, kind: block.kind, text: blockText(content, block) };
			},
		},
		{
			name: "set_block",
			description:
				"Replace the text of a block in a paper note, or add it if missing (a callout like 'summary' is added at the top, a heading section at the end). Give the text without the callout '> ' prefixes or the heading line.",
			inputSchema: {
				type: "object",
				properties: {
					path: { type: "string" },
					block: { type: "string", description: "e.g. 'summary' or 'Limitations'" },
					text: { type: "string" },
					kind: { type: "string", enum: ["callout", "heading"], description: "Only used when the block is created." },
				},
				required: ["path", "block", "text"],
			},
			run: async (args) => {
				const file = paperFile(args.path);
				const kind = args.kind === "callout" || args.kind === "heading" ? args.kind : undefined;
				await app.vault.process(file, (data) => setBlock(data, str(args.block), str(args.text), kind));
				return { ok: true, path: file.path, block: str(args.block) };
			},
		},
		{
			name: "write_paper_content",
			description: "Write markdown into a paper note: append it, or replace the whole content below the properties.",
			inputSchema: {
				type: "object",
				properties: {
					path: { type: "string" },
					markdown: { type: "string" },
					mode: { type: "string", enum: ["append", "replace"], default: "append" },
				},
				required: ["path", "markdown"],
			},
			run: async (args) => {
				const file = paperFile(args.path);
				const markdown = str(args.markdown).trim();
				await app.vault.process(file, (data) =>
					args.mode === "replace"
						? `${data.slice(0, getFrontMatterInfo(data).contentStart)}${markdown}\n`
						: `${data.trimEnd()}\n\n${markdown}\n`,
				);
				return { ok: true, path: file.path };
			},
		},
		{
			name: "import_papers",
			description:
				"Import papers into the vault: looks them up (arXiv, ACL Anthology, OpenReview, DOI/OpenAlex/Crossref), creates paper notes and downloads open PDFs. Papers already in the vault are not imported again. Returns each input with its note path.",
			inputSchema: {
				type: "object",
				properties: {
					text: { type: "string", description: "Links/ids, titles (one per line) or reference-list entries (one per line)." },
					mode: { type: "string", enum: ["ids", "titles", "references"], default: "ids" },
					collection: { type: "string", description: "Folder for new notes; defaults to the import setting or the first collection." },
					accept_uncertain: { type: "boolean", default: false, description: "Also import title matches below 85% similarity." },
				},
				required: ["text"],
			},
			run: async (args) => {
				applyApiKeys(app, settings());
				const text = str(args.text);
				const index = new LibraryIndex(app, settings());
				const none = () => undefined;
				const mode = str(args.mode) || "ids";
				const candidates =
					mode === "titles"
						? await resolveTitles(extractTitles(text), index, none)
						: mode === "references"
							? await resolveCitations(extractCitationLines(text), index, none)
							: await resolveReferences(extractReferences(text), index, none);
				const folder = settings().import.noteFolder && !str(args.collection) ? settings().import.noteFolder : paperFolderOf(app, str(args.collection) || listCollections(app, settings())[0] || "Papers", settings());
				const writer = new PaperWriter(app, settings());
				const results = [];
				for (const c of candidates) {
					if (c.existing) {
						results.push({ input: c.input, status: "already in vault", path: c.existing.path });
					} else if (c.meta && (c.state === "new" || (c.state === "uncertain" && args.accept_uncertain === true))) {
						try {
							const r = await writer.write(
								c.meta,
								{ noteFolder: folder, pdfFolder: settings().import.pdfFolder, downloadPdf: settings().import.downloadPdf },
								() => undefined,
							);
							results.push({ input: c.input, status: r.created ? "imported" : "exists", path: r.file.path, note: r.message });
						} catch (e) {
							results.push({ input: c.input, status: "failed", error: e instanceof Error ? e.message : String(e) });
						}
					} else {
						results.push({ input: c.input, status: c.state, title: c.meta?.title, message: c.message });
					}
				}
				return results;
			},
		},
	];
}
