/**
 * Feature 5: inserting links to papers.
 *
 * - Paper search: typing the trigger (default "@@") opens a search over all papers (title,
 *   authors, year, aliases) that inserts [[note|Author et al. (year)]].
 * - Citation search: typing "[@" inserts a Pandoc citation [@citekey] (key of the paper's BibTeX).
 * - Aliases of a paper (e.g. "PASTEL") appear as extra entries that insert [[note|PASTEL]].
 * Obsidian's own [[ links are left untouched.
 */
import {
	App,
	Notice,
	Editor,
	EditorPosition,
	EditorSuggest,
	EditorSuggestContext,
	EditorSuggestTriggerInfo,
	TFile,
	SuggestModal,
	prepareFuzzySearch,
} from "obsidian";
import type { LinkFormat } from "../../core/settings";
import { isPaper, readPaper, shortcut, type Paper } from "../../core/paper";
import type PaperManagerPlugin from "../../main";
import { editFrontmatter } from "../../core/frontmatter";
import { citekeyForFile } from "../bibtex/library";

interface Item {
	paper: Paper;
	/** Display text inserted after the |. */
	label: string;
	/** The entry stands for one of the paper's aliases. */
	alias?: boolean;
	score: number;
}

class PaperSuggest extends EditorSuggest<Item> {
	constructor(
		private plugin: PaperManagerPlugin,
		private mode: "link" | "cite",
	) {
		super(plugin.app);
		this.limit = 40;
		if (mode === "link") {
			this.scope.register(["Shift"], "Enter", (evt) => {
				evt.preventDefault();
				this.chooseFormat();
				return false;
			});
		}
		this.setInstructions([
			{ command: "↵", purpose: mode === "link" ? "insert link" : "insert [@citekey]" },
			...(mode === "link" ? [{ command: "shift ↵", purpose: "choose how to insert" }] : []),
			{ command: "esc", purpose: "dismiss" },
		]);
	}

	/** Note: must not be called `trigger` — EditorSuggest has an internal trigger() method. */
	private get triggerText(): string {
		const links = this.plugin.settings.links;
		return this.mode === "link" ? links.trigger : links.citeTrigger;
	}

