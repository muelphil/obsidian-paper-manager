/**
 * "Paper collections" panel (left sidebar): collections as an expandable list with their papers,
 * drag & drop between collections, and a search field (keyword, or semantic when an embedding model
 * is configured).
 */
import { ItemView, Keymap, Menu, Notice, TFile, WorkspaceLeaf, debounce, setIcon, setTooltip } from "obsidian";
import { addSearchClear, keyboardButton } from "../../core/ui";
import { openPaper } from "../../core/actions";
import { PAPER_DRAG_TYPE, collectionName, collectionOf, listCollections, moveToCollection, openFolderPrompt } from "../../core/collections";
import { isPaper, readPaper, shortcut, visibleTags, type Paper } from "../../core/paper";
import type PaperManagerPlugin from "../../main";

export const COLLECTIONS_VIEW = "paper-manager-collections";

export class CollectionsView extends ItemView {
	private query = "";
	private revision = 0;
	private semantic = false;
	private semanticHits: Paper[] | null = null;
	private expanded = new Set<string>();
	private listEl!: HTMLElement;
	private inputEl!: HTMLInputElement;

	constructor(
		leaf: WorkspaceLeaf,
		private plugin: PaperManagerPlugin,
	) {
		super(leaf);
	}

	getViewType(): string {
		return COLLECTIONS_VIEW;
	}
	getDisplayText(): string {
		return "Paper collections";
	}
	getIcon(): string {
		return "library";
	}

	async onOpen(): Promise<void> {
		const root = this.contentEl;
		root.empty();
		root.addClass("pm-panel");
		const top = root.createDiv("pm-panel-top");
		const search = top.createDiv("pm-search");
		setIcon(search.createSpan("pm-search-icon"), "search");
		this.inputEl = search.createEl("input", { type: "search", cls: "pm-search-input" });
		const modeBtn = search.createSpan({ cls: "pm-search-mode clickable-icon" });
		const applyMode = () => {
			const available = this.plugin.embeddings.configured;
			modeBtn.toggle(available);
			if (!available) {
				this.semantic = false;
				this.semanticHits = null;
				this.revision++;
			}
			modeBtn.toggleClass("is-active", this.semantic);
			setIcon(modeBtn, this.semantic ? "sparkles" : "text-search");
			setTooltip(modeBtn, this.semantic ? "Semantic search (Enter). Click for keyword search." : "Keyword search. Click for semantic search.");
			this.inputEl.placeholder = this.semantic ? "Search by meaning, press Enter…" : "Search papers…";
		};
		modeBtn.addEventListener("click", () => {
			this.revision++;
			this.semantic = !this.semantic;
			this.semanticHits = null;
			applyMode();
			this.render();
		});
		addSearchClear(search, this.inputEl);
		this.inputEl.addEventListener("input", () => {
			this.query = this.inputEl.value;
			this.revision++;
			this.semanticHits = null;
			this.render();
		});
		this.inputEl.addEventListener("keydown", (evt) => void (async () => {
			if (evt.key !== "Enter" || !this.semantic || !this.query.trim()) return;
			const revision = ++this.revision;
			try {
				const hits = await this.plugin.embeddings.search(this.query.trim(), 30);
				if (this.revision !== revision || !this.inputEl.isConnected) return;
				this.semanticHits = hits.map((h) => readPaper(this.app, h.file, this.plugin.settings));
				this.render();
			} catch (e) {
				if (this.revision === revision) new Notice(`Semantic search failed: ${e instanceof Error ? e.message : String(e)}`);
			}
		})());
		const add = top.createSpan({ cls: "clickable-icon pm-panel-add" });
		keyboardButton(add);
		setIcon(add, "folder-plus");
		setTooltip(add, "Add a collection folder");
		add.addEventListener("click", () =>
			openFolderPrompt(this.app, "Add collection folder", async (path) => {
				if (!this.plugin.settings.pinnedCollections.includes(path)) this.plugin.settings.pinnedCollections.push(path);
				this.expanded.add(path);
				await this.plugin.saveSettings();
			}),
		);
		applyMode();
		this.listEl = root.createDiv("pm-panel-list");
		root.createDiv({ cls: "pm-panel-hint", text: "Drag papers onto a collection to move them — from this panel or by their title in the Paper Manager++ table. Drag a paper into a note to link it." });

		const refresh = debounce(() => this.render(), 300, true);
		this.registerEvent(this.app.metadataCache.on("changed", refresh));
		this.registerEvent(this.app.vault.on("rename", refresh));
		this.registerEvent(this.app.vault.on("delete", refresh));
		this.registerEvent(this.app.vault.on("create", refresh));
		this.registerEvent(this.plugin.events.on("settings-changed", () => {
			applyMode();
			refresh();
		}));
		this.render();
	}

	private papers(): Paper[] {
		return this.app.vault
			.getMarkdownFiles()
			.filter((f) => isPaper(this.app, f, this.plugin.settings))
			.map((f) => readPaper(this.app, f, this.plugin.settings));
	}

