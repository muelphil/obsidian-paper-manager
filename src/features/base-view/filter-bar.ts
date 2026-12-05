/**
 * The custom bar above the paper table (below the native Bases toolbar):
 * quick search, "+ Import", saved views, collection chips (drop targets) and active filter chips.
 * The bar is built once and update() only refreshes the dynamic parts, so the search field keeps focus.
 */
import { App, Menu, Modal, Notice, Setting, setIcon, setTooltip } from "obsidian";
import {
	collectionName,
	listCollections,
	openFolderPrompt,
	PAPER_DRAG_TYPE,
	showCollectionMenu,
} from "../../core/collections";
import { emptyFilter, type SavedView, type ViewFilter } from "../../core/settings";
import { addSearchClear, statusColor, tagColor } from "../../core/ui";
import type PaperManagerPlugin from "../../main";
import { isFilterActive, sameFilter } from "./view-state";

export const DRAG_TYPE = PAPER_DRAG_TYPE;
/** Up to this many collections are shown as clickable chips; more become a dropdown. */
const MAX_COLLECTION_CHIPS = 5;

export interface FilterBarHost {
	plugin: PaperManagerPlugin;
	getFilter(): ViewFilter;
	/** Replaces the filter, persists it and re-renders the table. */
	setFilter(filter: ViewFilter): void;
	/** Search changes are not persisted and must not rebuild the bar. */
	setSearch(search: string): void;
	runSemanticSearch(query: string): Promise<void>;
	clearSemanticSearch(): void;
	getCounts(): { shown: number; total: number };
	movePaths(paths: string[], folder: string): void;
}

class NameModal extends Modal {
	private value: string;
	constructor(
		app: App,
		private heading: string,
		initial: string,
		private onSubmit: (name: string) => void,
	) {
		super(app);
		this.value = initial;
	}
	onOpen(): void {
		this.setTitle(this.heading);
		const submit = () => {
			const name = this.value.trim();
			if (!name) return;
			this.close();
			this.onSubmit(name);
		};
		new Setting(this.contentEl).setName("Name").addText((text) => {
			text.setValue(this.value).onChange((v) => (this.value = v));
			text.inputEl.addEventListener("keydown", (evt) => {
				if (evt.key === "Enter") submit();
			});
			window.setTimeout(() => text.inputEl.select(), 0);
		});
		new Setting(this.contentEl).addButton((b) => b.setButtonText("Save").setCta().onClick(submit));
	}
	onClose(): void {
		this.contentEl.empty();
	}
}

export class FilterBar {
	private searchEl: HTMLInputElement;
	private syncClear: () => void = () => {};
	private semanticMode = false;
	private applyMode: () => void = () => undefined;
	private viewsEl: HTMLElement;
	private collectionsEl: HTMLElement;
	private chipsEl: HTMLElement;
	private countEl: HTMLElement;

