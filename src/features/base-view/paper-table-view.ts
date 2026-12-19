/**
 * The "Papers" Bases view: a table of paper notes with selection, special columns
 * (title, shortcut, PDF, rating, status, tags), click sorting, resizable columns and grouping.
 *
 * Data flow: Bases calls onDataUpdated() -> state is read from the view config -> render().
 * Rows come from this.data.groupedData (so the base's own filters/groupBy apply first);
 * the in-view filter (see view-state.ts) and click sort are applied on top.
 */
import { markAi } from "../../core/ai-gate";
import {
	BasesEntry,
	BasesPropertyId,
	BasesView,
	DateValue,
	HoverParent,
	HoverPopover,
	Keymap,
	Menu,
	NullValue,
	QueryController,
	TFile,
	Value,
	parsePropertyId,
	setIcon,
	setTooltip,
} from "obsidian";
import { copyReferences, openPaper, openSideBySide, setRating } from "../../core/actions";
import { addPaperActions } from "../../core/paper-menu";
import { attachPdf } from "../../core/attach-pdf";
import { renderStatusControl, showStatusMenu } from "../../core/status";
import { collectionOf, moveToCollection, showCollectionMenu } from "../../core/collections";
import { inIgnoredFolder, propKeys, readPaper, resolvePdf, shortcut, visibleTags, type Paper } from "../../core/paper";
import { emptyFilter, type ViewFilter } from "../../core/settings";
import { iconButton, renderStars, styleTagPill, tagLabel } from "../../core/ui";
import type PaperManagerPlugin from "../../main";
import { copyBibtex } from "../bibtex/library";
import { DRAG_TYPE, FilterBar, type FilterBarHost } from "./filter-bar";
import {
	loadFilter,
	loadWidths,
	matchesFilter,
	saveFilter,
	saveWidths,
} from "./view-state";

export const PAPER_VIEW_TYPE = "paper-manager-table";

type ColumnKind = "title" | "shortcut" | "pdf" | "rating" | "status" | "tags" | "prop";

interface Column {
	id: string;
	label: string;
	kind: ColumnKind;
	propId?: BasesPropertyId;
	defaultWidth: number;
}

interface Row {
	entry: BasesEntry;
	paper: Paper;
}

interface Group {
	key: string;
	label: string | null;
	rows: Row[];
}

const DEFAULT_WIDTH: Record<ColumnKind, number> = {
	title: 380,
	shortcut: 160,
	pdf: 48,
	rating: 112,
	status: 130,
	tags: 220,
	prop: 150,
};
const MIN_WIDTH = 40;
const CHECK_WIDTH = 34;
const MENU_WIDTH = 38;

type SortKey = string | number | null;

function compareKeys(a: SortKey, b: SortKey): number {
	if (typeof a === "number" && typeof b === "number") return a - b;
	return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
}

/** The Date behind a Bases date value (null for other values). */
function dateOf(value: Value | null): Date | null {
	if (!value || typeof DateValue !== "function" || !(value instanceof DateValue)) return null;
	const inner = (value as unknown as { date?: unknown; value?: unknown }).date ?? (value as unknown as { value?: unknown }).value;
	if (inner instanceof Date && !Number.isNaN(inner.getTime())) return inner;
	const parsed = window.moment(String(value));
	return parsed.isValid() ? parsed.toDate() : null;
}

function isEmptyValue(value: Value | null): boolean {
	if (!value) return true;
	if (typeof NullValue === "function" && value instanceof NullValue) return true;
	return false;
}

export class PaperTableView extends BasesView implements HoverParent, FilterBarHost {
	readonly type = PAPER_VIEW_TYPE;
	hoverPopover: HoverPopover | null = null;

	private rootEl: HTMLElement;
	private tableEl: HTMLTableElement;
	private theadEl: HTMLElement | null = null;
	private bar: FilterBar;

	private selection = new Set<string>();
	private collapsed = new Set<string>();
	private filter: ViewFilter;
	private search = "";
	/** Semantic search result (path -> score); null = no semantic search active. */
	private searchRevision = 0;
	private semantic: Map<string, number> | null = null;
	private widths = new Map<string, number>();

	private columns: Column[] = [];
	private groups: Group[] = [];
	private total = 0;
	private rowEls = new Map<string, { tr: HTMLElement; check: HTMLInputElement }>();
	private groupChecks: { check: HTMLInputElement; paths: string[] }[] = [];
	private lastClicked: string | null = null;
	private renderHandle: number | null = null;
	private footerEl: HTMLElement;
	/** Set by "Select in table": scroll the first selected row into view after the next render. */
	private scrollToSelection = false;