	private render(): void {
		const el = this.listEl;
		if (!el) return;
		el.empty();
		const all = this.papers();
		const q = this.query.trim().toLowerCase();
		// While searching, collections stay listed; they only show (and count) the matching papers.
		let matches: Paper[] | null = null;
		if (this.semanticHits) matches = this.semanticHits;
		else if (q && !this.semantic) {
			const words = q.split(/\s+/);
			matches = all.filter((p) => {
				const hay = `${p.title} ${p.authors.join(" ")} ${p.year} ${visibleTags(p, this.plugin.settings).join(" ")}`.toLowerCase();
				return words.every((w) => hay.includes(w));
			});
		}
		if (matches) {
			el.createDiv({
				cls: "pm-panel-caption",
				text: `${matches.length} paper${matches.length === 1 ? "" : "s"} match${this.semanticHits ? " (by relevance)" : ""}`,
			});
		}
		const rank = new Map((matches ?? []).map((p, i) => [p.file.path, i]));
		const paths = listCollections(this.app, this.plugin.settings);
		for (const path of paths) {
			const members = (matches ?? all)
				.filter((p) => collectionOf(p.file, this.plugin.settings) === path)
				.sort((a, b) => (matches ? (rank.get(a.file.path) ?? 0) - (rank.get(b.file.path) ?? 0) : a.title.localeCompare(b.title)));
			const open = matches ? members.length > 0 && !this.expanded.has("!" + path) : this.expanded.has(path);
			const header = el.createDiv("pm-panel-collection");
			setIcon(header.createSpan("pm-panel-chevron"), open ? "chevron-down" : "chevron-right");
			setIcon(header.createSpan("pm-panel-folder"), "folder");
			header.createSpan({ cls: "pm-panel-name", text: collectionName(path, paths) });
			header.createSpan({ cls: "pm-panel-count", text: String(members.length) });
			keyboardButton(header);
			header.setAttr("aria-expanded", String(open));
			header.addEventListener("click", () => {
				// During a search, collections with matches start expanded; "!path" remembers a manual collapse.
				const key = matches ? "!" + path : path;
				if (this.expanded.has(key)) this.expanded.delete(key);
				else this.expanded.add(key);
				this.render();
			});
			header.addEventListener("dragover", (evt) => {
				if (!evt.dataTransfer?.types.includes(PAPER_DRAG_TYPE)) return;
				evt.preventDefault();
				evt.dataTransfer.dropEffect = "move";
				header.addClass("is-drop-target");
			});
			header.addEventListener("dragleave", () => header.removeClass("is-drop-target"));
			header.addEventListener("drop", (evt) => {
				header.removeClass("is-drop-target");
				const raw = evt.dataTransfer?.getData(PAPER_DRAG_TYPE);
				if (!raw) return;
				evt.preventDefault();
				const files = (JSON.parse(raw) as string[])
					.map((p) => this.app.vault.getAbstractFileByPath(p))
					.filter((f): f is TFile => f instanceof TFile);
				void moveToCollection(this.app, files, path, this.plugin.settings);
			});
			header.addEventListener("contextmenu", (evt) => {
				evt.preventDefault();
				const pinned = this.plugin.settings.pinnedCollections.includes(path);
				const menu = new Menu();
				menu.addItem((i) =>
					i
						.setTitle(pinned ? "Unpin collection" : "Pin collection (keep when empty)")
						.setIcon(pinned ? "pin-off" : "pin")
						.onClick(async () => {
							if (pinned) this.plugin.settings.pinnedCollections.remove(path);
							else this.plugin.settings.pinnedCollections.push(path);
							await this.plugin.saveSettings();
						}),
				);
				menu.addItem((i) =>
					i
						.setTitle("Export all papers…")
						.setIcon("file-output")
						.onClick(() => this.plugin.runExport(members.map((p) => p.file))),
				);
				menu.showAtMouseEvent(evt);
			});
			if (open || (!matches && this.expanded.has(path))) {
				const children = el.createDiv("pm-panel-children");
				for (const p of members) this.paperRow(children, p, false);
				if (members.length === 0) children.createDiv({ cls: "pm-panel-caption", text: "Empty — drop papers here." });
			}
		}
	}

	private paperRow(parent: HTMLElement, paper: Paper, withCollection: boolean): void {
		const row = parent.createDiv("pm-panel-paper");
		row.createDiv({ cls: "pm-panel-paper-title", text: paper.title });
		const sub = [shortcut(paper), this.plugin.settings.panelStatus ? paper.status : "", withCollection ? collectionName(collectionOf(paper.file, this.plugin.settings)) : ""].filter(Boolean).join(" · ");
		row.createDiv({ cls: "pm-panel-paper-sub", text: sub });
		keyboardButton(row);
		row.addEventListener("click", (evt) => openPaper(this.app, this.plugin.settings, paper.file, Keymap.isModEvent(evt)));
		row.draggable = true;
		row.addEventListener("dragstart", (evt) => {
			if (!evt.dataTransfer) return;
			evt.dataTransfer.setData(PAPER_DRAG_TYPE, JSON.stringify([paper.file.path]));
			evt.dataTransfer.setData("text/plain", this.app.fileManager.generateMarkdownLink(paper.file, "", undefined, shortcut(paper) || undefined));
			evt.dataTransfer.effectAllowed = "copyMove";
		});
		row.addEventListener("mouseover", (evt) =>
			this.app.workspace.trigger("hover-link", { event: evt, source: COLLECTIONS_VIEW, hoverParent: this, targetEl: row, linktext: paper.file.path }),
		);
	}
}