	constructor(
		parent: HTMLElement,
		private host: FilterBarHost,
	) {
		const bar = parent.createDiv("pm-bar");

		const top = bar.createDiv("pm-bar-row");
		const search = top.createDiv("pm-search");
		setIcon(search.createSpan("pm-search-icon"), "search");
		this.searchEl = search.createEl("input", {
			type: "search",
			placeholder: "Search title, authors, tags…",
			cls: "pm-search-input",
		});
		// Keyword search filters while typing; semantic search (embedding model configured) runs on Enter.
		const modeBtn = search.createSpan({ cls: "pm-search-mode clickable-icon" });
		const applyMode = () => {
			const available = this.host.plugin.embeddings.configured;
			modeBtn.toggle(available);
			if (!available) this.semanticMode = false;
			modeBtn.toggleClass("is-active", this.semanticMode);
			setIcon(modeBtn, this.semanticMode ? "sparkles" : "text-search");
			setTooltip(modeBtn, this.semanticMode ? "Semantic search (press Enter). Click for keyword search." : "Keyword search. Click for semantic search.");
			this.searchEl.placeholder = this.semanticMode ? "Describe what you look for, then press Enter…" : "Search title, authors, tags…";
		};
		this.applyMode = applyMode;
		modeBtn.addEventListener("click", () => {
			this.semanticMode = !this.semanticMode;
			this.host.setSearch("");
			this.host.clearSemanticSearch();
			this.searchEl.value = "";
			applyMode();
			this.searchEl.focus();
		});
		this.syncClear = addSearchClear(search, this.searchEl);
		this.searchEl.addEventListener("input", () => {
			if (!this.semanticMode) this.host.setSearch(this.searchEl.value);
			else if (!this.searchEl.value.trim()) this.host.clearSemanticSearch();
		});
		this.searchEl.addEventListener("keydown", (evt) => void (async () => {
			if (evt.key !== "Enter" || !this.semanticMode || !this.searchEl.value.trim()) return;
			search.addClass("is-busy");
			try {
				await this.host.runSemanticSearch(this.searchEl.value.trim());
			} catch (e) {
				new Notice(`Semantic search failed: ${e instanceof Error ? e.message : String(e)}`);
			} finally {
				search.removeClass("is-busy");
			}
		})());
		applyMode();

		const importBtn = top.createEl("button", { cls: "pm-bar-button mod-cta" });
		setIcon(importBtn.createSpan(), "plus");
		importBtn.createSpan({ text: "Import" });
		importBtn.addEventListener("click", () =>
			this.host.plugin.runImport({ folder: this.host.getFilter().collection }),
		);

		this.addStatusButton(top);
		this.viewsEl = top.createDiv("pm-saved-views");
		this.countEl = top.createDiv("pm-count");

		// Collections and active filter chips share one row, so filtering never adds a row
		// (which would push the table down).
		const second = bar.createDiv("pm-bar-row");
		this.collectionsEl = second.createDiv("pm-collections");
		this.chipsEl = second.createDiv("pm-active-filters");
	}

	private get settings() {
		return this.host.plugin.settings;
	}

	private patch(change: Partial<ViewFilter>): void {
		this.host.setFilter({ ...this.host.getFilter(), ...change });
	}

	private addStatusButton(parent: HTMLElement): void {
		const btn = parent.createEl("button", { cls: "pm-bar-button" });
		setIcon(btn.createSpan(), "circle-dot");
		btn.createSpan({ text: "Status" });
		btn.addEventListener("click", (evt) => {
			const filter = this.host.getFilter();
			const menu = new Menu();
			const names = this.settings.statuses.map((s) => s.name);
			for (const extra of filter.statuses) if (!names.includes(extra)) names.push(extra);
			for (const name of names) {
				menu.addItem((item) =>
					item
						.setTitle(name)
						.setChecked(filter.statuses.includes(name))
						.onClick(() => this.toggleStatus(name)),
				);
			}
			menu.addItem((item) =>
				item
					.setTitle("No status")
					.setChecked(filter.statuses.includes(""))
					.onClick(() => this.toggleStatus("")),
			);
			menu.showAtMouseEvent(evt);
		});
	}

	private toggleStatus(name: string): void {
		const statuses = this.host.getFilter().statuses;
		this.patch({
			statuses: statuses.includes(name) ? statuses.filter((s) => s !== name) : [...statuses, name],
		});
	}

	/** Refreshes saved views, collections, chips and the counter from the current state. */
	update(): void {
		const filter = this.host.getFilter();
		if (!this.semanticMode && this.searchEl.value !== filter.search) {
			this.searchEl.value = filter.search;
			this.syncClear();
		}
		this.applyMode();
		this.renderSavedViews(filter);
		this.renderCollections(filter);
		this.renderChips(filter);
		this.updateCount();
	}

	updateCount(): void {
		const { shown, total } = this.host.getCounts();
		this.countEl.setText(shown === total ? `${total} papers` : `${shown} of ${total} papers`);
	}

	private renderSavedViews(filter: ViewFilter): void {
		this.viewsEl.empty();
		for (const view of this.settings.savedViews) {
			const btn = this.viewsEl.createEl("button", { cls: "pm-bar-button pm-saved-view" });
			if (sameFilter(filter, view.filter)) btn.addClass("is-active");
			setIcon(btn.createSpan(), view.icon || "bookmark");
			btn.createSpan({ text: view.name });
			setTooltip(btn, "Apply saved view (right-click for options)");
			btn.addEventListener("click", () => {
				// Clicking the active view again returns to the unfiltered table.
				const next = sameFilter(filter, view.filter) ? emptyFilter() : view.filter;
				this.host.setFilter({ ...next, tags: [...next.tags], statuses: [...next.statuses] });
			});
			btn.addEventListener("contextmenu", (evt) => {
				evt.preventDefault();
				this.savedViewMenu(view).showAtMouseEvent(evt);
			});
		}
		const save = this.viewsEl.createEl("button", { cls: "pm-bar-button pm-save-view" });
		setIcon(save.createSpan(), "bookmark-plus");
		setTooltip(save, "Save the current filter and sort as a view");
		save.addEventListener("click", () => this.saveCurrentView());
	}