	constructor(
		controller: QueryController,
		parentEl: HTMLElement,
		readonly plugin: PaperManagerPlugin,
	) {
		super(controller);
		this.rootEl = parentEl.createDiv("pm-view");
		// The view config is not guaranteed to exist yet; onDataUpdated loads the real state.
		this.filter = emptyFilter();
		this.bar = new FilterBar(this.rootEl, this);
		const scroll = this.rootEl.createDiv("pm-table-scroll");
		this.tableEl = scroll.createEl("table", { cls: "pm-table" });
		this.footerEl = this.rootEl.createDiv("pm-selection-footer");
		// Clicking empty space below the rows clears the selection (like a file manager).
		scroll.addEventListener("click", (evt) => {
			const target = evt.target as HTMLElement;
			if (evt.shiftKey || Keymap.isModEvent(evt) || target.closest("tr, button, a, input")) return;
			if (this.selection.size === 0) return;
			this.selection.clear();
			this.onSelectionChanged();
		});

		this.registerEvent(
			this.app.vault.on("rename", (file, oldPath) => {
				if (this.selection.delete(oldPath)) this.selection.add(file.path);
			}),
		);
		this.registerEvent(
			this.app.vault.on("delete", (file) => {
				this.selection.delete(file.path);
			}),
		);
		this.registerEvent(this.plugin.events.on("settings-changed", () => this.scheduleRender()));
		this.registerEvent(
			this.plugin.events.on("select-papers", (paths: unknown, target: unknown) => {
				if (target !== this.rootEl || !this.rootEl.isConnected) return;
				this.selection = new Set(paths as string[]);
				this.scrollToSelection = true;
				this.scheduleRender();
			}),
		);
		this.registerEvent(
			this.plugin.events.on("apply-filter", (change: unknown, target: unknown) => {
				if (target !== this.rootEl || !this.rootEl.isConnected) return;
				this.bar.resetSearch();
				this.setFilter({ ...this.filter, ...(change as Partial<ViewFilter>) });
			}),
		);
		this.register(() => {
			if (this.renderHandle !== null) window.clearTimeout(this.renderHandle);
			this.rootEl.remove();
		});
	}

	// ---- Bases lifecycle -------------------------------------------------

	onDataUpdated(): void {
		this.filter = loadFilter(this.config, this.search);
		const pending = this.plugin.takeTableRequest(this.rootEl);
		if (pending) {
			if (pending.paths) {
				this.selection = new Set(pending.paths);
				this.scrollToSelection = true;
			}
			this.setFilter({ ...this.filter, ...pending.filter });
			return;
		}
		this.widths = loadWidths(this.config);
		this.scheduleRender();
	}

	/** Coalesces bursts of updates (several config writes, vault events) into one render. */
	private scheduleRender(): void {
		if (this.renderHandle !== null) return;
		// A timer, not requestAnimationFrame: rAF is paused while the window is in the background.
		this.renderHandle = window.setTimeout(() => {
			this.renderHandle = null;
			this.render();
		}, 0);
	}

	// ---- FilterBarHost ---------------------------------------------------

	getFilter(): ViewFilter {
		return this.filter;
	}

	setFilter(filter: ViewFilter): void {
		this.search = filter.search;
		saveFilter(this.config, filter);
		// Set after saving: config writes may trigger onDataUpdated with a half-written state.
		this.filter = filter;
		this.scheduleRender();
	}

	setSearch(search: string): void {
		this.search = search;
		this.filter = { ...this.filter, search };
		this.computeRows();
		this.renderTable();
		this.bar.updateCount();
	}

	async runSemanticSearch(query: string): Promise<void> {
		const revision = ++this.searchRevision;
		const hits = await this.plugin.embeddings.search(query, 60).catch((e) => {
			if (revision === this.searchRevision && this.rootEl.isConnected) throw e;
			return [];
		});
		if (revision !== this.searchRevision || !this.rootEl.isConnected) return;
		// Keep hits that are reasonably close to the best one.
		const best = hits[0]?.score ?? 0;
		const kept = hits.filter((h, i) => i < 10 || h.score >= best * 0.8);
		this.semantic = new Map(kept.map((h) => [h.file.path, h.score]));
		this.computeRows();
		this.renderTable();
		this.bar.updateCount();
	}

	clearSemanticSearch(): void {
		this.searchRevision++;
		if (!this.semantic) return;
		this.semantic = null;
		this.computeRows();
		this.renderTable();
		this.bar.updateCount();
	}

	getCounts(): { shown: number; total: number } {
		return { shown: this.groups.reduce((n, g) => n + g.rows.length, 0), total: this.total };
	}

