/**
 * Feature 2: a bar with quick actions inside every paper note, shown below the properties and
 * above the note body (status, rating, PDF, copy reference, move to collection, summarize).
 *
 * Obsidian has no API for this position, so the bar is injected into the DOM (the approach
 * TaskNotes uses): after the properties block in Live Preview and in Reading mode. Obsidian
 * may drop foreign elements when it rebuilds a view, so a MutationObserver per markdown view
 * re-injects the bar when it went missing.
 */
import { markAi } from "../../core/ai-gate";
import { Keymap, MarkdownView, Menu, TFile, debounce } from "obsidian";
import { attachPdf } from "../../core/attach-pdf";
import { copyReferences, openSideBySide, setRating } from "../../core/actions";
import { addPaperActions } from "../../core/paper-menu";
import { renderStatusControl } from "../../core/status";
import { collectionName, collectionOf, moveToCollection, showCollectionMenu } from "../../core/collections";
import { isPaper, readPaper, resolvePdf, visibleTags } from "../../core/paper";
import { iconButton, renderStars, styleTagPill, tagLabel } from "../../core/ui";
import type PaperManagerPlugin from "../../main";
import { copyBibtex } from "../bibtex/library";

const BAR_CLASS = "pm-note-bar";
const HEADER_CLASS = "pm-paper-header";