	private savedViewMenu(view: SavedView): Menu {
		const menu = new Menu();
		menu.addItem((item) =>
			item
				.setTitle("Update with current filter")
				.setIcon("refresh-cw")
				.onClick(async () => {
					view.filter = structuredClone(this.host.getFilter());
					await this.host.plugin.saveSettings();
				}),
		);
		menu.addItem((item) =>
			item
				.setTitle("Rename")
				.setIcon("pencil")
				.onClick(() =>
					new NameModal(this.host.plugin.app, "Rename view", view.name, (name) => void (async () => {
						view.name = name;
						await this.host.plugin.saveSettings();
					})()).open(),
				),
		);
		menu.addItem((item) =>
			item
				.setTitle("Delete")
				.setIcon("trash")
				.onClick(async () => {
					this.settings.savedViews.remove(view);
					await this.host.plugin.saveSettings();
				}),
		);
		return menu;
	}

	private saveCurrentView(): void {
		const filter = this.host.getFilter();
		const suggestion =
			[...filter.statuses, ...filter.tags.map((t) => `#${t}`)].join(" ") ||
			(filter.collection ? collectionName(filter.collection) : "New view");
		new NameModal(this.host.plugin.app, "Save view", suggestion, (name) => void (async () => {
			this.settings.savedViews.push({
				name,
				icon: "bookmark",
				filter: structuredClone(filter),
			});
			await this.host.plugin.saveSettings();
			new Notice(`Saved view "${name}". Icon and name can be changed in the settings.`);
		})()).open();
	}

	private renderCollections(filter: ViewFilter): void {
		const el = this.collectionsEl;
		el.empty();
		const collections = listCollections(this.host.plugin.app, this.settings);
		if (filter.collection && !collections.includes(filter.collection)) {
			collections.push(filter.collection);
		}
		if (collections.length > MAX_COLLECTION_CHIPS) {
			this.renderCollectionDropdown(filter);
			this.renderCollectionExtras();
			return;
		}
		const chip = (label: string, path: string, icon: string) => {
			const c = el.createEl("button", { cls: "pm-collection" });
			if (filter.collection === path) c.addClass("is-active");
			setIcon(c.createSpan(), icon);
			c.createSpan({ text: label });
			c.addEventListener("click", () => this.patch({ collection: path }));
			return c;
		};
		chip("All", "", "library");
		for (const path of collections) {
			const c = chip(collectionName(path), path, "folder");
			c.addEventListener("dragover", (evt) => {
				if (!evt.dataTransfer?.types.includes(DRAG_TYPE)) return;
				evt.preventDefault();
				evt.dataTransfer.dropEffect = "move";
				c.addClass("is-drop-target");
			});
			c.addEventListener("dragleave", () => c.removeClass("is-drop-target"));
			c.addEventListener("drop", (evt) => {
				c.removeClass("is-drop-target");
				const raw = evt.dataTransfer?.getData(DRAG_TYPE);
				if (!raw) return;
				evt.preventDefault();
				this.host.movePaths(JSON.parse(raw) as string[], path);
			});
			c.addEventListener("contextmenu", (evt) => {
				evt.preventDefault();
				const pinned = this.settings.pinnedCollections.includes(path);
				const menu = new Menu();
				menu.addItem((item) =>
					item
						.setTitle(pinned ? "Unpin collection" : "Pin collection (keep when empty)")
						.setIcon(pinned ? "pin-off" : "pin")
						.onClick(async () => {
							if (pinned) this.settings.pinnedCollections.remove(path);
							else this.settings.pinnedCollections.push(path);
							await this.host.plugin.saveSettings();
						}),
				);
				menu.showAtMouseEvent(evt);
			});
		}
		this.renderCollectionExtras();
	}