	movePaths(paths: string[], folder: string): void {
		const files = paths
			.map((p) => this.app.vault.getAbstractFileByPath(p))
			.filter((f): f is TFile => f instanceof TFile);
		void moveToCollection(this.app, files, folder, this.settings);
	}

	// ---- Model -----------------------------------------------------------

	private get settings() {
		return this.plugin.settings;
	}

	private buildColumns(): Column[] {
		const p = this.settings.properties;
		const columns: Column[] = [];
		const virtual = (id: string, label: string, kind: ColumnKind, optionKey: string, on: boolean) => {
			const value = this.config.get(optionKey);
			if (typeof value === "boolean" ? value : on) {
				columns.push({ id, label, kind, defaultWidth: DEFAULT_WIDTH[kind] });
			}
		};
		virtual("__title", "Title", "title", "showTitle", true);
		virtual("__shortcut", "Shortcut", "shortcut", "showShortcut", false);
		virtual("__pdf", "PDF", "pdf", "showPdf", true);

		const kindOf = (propId: BasesPropertyId): ColumnKind => {
			if (propId === "file.tags") return "tags";
			const { type, name } = parsePropertyId(propId);
			if (type !== "note") return "prop";
			if (propKeys(p.rating).includes(name)) return "rating";
			if (propKeys(p.status).includes(name)) return "status";
			if (propKeys(p.tags).includes(name)) return "tags";
			if (propKeys(p.pdf).includes(name)) return "pdf";
			if (propKeys(p.title).includes(name)) return "title";
			return "prop";
		};
		for (const propId of this.config.getOrder()) {
			const kind = kindOf(propId);
			columns.push({
				id: propId,
				label: this.config.getDisplayName(propId),
				kind,
				propId,
				defaultWidth: DEFAULT_WIDTH[kind],
			});
		}
		return columns;
	}

	private sortKey(column: Column, row: Row): SortKey {
		const { paper } = row;
		switch (column.kind) {
			case "title":
				return paper.title.toLowerCase();
			case "shortcut":
				return shortcut(paper).toLowerCase() || null;
			case "pdf":
				return paper.pdfLink ? 0 : 1;
			case "rating":
				return paper.rating;
			case "status": {
				if (!paper.status) return null;
				const i = this.settings.statuses.findIndex((s) => s.name === paper.status);
				return i >= 0 ? i : this.settings.statuses.length;
			}
			case "tags":
				return visibleTags(paper, this.settings).join(" ").toLowerCase() || null;
			case "prop": {
				const value = column.propId ? row.entry.getValue(column.propId) : null;
				if (isEmptyValue(value)) return null;
				const date = dateOf(value);
				if (date) return date.getTime();
				const text = String(value).trim();
				if (text === "") return null;
				const num = Number(text);
				return Number.isNaN(num) ? text.toLowerCase() : num;
			}
		}
	}

	/** Applies the in-view filter and click sort to the Bases result. */
	private computeRows(): void {
		const sort = this.filter.sort;
		const sortColumn = sort ? this.columns.find((c) => c.id === sort.column) : undefined;
		const sign = sort?.direction === "DESC" ? -1 : 1;
		const grouped = this.data.groupedData;
		const semantic = this.semantic;

		this.total = this.data.data.filter((e) => !inIgnoredFolder(e.file.path, this.settings)).length;
		this.groups = [];
		for (const group of grouped) {
			let rows: Row[] = group.entries
				.filter((entry) => !inIgnoredFolder(entry.file.path, this.settings))
				.map((entry) => ({ entry, paper: readPaper(this.app, entry.file, this.settings) }))
				.filter((row) =>
					semantic
						? semantic.has(row.paper.file.path) && matchesFilter(row.paper, { ...this.filter, search: "" }, this.settings)
						: matchesFilter(row.paper, this.filter, this.settings),
				);
			if (rows.length === 0) continue;
			if (semantic && !sortColumn) {
				rows.sort((a, b) => (semantic.get(b.paper.file.path) ?? 0) - (semantic.get(a.paper.file.path) ?? 0));
			} else if (sortColumn) {
				const keyed = rows.map((row) => ({ row, key: this.sortKey(sortColumn, row) }));
				keyed.sort((a, b) => {
					// Empty values always go last, whatever the direction.
					if (a.key === null || b.key === null) {
						return a.key === b.key ? 0 : a.key === null ? 1 : -1;
					}
					return sign * compareKeys(a.key, b.key);
				});
				rows = keyed.map((k) => k.row);
			}
			const hasKey = group.hasKey();
			const label = hasKey ? String(group.key) : grouped.length > 1 ? "None" : null;
			this.groups.push({ key: label ?? "", label, rows });
		}
	}

