/**
 * "Papers in this note" panel (right sidebar): the papers the active note links to, in order of
 * appearance, for quick navigation. For a paper note it also lists the notes that link to it.
 * Papers linked in the text selected in the editor are highlighted and can be selected in the table.
 */
import { ItemView, Keymap, TFile, WorkspaceLeaf, debounce, getLinkpath, setIcon, setTooltip } from "obsidian";
import { openPaper, openSideBySide } from "../../core/actions";
import { isPaper, readPaper, resolvePdf, shortcut } from "../../core/paper";
import { keyboardButton, renderStatusPill } from "../../core/ui";
import type PaperManagerPlugin from "../../main";

export const LINKED_VIEW = "paper-manager-linked";

export class LinkedPapersView extends ItemView {
	private file: TFile | null = null;
	private papers: TFile[] = [];
	/** Rows of the linked papers, by path. */
	private rows = new Map<string, HTMLElement>();
	/** Papers linked in the editor selection. */
	private highlighted: TFile[] = [];
	private selectButton: HTMLButtonElement | null = null;

	constructor(
		leaf: WorkspaceLeaf,
		private plugin: PaperManagerPlugin,
	) {
		super(leaf);
	}

	getViewType(): string {
		return LINKED_VIEW;
	}
	getDisplayText(): string {
		return "Papers in this note";
	}
	getIcon(): string {
		return "book-open";
	}

	async onOpen(): Promise<void> {
		this.contentEl.addClass("pm-panel");
		const refresh = debounce(() => this.render(), 200, true);
		this.registerEvent(
			this.app.workspace.on("file-open", (file) => {
				if (file && file.extension === "md" && file !== this.file) {
					this.highlighted = [];
					this.file = file;
					this.render();
				}
			}),
		);
		this.registerEvent(this.app.metadataCache.on("changed", (file) => (file === this.file || isPaper(this.app, file, this.plugin.settings)) && refresh()));
		this.registerEvent(this.plugin.events.on("settings-changed", refresh));
		this.registerEvent(
			this.plugin.events.on("editor-selection", (path: unknown, text: unknown) => {
				if (path === this.file?.path) this.highlight(String(text));
			}),
		);
		this.file = this.app.workspace.getActiveFile();
		this.render();
	}

	private linkedPapers(file: TFile): TFile[] {
		const cache = this.app.metadataCache.getFileCache(file);
		const refs = [...(cache?.links ?? []), ...(cache?.embeds ?? []), ...(cache?.frontmatterLinks ?? [])];
		refs.sort((a, b) => ("position" in a && "position" in b ? a.position.start.offset - b.position.start.offset : 0));
		const seen = new Set<string>();
		const out: TFile[] = [];
		for (const ref of refs) {
			const dest = this.app.metadataCache.getFirstLinkpathDest(getLinkpath(ref.link), file.path);
			if (!dest || dest === file || seen.has(dest.path) || !isPaper(this.app, dest, this.plugin.settings)) continue;
			seen.add(dest.path);
			out.push(dest);
		}
		return out;
	}