export function registerNoteBar(plugin: PaperManagerPlugin): void {
	const { app } = plugin;
	const observers = new Map<MarkdownView, MutationObserver>();
	/** File whose properties were collapsed per view (collapse once per opening, then leave it to the user). */
	const collapsed = new WeakMap<MarkdownView, string>();

	const buildBar = (file: TFile): HTMLElement => {
		const settings = plugin.settings;
		const paper = readPaper(app, file, settings);
		const bar = createDiv({ cls: BAR_CLASS });
		bar.dataset.path = file.path;
		// Keep clicks inside the bar from moving the editor cursor.
		bar.addEventListener("mousedown", (evt) => evt.stopPropagation());

		renderStatusControl(bar, app, settings, file, paper.status);
		renderStars(bar, paper.rating, (rating) => void setRating(app, settings, file, rating));

		bar.createDiv("pm-note-bar-separator");
		const attached = resolvePdf(app, paper);
		iconButton(
			bar,
			attached ? "columns-2" : "file-plus",
			attached ? "Open PDF and note side by side" : "Attach a PDF to this paper",
			() => {
				if (resolvePdf(app, paper)) {
					void openSideBySide(app, paper);
					return;
				}
				const input = createEl("input", { type: "file", attr: { accept: "application/pdf,.pdf" } });
				input.addEventListener("change", () => {
					const pdf = input.files?.[0];
					if (pdf) void attachPdf(app, settings, file, pdf);
				});
				input.click();
			},
			attached ? "PDF" : "Attach PDF",
		);
		iconButton(
			bar,
			"clipboard-copy",
			"Copy scientific reference",
			() => void copyReferences(app, settings, [file]),
			"Copy reference",
		);
		iconButton(bar, "braces", "Copy BibTeX entry", () => void copyBibtex(app, settings, [file]), "BibTeX");
		iconButton(
			bar,
			"folder-input",
			`Move to another collection (currently in "${collectionName(collectionOf(file, settings))}")`,
			(evt) =>
				showCollectionMenu(
					app,
					settings,
					evt,
					(folder) => void moveToCollection(app, [file], folder, settings),
					collectionOf(file, settings),
				),
			"Move",
		);
		markAi(
			iconButton(bar, "sparkles", "Summarize with an LLM", () => plugin.runSummarize([file]), "Summarize"),
			plugin,
			"summary",
		);
		iconButton(bar, "more-horizontal", "More actions", (evt) => {
			const menu = new Menu();
			addPaperActions(menu, plugin, [file], { noteOpen: true });
			menu.showAtMouseEvent(evt);
		});
		return bar;
	};

	/**
	 * Paper header under the note title (the inline title): authors, year, venue and links, so the note
	 * reads like a paper when the properties are collapsed.
	 */
	const buildHeader = (file: TFile): HTMLElement => {
		const paper = readPaper(app, file, plugin.settings);
		const fm = app.metadataCache.getFileCache(file)?.frontmatter ?? {};
		const el = createDiv({ cls: HEADER_CLASS });
		el.dataset.path = file.path;
		el.addEventListener("mousedown", (evt) => evt.stopPropagation());
		if (paper.authors.length) {
			const shown = paper.authors.length > 8 ? [...paper.authors.slice(0, 7), "et al."] : paper.authors;
			el.createDiv({ cls: "pm-paper-header-authors", text: shown.join(", ") });
		}
		const meta = el.createDiv("pm-paper-header-meta");
		const venue = typeof fm.venue === "string" ? fm.venue : "";
		const parts = [venue, paper.year].filter(Boolean);
		if (parts.length) meta.createSpan({ text: parts.join(" · ") });
		const pdf = resolvePdf(app, paper);
		if (pdf) {
			const link = meta.createEl("a", { cls: "internal-link", text: "PDF", href: pdf.path });
			link.addEventListener("click", (evt) => {
				evt.preventDefault();
				void app.workspace.openLinkText(pdf.path, file.path, Keymap.isModEvent(evt));
			});
		}
		if (paper.url) meta.createEl("a", { cls: "external-link", text: new URL(paper.url, "https://x").hostname.replace(/^www\./, ""), href: paper.url });
		const tags = visibleTags(paper, plugin.settings);
		if (tags.length) {
			const row = el.createDiv("pm-paper-header-tags");
			for (const tag of tags) {
				const pill = row.createSpan({ cls: "pm-pill", text: tagLabel(tag) });
				styleTagPill(pill, tag, plugin.settings);
				pill.setAttr("aria-label", `Show papers tagged #${tag}`);
				pill.addEventListener("click", () => void plugin.showPapersWithTag(tag));
			}
		}
		return el;
	};

	/** Where the bar belongs in each mode of a markdown view; null if that mode is not ready. */
	const anchors = (view: MarkdownView): HTMLElement[] => {
		const found: HTMLElement[] = [];
		// Live Preview / Source: after the sizer child that holds the properties block.
		const sizer = view.contentEl.querySelector<HTMLElement>(".markdown-source-view .cm-sizer");
		let anchor = sizer?.querySelector<HTMLElement>(".metadata-container") ?? null;
		while (anchor && anchor.parentElement !== sizer) anchor = anchor.parentElement;
		if (anchor) found.push(anchor);
		// Reading mode: inside the header, right after the properties block.
		const reading = view.contentEl.querySelector<HTMLElement>(
			".markdown-preview-sizer > .mod-header .metadata-container",
		);
		if (reading) found.push(reading);
		return found;
	};

	const sync = (view: MarkdownView, force = false): void => {
		const file = view.file;
		const isPaperNote = !!file && isPaper(app, file, plugin.settings);
		const show = isPaperNote && plugin.settings.noteBar;
		if (!show || force) {
			view.contentEl.querySelectorAll(`.${BAR_CLASS}`).forEach((el) => el.remove());
		}
		const withHeader = isPaperNote && plugin.settings.paperHeader;
		if (!withHeader || force) view.contentEl.querySelectorAll(`.${HEADER_CLASS}`).forEach((el) => el.remove());
		if (withHeader && file) {
			view.contentEl.querySelectorAll<HTMLElement>(".inline-title").forEach((title) => {
				const next = title.nextElementSibling;
				if (next?.instanceOf(HTMLElement) && next.hasClass(HEADER_CLASS) && next.dataset.path === file.path) return;
				if (next?.instanceOf(HTMLElement) && next.hasClass(HEADER_CLASS)) next.remove();
				title.insertAdjacentElement("afterend", buildHeader(file));
			});
		}
		if (!isPaperNote || !file) return;
		if (plugin.settings.collapseProperties && collapsed.get(view) !== file.path) {
			// Internal API: setCollapse(collapsed, animate) — collapse without the animation (and without
			// saving it as the note's fold state). Fallback: click the properties heading.
			const editor = (view as unknown as { metadataEditor?: { collapsed?: boolean; setCollapse?: (c: boolean, animate?: boolean) => void; containerEl?: HTMLElement } }).metadataEditor;
			if (editor?.setCollapse && editor.containerEl?.isConnected) {
				collapsed.set(view, file.path);
				if (!editor.collapsed) editor.setCollapse(true, false);
			} else {
				const container = view.contentEl.querySelector<HTMLElement>(".metadata-container");
				const heading = container?.querySelector<HTMLElement>(".metadata-properties-heading");
				if (container && heading) {
					collapsed.set(view, file.path);
					if (!container.hasClass("is-collapsed")) heading.click();
				}
			}
		}
		if (!show) return;
		for (const anchor of anchors(view)) {
			const next = anchor.nextElementSibling;
			if (next?.instanceOf(HTMLElement) && next.hasClass(BAR_CLASS) && next.dataset.path === file.path) {
				continue;
			}
			if (next?.instanceOf(HTMLElement) && next.hasClass(BAR_CLASS)) next.remove();
			anchor.insertAdjacentElement("afterend", buildBar(file));
		}
	};

	const observe = (view: MarkdownView): void => {
		if (observers.has(view)) return;
		const observer = new MutationObserver((mutations) => {
			// Ignore mutations caused by the bar itself to avoid feedback loops.
			const own = mutations.every(
				(m) => m.target.instanceOf(Element) && m.target.closest(`.${BAR_CLASS}, .${HEADER_CLASS}`) !== null,
			);
			// Synchronously: observer callbacks run before the browser paints, so the header and bar appear
			// together with the note instead of shifting it afterwards. sync() only touches the DOM when an
			// element is missing, so this does not loop.
			if (!own) sync(view);
		});
		observer.observe(view.contentEl, { childList: true, subtree: true });
		observers.set(view, observer);
	};

	const syncAll = (force = false): void => {
		const open = new Set<MarkdownView>();
		app.workspace.iterateAllLeaves((leaf) => {
			if (leaf.view instanceof MarkdownView) {
				open.add(leaf.view);
				observe(leaf.view);
				sync(leaf.view, force);
			}
		});
		for (const [view, observer] of observers) {
			if (!open.has(view)) {
				observer.disconnect();
				observers.delete(view);
			}
		}
	};

	const refresh = debounce(() => syncAll(), 50, true);
	const rebuild = debounce(() => syncAll(true), 100, true);

	plugin.registerEvent(app.workspace.on("file-open", refresh));
	plugin.registerEvent(app.workspace.on("layout-change", refresh));
	plugin.registerEvent(app.workspace.on("active-leaf-change", refresh));
	// Property edits change what the bar shows (status, rating, tags), so rebuild it.
	plugin.registerEvent(app.metadataCache.on("changed", rebuild));
	plugin.registerEvent(app.vault.on("rename", rebuild));
	plugin.registerEvent(plugin.events.on("settings-changed", rebuild));
	app.workspace.onLayoutReady(() => syncAll());

	plugin.register(() => {
		for (const observer of observers.values()) observer.disconnect();
		observers.clear();
		activeDocument.querySelectorAll(`.${BAR_CLASS}, .${HEADER_CLASS}`).forEach((el) => el.remove());
	});
}