	private visiblePaths(): string[] {
		return this.groups.flatMap((g) => g.rows.map((r) => r.paper.file.path));
	}

	/** Never include hidden papers in bulk actions, context menus or drags. */
	private selectedFiles(): TFile[] {
		return this.visiblePaths().filter((p) => this.selection.has(p))
			.map((p) => this.app.vault.getAbstractFileByPath(p))
			.filter((f): f is TFile => f instanceof TFile);
	}

	// ---- Rendering -------------------------------------------------------

	private render(): void {
		this.columns = this.buildColumns();
		this.computeRows();
		this.bar.update();
		this.renderTable();
	}

	private widthOf(column: Column): number {
		return this.widths.get(column.id) ?? column.defaultWidth;
	}

	private tableWidth(): number {
		return this.columns.reduce((sum, c) => sum + this.widthOf(c), CHECK_WIDTH + MENU_WIDTH);
	}

	private renderTable(): void {
		const table = this.tableEl;
		table.empty();
		this.rowEls.clear();
		this.groupChecks = [];
		table.style.width = `${this.tableWidth()}px`;

		const colgroup = table.createEl("colgroup");
		colgroup.createEl("col").style.width = `${CHECK_WIDTH}px`;
		for (const column of this.columns) {
			colgroup.createEl("col", { attr: { "data-col": column.id } }).style.width =
				`${this.widthOf(column)}px`;
		}
		colgroup.createEl("col").style.width = `${MENU_WIDTH}px`;

		this.theadEl = table.createEl("thead");
		this.renderHead();

		const tbody = table.createEl("tbody");
		const span = this.columns.length + 2;
		if (this.groups.length === 0) {
			tbody.createEl("tr").createEl("td", {
				cls: "pm-empty",
				text: this.total === 0 ? "No papers in this base." : "No papers match the current filters.",
				attr: { colspan: span },
			});
			this.renderFooter();
			return;
		}
		for (const group of this.groups) {
			if (group.label !== null) this.renderGroupHeader(tbody, group, span);
			if (this.collapsed.has(group.key) && group.label !== null) continue;
			for (const row of group.rows) this.renderRow(tbody, row);
		}
		this.renderFooter();
		if (this.scrollToSelection) {
			this.scrollToSelection = false;
			const first = this.visiblePaths().find((p) => this.selection.has(p) && this.rowEls.has(p));
			if (first) this.rowEls.get(first)?.tr.scrollIntoView({ block: "center" });
		}
	}

	/** Small sticky footer: how many papers are selected (and how many of them filters hide). */
	private renderFooter(): void {
		const el = this.footerEl;
		el.empty();
		el.toggle(this.selection.size > 0);
		if (this.selection.size === 0) return;
		const hidden = this.selection.size - this.visiblePaths().filter((p) => this.selection.has(p)).length;
		el.createSpan({ text: `${this.selection.size} of ${this.total} selected` + (hidden > 0 ? ` · ${hidden} hidden and excluded` : "") });
		if (hidden) {
			el.createEl("button", { text: hidden === this.selection.size ? "Clear selection" : "Keep visible only" }).addEventListener("click", () => {
				this.selection = new Set(this.selectedFiles().map((file) => file.path));
				this.onSelectionChanged();
			});
		}
	}

	private renderHead(): void {
		const thead = this.theadEl;
		if (!thead) return;
		thead.empty();
		const tr = thead.createEl("tr");

		const visible = this.visiblePaths();
		const selectedVisible = visible.filter((p) => this.selection.has(p)).length;
		const all = visible.length > 0 && selectedVisible === visible.length;
		const check = tr.createEl("th", { cls: "pm-cell-check" }).createEl("input", { type: "checkbox" });
		check.checked = all;
		check.indeterminate = !all && this.selection.size > 0;
		// With anything selected, the checkbox clears the selection; otherwise it selects all visible papers.
		const any = this.selection.size > 0;
		setTooltip(check, any ? "Deselect all" : "Select all");
		check.addEventListener("click", () => {
			if (any) this.selection.clear();
			else for (const path of visible) this.selection.add(path);
			this.onSelectionChanged();
		});

		if (selectedVisible > 0) {
			this.renderSelectionBar(tr);
			return;
		}

		for (const column of this.columns) {
			const th = tr.createEl("th", { cls: `pm-th pm-th-${column.kind}` });
			const label = th.createDiv("pm-th-label");
			label.createSpan({ text: column.label });
			const sort = this.filter.sort;
			if (sort?.column === column.id) {
				th.addClass("is-sorted");
				setIcon(label.createSpan("pm-sort-icon"), sort.direction === "ASC" ? "arrow-up" : "arrow-down");
			}
			setTooltip(label, "Click to sort");
			label.addEventListener("click", () => this.cycleSort(column));
			this.addResizer(th, column);
		}
		tr.createEl("th", { cls: "pm-cell-menu" });
	}