	/** "+" to add a collection folder and an info icon explaining drag and drop. */
	private renderCollectionExtras(): void {
		const add = this.collectionsEl.createEl("button", { cls: "pm-collection pm-collection-add" });
		setIcon(add.createSpan(), "plus");
		add.setAttr("aria-label", "Add a collection folder");
		add.addEventListener("click", () => this.addCollection());
		const info = this.collectionsEl.createSpan({ cls: "pm-collection-info" });
		setIcon(info, "info");
		setTooltip(
			info,
			"Collections are folders with paper notes. Drag a paper by its title (or a whole selection) onto a collection to move it there. Right-click a collection to pin it.",
			{ delay: 0 },
		);
	}

	private addCollection(): void {
		const { plugin } = this.host;
		openFolderPrompt(plugin.app, "Add collection folder", async (path) => {
			if (!plugin.settings.pinnedCollections.includes(path)) plugin.settings.pinnedCollections.push(path);
			await plugin.saveSettings();
			this.patch({ collection: path });
		});
	}

	/** With many collections the chips are replaced by one dropdown button (also a drop target). */
	private renderCollectionDropdown(filter: ViewFilter): void {
		const { app } = this.host.plugin;
		const btn = this.collectionsEl.createEl("button", { cls: "pm-collection pm-collection-dropdown" });
		if (filter.collection) btn.addClass("is-active");
		setIcon(btn.createSpan(), filter.collection ? "folder" : "library");
		btn.createSpan({ text: filter.collection ? collectionName(filter.collection) : "All collections" });
		setIcon(btn.createSpan(), "chevron-down");
		btn.addEventListener("click", (evt) => {
			const menu = new Menu();
			menu.addItem((item) =>
				item
					.setTitle("All collections")
					.setIcon("library")
					.setChecked(!filter.collection)
					.onClick(() => this.patch({ collection: "" })),
			);
			menu.addSeparator();
			for (const path of listCollections(app, this.settings)) {
				menu.addItem((item) =>
					item
						.setTitle(collectionName(path))
						.setIcon("folder")
						.setChecked(filter.collection === path)
						.onClick(() => this.patch({ collection: path })),
				);
			}
			menu.addSeparator();
			menu.addItem((item) =>
				item
					.setTitle("Add collection folder…")
					.setIcon("plus")
					.onClick(() => this.addCollection()),
			);
			menu.showAtMouseEvent(evt);
		});
		btn.addEventListener("dragover", (evt) => {
			if (!evt.dataTransfer?.types.includes(DRAG_TYPE)) return;
			evt.preventDefault();
			btn.addClass("is-drop-target");
		});
		btn.addEventListener("dragleave", () => btn.removeClass("is-drop-target"));
		btn.addEventListener("drop", (evt) => {
			btn.removeClass("is-drop-target");
			const raw = evt.dataTransfer?.getData(DRAG_TYPE);
			if (!raw) return;
			evt.preventDefault();
			const paths = JSON.parse(raw) as string[];
			showCollectionMenu(app, this.settings, { x: evt.clientX, y: evt.clientY }, (folder) =>
				this.host.movePaths(paths, folder),
			);
		});
	}

	private renderChips(filter: ViewFilter): void {
		const el = this.chipsEl;
		el.empty();
		// The collection has its own row, so it does not need a chip here.
		el.toggle(isFilterActive({ ...filter, collection: "" }));
		const chip = (text: string, onRemove: () => void, color?: string) => {
			const c = el.createSpan({ cls: "pm-pill is-selected" });
			if (color) c.style.setProperty("--pm-pill-color", color);
			c.createSpan({ text });
			const x = c.createSpan({ cls: "pm-pill-x", text: "×" });
			x.addEventListener("click", onRemove);
		};
		for (const status of filter.statuses) {
			chip(status || "no status", () => this.toggleStatus(status), statusColor(this.settings, status));
		}
		for (const tag of filter.tags) {
			chip(
				`#${tag}`,
				() => this.patch({ tags: filter.tags.filter((t) => t !== tag) }),
				this.settings.tagColors === "colored" ? tagColor(tag) : undefined,
			);
		}
		const clear = el.createEl("button", { cls: "pm-bar-button pm-clear", text: "Clear all" });
		// Sorting is shown in the column header only and is kept when filters are cleared.
		clear.addEventListener("click", () => this.host.setFilter({ ...emptyFilter(), sort: filter.sort }));
	}
}