	onTrigger(cursor: EditorPosition, editor: Editor): EditorSuggestTriggerInfo | null {
		const trigger = this.triggerText;
		if (!trigger) return null;
		const before = editor.getLine(cursor.line).slice(0, cursor.ch);
		const start = before.lastIndexOf(trigger);
		if (start < 0) return null;
		const query = before.slice(start + trigger.length);
		if (query.length > 80 || /[\]]/.test(query)) return null;
		return { start: { line: cursor.line, ch: start }, end: cursor, query };
	}

	private aliasesOf(paper: Paper): string[] {
		const raw = this.plugin.app.metadataCache.getFileCache(paper.file)?.frontmatter?.aliases as unknown;
		const list = Array.isArray(raw) ? raw.map(String) : typeof raw === "string" ? [raw] : [];
		const short = shortcut(paper);
		return [...new Set(list.map((a) => a.trim()).filter((a) => a && a !== short))];
	}

	/**
	 * One entry per paper (display text "Author et al. (year)") plus, in link mode, one entry per alias
	 * (display text = the alias, e.g. "PASTEL"). Aliases that match the query rank first.
	 */
	getSuggestions(context: EditorSuggestContext): Item[] {
		const { app } = this.plugin;
		const papers = app.vault
			.getMarkdownFiles()
			.filter((f) => isPaper(app, f, this.plugin.settings))
			.map((f) => readPaper(app, f, this.plugin.settings));
		const query = context.query.trim();
		const withAliases = (paper: Paper, score: number, aliasScore: (a: string) => number | null): Item[] => {
			const items: Item[] = [{ paper, label: shortcut(paper), score }];
			if (this.mode === "link") {
				for (const alias of this.aliasesOf(paper)) {
					const s = aliasScore(alias);
					items.push({ paper, label: alias, alias: true, score: s === null ? score - 0.01 : s + 1 });
				}
			}
			return items;
		};
		if (!query) {
			return papers
				.sort((a, b) => b.file.stat.mtime - a.file.stat.mtime)
				.slice(0, this.limit)
				.flatMap((paper) => withAliases(paper, 0, () => null))
				.slice(0, this.limit);
		}
		const search = prepareFuzzySearch(query);
		const items: Item[] = [];
		for (const paper of papers) {
			const aliases = this.aliasesOf(paper);
			const haystack = [paper.title, paper.authors.join(" "), paper.year, aliases.join(" "), paper.file.basename].join(" ");
			const match = search(haystack);
			if (match) items.push(...withAliases(paper, match.score, (a) => search(a)?.score ?? null));
		}
		return items.sort((a, b) => b.score - a.score).slice(0, this.limit);
	}

	renderSuggestion(item: Item, el: HTMLElement): void {
		el.addClass("pm-suggest-paper");
		if (item.alias) {
			el.createDiv({ cls: "pm-suggest-title", text: item.label });
			el.createDiv({ cls: "pm-suggest-sub", text: `alias of: ${item.paper.title}` });
			return;
		}
		el.createDiv({ cls: "pm-suggest-title", text: item.paper.title });
		const sub = [item.label, item.paper.status, item.paper.file.parent?.isRoot() ? "" : item.paper.file.parent?.name]
			.filter(Boolean)
			.join(" · ");
		el.createDiv({ cls: "pm-suggest-sub", text: sub });
	}
	selectSuggestion(item: Item): void {
		const context = this.context;
		if (!context) return;
		if (this.mode === "cite") {
			this.cite(context, item.paper.file);
			return;
		}
		// Alias entries insert the alias; paper entries use the default format from the settings.
		const display = item.alias ? item.label : displayText(item.paper, this.plugin.settings.links.insertAs, this.aliasesOf(item.paper));
		this.insert(context, this.link(item.paper, display, context.file?.path ?? ""));
	}

	private cite(context: EditorSuggestContext, file: TFile): void {
		const { app, settings } = this.plugin;
		try {
			const key = citekeyForFile(app, settings, file);
			this.insert(context, `[@${key}]`);
			if (app.metadataCache.getFileCache(file)?.frontmatter?.citekey) return;
			const message = createFragment();
			message.createSpan({ text: `Keep ${key} stable when papers move? ` });
			message.createEl("button", { text: "Pin citekey" }).addEventListener("click", () => {
				void editFrontmatter(app, file, (fm) => {
					if (fm.citekey || citekeyForFile(app, settings, file) !== key) throw new Error("The citekey changed. Check the citation.");
					fm.citekey = key;
				}).catch((e) => new Notice(String(e)));
			});
			new Notice(message, 10000);
		} catch (e) {
			new Notice(String(e));
		}
	}

	private link(paper: Paper, display: string, sourcePath: string): string {
		return this.plugin.app.fileManager.generateMarkdownLink(paper.file, sourcePath, undefined, display || undefined);
	}

	private insert(context: EditorSuggestContext, text: string): void {
		const { editor, start } = context;
		let end = context.end;
		// "[@" usually gets an auto-closed "]" behind the cursor; swallow it.
		if (this.mode === "cite" && editor.getRange(end, { line: end.line, ch: end.ch + 1 }) === "]") {
			end = { line: end.line, ch: end.ch + 1 };
		}
		editor.replaceRange(text, start, end);
		editor.setCursor({ line: start.line, ch: start.ch + text.length });
		this.close();
	}

	/** Shift+Enter: choose how the selected paper is inserted. */
	chooseFormat(): void {
		const internal = this as unknown as { suggestions?: { values?: Item[]; selectedItem?: number } };
		const item = internal.suggestions?.values?.[internal.suggestions.selectedItem ?? 0];
		const context = this.context;
		if (!item || !context) return;
		const paper = item.paper;
		const options: { label: string; text: string }[] = [
			{ label: `Author et al. (year) — ${shortcut(paper)}`, text: this.link(paper, shortcut(paper), context.file?.path ?? "") },
			{ label: `Title — ${paper.title}`, text: this.link(paper, paper.title, context.file?.path ?? "") },
			{ label: `Title (year)`, text: this.link(paper, displayText(paper, "title-year", []), context.file?.path ?? "") },
			...this.aliasesOf(paper).map((a) => ({ label: `Alias — ${a}`, text: this.link(paper, a, context.file?.path ?? "") })),
			{ label: "Link without display text", text: this.link(paper, "", context.file?.path ?? "") },
			{ label: "Pandoc citation [@citekey]", text: "" },
		];
		const saved = { ...context };
		this.close();
		new FormatModal(this.plugin.app, options, (choice) => choice.text ? this.insert(saved, choice.text) : this.cite(saved, paper.file)).open();
	}
}

/** Display text of a paper link in the given format. */
function displayText(paper: Paper, format: LinkFormat, aliases: string[]): string {
	switch (format) {
		case "title":
			return paper.title;
		case "title-year":
			return paper.year ? `${paper.title} (${paper.year})` : paper.title;
		case "alias":
			return aliases[0] ?? shortcut(paper);
		case "plain":
			return "";
		default:
			return shortcut(paper);
	}
}

class FormatModal extends SuggestModal<{ label: string; text: string }> {
	constructor(
		app: App,
		private options: { label: string; text: string }[],
		private onPick: (o: { label: string; text: string }) => void,
	) {
		super(app);
		this.setPlaceholder("Insert the paper as…");
	}
	getSuggestions(query: string) {
		const q = query.toLowerCase();
		return this.options.filter((o) => o.label.toLowerCase().includes(q));
	}
	renderSuggestion(o: { label: string; text: string }, el: HTMLElement): void {
		el.createDiv({ text: o.label });
		el.createDiv({ cls: "pm-suggest-sub", text: o.text });
	}
	onChooseSuggestion(o: { label: string; text: string }): void {
		this.onPick(o);
	}
}
export function registerLinkSuggest(plugin: PaperManagerPlugin): void {
	plugin.registerEditorSuggest(new PaperSuggest(plugin, "link"));
	plugin.registerEditorSuggest(new PaperSuggest(plugin, "cite"));
}