	/** Replaces the column headers with bulk actions while papers are selected. */
	private renderSelectionBar(tr: HTMLElement): void {
		const th = tr.createEl("th", {
			cls: "pm-selection-th",
			attr: { colspan: this.columns.length + 1 },
		});
		// Frequent actions with a label (labels hide when the table is narrow, see styles.css); the rest
		// is in the ⋯ menu at the far right, where the rows have theirs.
		const bar = th.createDiv("pm-selection-bar");
		iconButton(bar, "circle-dot", "Set the status of the selected papers", (evt) => showStatusMenu(this.app, this.settings, this.selectedFiles(), null, evt), "Status");
		iconButton(
			bar,
			"folder-input",
			"Move the selected papers to a collection",
			(evt) => showCollectionMenu(this.app, this.settings, evt, (folder) => void moveToCollection(this.app, this.selectedFiles(), folder, this.settings)),
			"Move",
		);
		iconButton(bar, "clipboard-copy", "Copy references of the selected papers", () => void copyReferences(this.app, this.settings, this.selectedFiles()), "Copy references");
		markAi(
			iconButton(bar, "sparkles", "Summarize the selected papers", () => this.plugin.runSummarize(this.selectedFiles()), "Summarize"),
			this.plugin,
			"summary",
		);
		bar.createDiv("pm-selection-spacer");
		const hidden = this.selection.size - this.visiblePaths().filter((p) => this.selection.has(p)).length;
		bar.createSpan({
			cls: "pm-selection-count",
			text: `${this.selection.size - hidden} selected` + (hidden > 0 ? ` (${hidden} excluded)` : ""),
		});
		iconButton(bar, "more-horizontal", "More actions for the selected papers", (evt) => {
			const files = this.selectedFiles();
			const menu = new Menu();
			menu.addItem((item) => item.setTitle("Copy BibTeX").setIcon("braces").onClick(() => void copyBibtex(this.app, this.settings, files)));
			menu.addSeparator();
			addPaperActions(menu, this.plugin, files);
			menu.showAtMouseEvent(evt);
		}).addClass("pm-selection-more");
	}

	private cycleSort(column: Column): void {
		const current = this.filter.sort;
		let sort: ViewFilter["sort"];
		if (current?.column !== column.id) sort = { column: column.id, direction: "ASC" };
		else if (current.direction === "ASC") sort = { column: column.id, direction: "DESC" };
		else sort = null;
		this.setFilter({ ...this.filter, sort });
	}

	private addResizer(th: HTMLElement, column: Column): void {
		const handle = th.createDiv("pm-resizer");
		handle.addEventListener("click", (evt) => evt.stopPropagation());
		handle.addEventListener("dblclick", (evt) => {
			evt.stopPropagation();
			this.widths.delete(column.id);
			saveWidths(this.config, this.widths);
			this.renderTable();
		});
		handle.addEventListener("pointerdown", (down) => {
			down.preventDefault();
			down.stopPropagation();
			try {
				handle.setPointerCapture(down.pointerId);
			} catch {
				// Capture is a nicety (keeps the drag alive outside the handle); resizing works without it.
			}
			const startWidth = this.widthOf(column);
			const col = this.tableEl.querySelector<HTMLElement>(`col[data-col="${CSS.escape(column.id)}"]`);
			handle.addClass("is-dragging");
			const move = (evt: PointerEvent) => {
				const width = Math.max(MIN_WIDTH, startWidth + evt.clientX - down.clientX);
				this.widths.set(column.id, width);
				if (col) col.style.width = `${width}px`;
				this.tableEl.style.width = `${this.tableWidth()}px`;
			};
			const up = () => {
				handle.removeEventListener("pointermove", move);
				handle.removeEventListener("pointerup", up);
				handle.removeEventListener("pointercancel", up);
				handle.removeClass("is-dragging");
				saveWidths(this.config, this.widths);
			};
			handle.addEventListener("pointermove", move);
			handle.addEventListener("pointerup", up);
			handle.addEventListener("pointercancel", up);
		});
	}