	private render(): void {
		const el = this.contentEl;
		el.empty();
		const file = this.file;
		if (!file) {
			el.createDiv({ cls: "pm-panel-caption", text: "Open a note to see the papers it links to." });
			return;
		}
		const papers = this.linkedPapers(file);
		this.papers = papers;
		this.highlighted = this.highlighted.filter((f) => papers.includes(f));
		this.rows.clear();
		this.selectButton = null;
		el.createDiv({ cls: "pm-panel-caption", text: `${papers.length} paper${papers.length === 1 ? "" : "s"} linked in “${file.basename}”` });
		for (const p of papers) this.row(el, p);
		if (isPaper(this.app, file, this.plugin.settings)) {
			const backlinks = Object.entries(this.app.metadataCache.resolvedLinks)
				.filter(([source, targets]) => source !== file.path && targets[file.path])
				.map(([source]) => this.app.vault.getAbstractFileByPath(source))
				.filter((f): f is TFile => f instanceof TFile);
			el.createDiv({ cls: "pm-panel-caption pm-panel-section", text: `Linked from ${backlinks.length} note${backlinks.length === 1 ? "" : "s"}` });
			for (const source of backlinks) {
				const row = el.createDiv("pm-panel-paper");
				row.createDiv({ cls: "pm-panel-paper-title", text: isPaper(this.app, source, this.plugin.settings) ? readPaper(this.app, source, this.plugin.settings).title : source.basename });
				row.createDiv({ cls: "pm-panel-paper-sub", text: source.parent?.path ?? "" });
				keyboardButton(row);
				row.addEventListener("click", (evt) => void this.app.workspace.getLeaf(Keymap.isModEvent(evt)).openFile(source));
			}
		}
		// Actions at the bottom of the panel.
		if (papers.length > 0) {
			const actions = el.createDiv("pm-panel-actions pm-panel-actions-bottom");
			const button = (icon: string, label: string, run: () => void) => {
				const b = actions.createEl("button");
				setIcon(b.createSpan(), icon);
				b.createSpan({ text: label });
				b.addEventListener("click", () => b.getAttr("aria-disabled") !== "true" && run());
				return b;
			};
			const all = button("list-checks", papers.length === 1 ? "Select in table" : `Select all ${papers.length} in table`, () => void this.plugin.selectInTable(papers));
			setTooltip(all, "Opens the paper table and selects these papers");
			this.selectButton = button("text-select", "", () => void this.plugin.selectInTable(this.highlighted));
			setTooltip(button("file-output", "Export…", () => this.plugin.runExport(papers)), "Export these papers with a template");
		}
		this.applyHighlight();
	}

	/** Highlights the linked papers whose link is in the selected text. */
	private highlight(text: string): void {
		const file = this.file;
		const found = new Set<string>();
		if (file && text) {
			const targets = [
				...[...text.matchAll(/\[\[([^\]|#^]+)/g)].map((m) => m[1]),
				...[...text.matchAll(/\]\((?:<([^>]+)>|([^)\s]+))\)/g)].map((m) => {
					const raw = m[1] ?? m[2] ?? "";
					try {
						return decodeURI(raw);
					} catch {
						return raw;
					}
				}),
			];
			for (const t of targets) {
				const dest = this.app.metadataCache.getFirstLinkpathDest(getLinkpath(t.trim()), file.path);
				if (dest) found.add(dest.path);
			}
		}
		this.highlighted = this.papers.filter((p) => found.has(p.path));
		this.applyHighlight();
	}

	private applyHighlight(): void {
		const on = new Set(this.highlighted.map((p) => p.path));
		for (const [path, row] of this.rows) row.toggleClass("is-highlighted", on.has(path));
		const b = this.selectButton;
		if (!b) return;
		const n = this.highlighted.length;
		b.lastElementChild?.setText(n ? `Select ${n} highlighted in table` : "Select highlighted in table");
		b.setAttr("aria-disabled", n ? "false" : "true");
		b.toggleClass("is-disabled", !n);
		setTooltip(
			b,
			n
				? `Selects the ${n} paper${n === 1 ? "" : "s"} linked in the selected text`
				: "Select text with paper links in the note to highlight papers here",
		);
	}

	private row(parent: HTMLElement, file: TFile): void {
		const paper = readPaper(this.app, file, this.plugin.settings);
		const row = parent.createDiv("pm-panel-paper");
		this.rows.set(file.path, row);
		const head = row.createDiv("pm-panel-paper-head");
		head.createDiv({ cls: "pm-panel-paper-title", text: paper.title });
		if (resolvePdf(this.app, paper)) {
			const pdf = head.createSpan({ cls: "clickable-icon pm-panel-pdf" });
			setIcon(pdf, "columns-2");
			setTooltip(pdf, "Open PDF and note side by side");
			keyboardButton(pdf);
			pdf.addEventListener("click", (evt) => {
				evt.stopPropagation();
				void openSideBySide(this.app, paper);
			});
		}
		const sub = row.createDiv("pm-panel-paper-sub");
		if (paper.status && this.plugin.settings.panelStatus) renderStatusPill(sub, paper.status, this.plugin.settings);
		sub.createSpan({ text: shortcut(paper) });
		keyboardButton(row);
		row.addEventListener("click", (evt) => openPaper(this.app, this.plugin.settings, file, Keymap.isModEvent(evt)));
		row.addEventListener("mouseover", (evt) =>
			this.app.workspace.trigger("hover-link", { event: evt, source: LINKED_VIEW, hoverParent: this, targetEl: row, linktext: file.path }),
		);
	}
}