	private renderGroupHeader(tbody: HTMLElement, group: Group, span: number): void {
		const tr = tbody.createEl("tr", { cls: "pm-group" });
		const paths = group.rows.map((r) => r.paper.file.path);
		const check = tr.createEl("td", { cls: "pm-cell-check" }).createEl("input", { type: "checkbox" });
		setTooltip(check, "Select all papers in this group");
		check.addEventListener("click", () => {
			const all = paths.every((p) => this.selection.has(p));
			for (const path of paths) {
				if (all) this.selection.delete(path);
				else this.selection.add(path);
			}
			this.onSelectionChanged();
		});
		this.groupChecks.push({ check, paths });
		this.syncGroupCheck(check, paths);

		const td = tr.createEl("td", { attr: { colspan: span - 1 } });
		const label = td.createDiv("pm-group-label");
		const collapsed = this.collapsed.has(group.key);
		setIcon(label.createSpan("pm-group-chevron"), collapsed ? "chevron-right" : "chevron-down");
		label.createSpan({ cls: "pm-group-name", text: group.label ?? "" });
		label.createSpan({ cls: "pm-group-count", text: String(group.rows.length) });
		label.addEventListener("click", () => {
			if (collapsed) this.collapsed.delete(group.key);
			else this.collapsed.add(group.key);
			this.renderTable();
		});
	}

	private renderRow(tbody: HTMLElement, row: Row): void {
		const { paper } = row;
		const path = paper.file.path;
		const tr = tbody.createEl("tr", { cls: "pm-row" });
		tr.toggleClass("is-selected", this.selection.has(path));

		const check = tr.createEl("td", { cls: "pm-cell-check" }).createEl("input", { type: "checkbox" });
		check.checked = this.selection.has(path);
		check.addEventListener("click", (evt) => this.toggleRow(path, check.checked, evt.shiftKey));
		this.rowEls.set(path, { tr, check });

		for (const column of this.columns) {
			const td = tr.createEl("td", { cls: `pm-cell pm-cell-${column.kind}` });
			this.renderCell(td, column, row);
		}

		const menuCell = tr.createEl("td", { cls: "pm-cell-menu" });
		iconButton(menuCell, "more-horizontal", "More actions", (evt) => this.menuFor(paper).showAtMouseEvent(evt));
		// Clicking a row selects it like in a file manager: plain click = only this row,
		// Ctrl/Cmd = toggle, Shift = range from the last clicked row (Ctrl+Shift adds the range).
		tr.addEventListener("click", (evt) => {
			const target = evt.target as HTMLElement;
			if (target.closest("a, input, button, select, .clickable-icon, .pm-pill, .pm-stars, .pm-cell-status")) return;
			this.clickRow(path, evt);
		});
		// Rows without a PDF accept a dropped PDF (from the computer or Obsidian's file explorer).
		if (!resolvePdf(this.app, paper)) {
			const draggedVaultPdf = (): TFile | null => {
				const drag = (this.app as unknown as { dragManager?: { draggable?: { file?: unknown; files?: unknown[] } } }).dragManager?.draggable;
				const file = drag?.file ?? drag?.files?.[0];
				return file instanceof TFile && file.extension === "pdf" ? file : null;
			};
			tr.addEventListener("dragover", (evt) => {
				if (!evt.dataTransfer?.types.includes("Files") && !draggedVaultPdf()) return;
				evt.preventDefault();
				if (evt.dataTransfer) evt.dataTransfer.dropEffect = "copy";
				tr.addClass("is-drop-target");
			});
			tr.addEventListener("dragleave", () => tr.removeClass("is-drop-target"));
			tr.addEventListener("drop", (evt) => {
				tr.removeClass("is-drop-target");
				const source = evt.dataTransfer?.files?.[0] ?? draggedVaultPdf();
				if (!source) return;
				evt.preventDefault();
				evt.stopPropagation();
				void attachPdf(this.app, this.settings, paper.file, source);
			});
		}
		tr.addEventListener("contextmenu", (evt) => {
			if ((evt.target as HTMLElement).closest("a, input")) return;
			evt.preventDefault();
			// Right-clicking outside the selection selects that row first (as in a file manager).
			if (!this.selection.has(path)) {
				this.selection = new Set([path]);
				this.lastClicked = path;
				this.onSelectionChanged();
			}
			this.menuFor(paper).showAtMouseEvent(evt);
		});
	}

	private renderCell(td: HTMLElement, column: Column, row: Row): void {
		const { paper } = row;
		const file = paper.file;
		switch (column.kind) {
			case "title":
				this.renderTitle(td, paper);
				break;
			case "shortcut":
				td.setText(shortcut(paper));
				break;
			case "pdf":
				this.renderPdf(td, paper);
				break;
			case "rating":
				renderStars(td, paper.rating, (rating) => void setRating(this.app, this.settings, file, rating));
				break;
			case "status":
				renderStatusControl(td, this.app, this.settings, file, paper.status);
				break;
			case "tags":
				this.renderTags(td, paper);
				break;
			case "prop": {
				const value = column.propId ? row.entry.getValue(column.propId) : null;
				if (isEmptyValue(value) || !value) break;
				const date = this.settings.dateFormat ? dateOf(value) : null;
				if (date) {
					td.setText(window.moment(date).format(this.settings.dateFormat));
					break;
				}
				try {
					// app.renderContext is what the built-in Bases views pass to renderTo.
					const ctx = (this.app as unknown as { renderContext?: unknown }).renderContext;
					if (!ctx) throw new Error("no render context");
					value.renderTo(td, ctx as Parameters<Value["renderTo"]>[1]);
				} catch {
					td.empty();
					td.setText(String(value));
				}
			}
		}
	}

	private renderTitle(td: HTMLElement, paper: Paper): void {
		const file = paper.file;
		const link = td.createEl("a", {
			cls: "internal-link pm-title",
			text: paper.year ? `${paper.title} (${paper.year})` : paper.title,
		});
		link.addEventListener("click", (evt) => {
			if (evt.button !== 0 && evt.button !== 1) return;
			evt.preventDefault();
			openPaper(this.app, this.settings, file, Keymap.isModEvent(evt));
		});
		link.addEventListener("auxclick", (evt) => {
			if (evt.button !== 1) return;
			evt.preventDefault();
			openPaper(this.app, this.settings, file, "tab");
		});
		link.addEventListener("mouseover", (evt) => {
			this.app.workspace.trigger("hover-link", {
				event: evt,
				source: "bases",
				hoverParent: this,
				targetEl: link,
				linktext: file.path,
				sourcePath: "",
			});
		});
		// Drag a title onto a collection chip to move the paper (or the whole selection).
		link.draggable = true;
		link.addEventListener("dragstart", (evt) => {
			if (!evt.dataTransfer) return;
			const files = this.selection.has(file.path) ? this.selectedFiles() : [file];
			evt.dataTransfer.setData(DRAG_TYPE, JSON.stringify(files.map((f) => f.path)));
			evt.dataTransfer.setData(
				"text/plain",
				files.map((f) => this.app.fileManager.generateMarkdownLink(f, "")).join("\n"),
			);
			evt.dataTransfer.effectAllowed = "copyMove";
		});
	}

	private renderPdf(td: HTMLElement, paper: Paper): void {
		if (!paper.pdfLink) {
			const missing = td.createSpan({ cls: "pm-pdf is-missing" });
			setIcon(missing, "file-question");
			setTooltip(missing, "No PDF linked — drop a PDF file on this row to attach it");
			return;
		}
		const found = resolvePdf(this.app, paper) !== null;
		const btn = iconButton(
			td,
			found ? "file-text" : "file-warning",
			found ? "Open PDF and note side by side" : `PDF not found: ${paper.pdfLink}`,
			() => void openSideBySide(this.app, paper),
		);
		btn.addClass("pm-pdf");
	}

	private renderTags(td: HTMLElement, paper: Paper): void {
		const wrap = td.createDiv("pm-tags");
		const active = new Set(this.filter.tags.map((t) => t.toLowerCase()));
		for (const tag of visibleTags(paper, this.settings)) {
			const selected = active.has(tag.toLowerCase());
			const pill = wrap.createSpan({ cls: "pm-pill" + (selected ? " is-selected" : "") });
			styleTagPill(pill, tag, this.settings);
			pill.createSpan({ text: tagLabel(tag) });
			if (selected) pill.createSpan({ cls: "pm-pill-x", text: "×" });
			setTooltip(pill, selected ? "Remove tag filter" : "Filter by this tag");
			pill.addEventListener("click", () => {
				const tags = selected
					? this.filter.tags.filter((t) => t.toLowerCase() !== tag.toLowerCase())
					: [...this.filter.tags, tag];
				this.setFilter({ ...this.filter, tags });
			});
		}
	}

	/** The row's menu, or the bulk menu when the row is part of a multi-paper selection. */
	private menuFor(paper: Paper): Menu {
		if (this.selection.has(paper.file.path) && this.selectedFiles().length > 1) return this.bulkMenu(this.selectedFiles());
		return this.rowMenu(paper);
	}

	private bulkMenu(files: TFile[]): Menu {
		const menu = new Menu();
		menu.addItem((item) => item.setTitle(`${files.length} papers selected`).setDisabled(true));
		menu.addItem((item) =>
			item
				.setTitle("Copy scientific references")
				.setIcon("clipboard-copy")
				.onClick(() => void copyReferences(this.app, this.settings, files)),
		);
		menu.addItem((item) =>
			item
				.setTitle("Copy BibTeX")
				.setIcon("braces")
				.onClick(() => void copyBibtex(this.app, this.settings, files)),
		);
		menu.addSeparator();
		addPaperActions(menu, this.plugin, files);
		menu.addSeparator();
		menu.addItem((item) =>
			item
				.setTitle("Move to collection…")
				.setIcon("folder-input")
				.onClick((evt) => {
					const position = evt instanceof MouseEvent ? { x: evt.clientX, y: evt.clientY } : { x: 200, y: 200 };
					showCollectionMenu(this.app, this.settings, position, (folder) => void moveToCollection(this.app, files, folder, this.settings));
				}),
		);
		return menu;
	}

	private rowMenu(paper: Paper): Menu {
		const menu = new Menu();
		menu.addItem((item) =>
			item
				.setTitle("Open side by side")
				.setIcon("columns-2")
				.onClick(() => void openSideBySide(this.app, paper)),
		);
		menu.addItem((item) =>
			item
				.setTitle("Copy scientific reference")
				.setIcon("clipboard-copy")
				.onClick(() => void copyReferences(this.app, this.settings, [paper.file])),
		);
		menu.addItem((item) =>
			item
				.setTitle("Copy BibTeX")
				.setIcon("braces")
				.onClick(() => void copyBibtex(this.app, this.settings, [paper.file])),
		);
		menu.addSeparator();
		addPaperActions(menu, this.plugin, [paper.file]);
		menu.addSeparator();
		menu.addItem((item) =>
			item
				.setTitle("Open note in new tab")
				.setIcon("file-plus")
				.onClick(() => openPaper(this.app, this.settings, paper.file, "tab")),
		);
		menu.addItem((item) =>
			item
				.setTitle("Move to collection…")
				.setIcon("folder-input")
				.onClick((evt) => {
					const position =
						evt instanceof MouseEvent ? { x: evt.clientX, y: evt.clientY } : { x: 200, y: 200 };
					showCollectionMenu(
						this.app,
						this.settings,
						position,
						(folder) => void moveToCollection(this.app, [paper.file], folder, this.settings),
						collectionOf(paper.file, this.settings),
					);
				}),
		);
		return menu;
	}

	// ---- Selection -------------------------------------------------------

	private toggleRow(path: string, selected: boolean, range: boolean): void {
		const visible = this.visiblePaths();
		const from = this.lastClicked ? visible.indexOf(this.lastClicked) : -1;
		const to = visible.indexOf(path);
		const paths = range && from >= 0 && to >= 0 ? visible.slice(Math.min(from, to), Math.max(from, to) + 1) : [path];
		for (const p of paths) {
			if (selected) this.selection.add(p);
			else this.selection.delete(p);
		}
		this.lastClicked = path;
		this.onSelectionChanged();
	}

	private clickRow(path: string, evt: MouseEvent): void {
		const mod = Keymap.isModEvent(evt);
		if (evt.shiftKey) {
			const visible = this.visiblePaths();
			const from = this.lastClicked ? visible.indexOf(this.lastClicked) : -1;
			const to = visible.indexOf(path);
			const range = from >= 0 && to >= 0 ? visible.slice(Math.min(from, to), Math.max(from, to) + 1) : [path];
			if (!mod) this.selection.clear();
			for (const p of range) this.selection.add(p);
			// The anchor stays, so further Shift-clicks change the range from the same row.
		} else if (mod) {
			if (this.selection.has(path)) this.selection.delete(path);
			else this.selection.add(path);
			this.lastClicked = path;
		} else {
			this.selection = new Set([path]);
			this.lastClicked = path;
		}
		this.onSelectionChanged();
	}

	private syncGroupCheck(check: HTMLInputElement, paths: string[]): void {
		const count = paths.filter((p) => this.selection.has(p)).length;
		check.checked = count > 0 && count === paths.length;
		check.indeterminate = count > 0 && count < paths.length;
	}

	/** Updates checkboxes and the header in place; the table body is not rebuilt. */
	private onSelectionChanged(): void {
		for (const [path, { tr, check }] of this.rowEls) {
			const selected = this.selection.has(path);
			check.checked = selected;
			tr.toggleClass("is-selected", selected);
		}
		for (const { check, paths } of this.groupChecks) this.syncGroupCheck(check, paths);
		this.renderHead();
		this.renderFooter();
	}
}
