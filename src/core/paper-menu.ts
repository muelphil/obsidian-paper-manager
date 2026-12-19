/**
 * The "more actions" entries shared by the table (row menu, selection bar) and the note bar.
 * Actions are reached through plugin methods, so this file does not depend on feature modules.
 */
import { Menu, Notice, TFile } from "obsidian";
import type PaperManagerPlugin from "../main";
import { markAiItem } from "./ai-gate";
import { hasLibraryProxy, viaLibrary } from "./library-proxy";
import { readPaper, resolvePdf } from "./paper";
import { SetPropertyModal } from "./set-property";

/** Menu title with the paper count right-aligned in a muted colour (only for several papers). */
function counted(title: string, n: number): string | DocumentFragment {
	if (n <= 1) return title;
	const frag = createFragment();
	const label = frag.createSpan("pm-counted-title");
	label.createSpan({ text: title });
	label.createSpan({ cls: "pm-menu-count", text: String(n) });
	return frag;
}

export function addPaperActions(menu: Menu, plugin: PaperManagerPlugin, files: TFile[], options: { noteOpen?: boolean } = {}): void {
	const n = files.length;
	menu.addItem((item) => item.setTitle(counted("Export…", n)).setIcon("file-output").onClick(() => plugin.runExport(files)));
	const note = options.noteOpen && n === 1 ? readPaper(plugin.app, files[0], plugin.settings) : null;
	const hasPdf = note && !!resolvePdf(plugin.app, note);
	const fm = note && plugin.app.metadataCache.getFileCache(note.file)?.frontmatter;
	// Venue and individual identifiers can legitimately be absent, especially for preprints.
	const hasMetadata = !!(note?.year && typeof fm?.abstract === "string" && fm.abstract.trim()
		&& (note.url || note.paperId || fm.doi || fm.arxivId));
	if (!hasPdf || !hasMetadata) {
		menu.addItem((item) => item.setTitle(counted("Find PDF & complete metadata", n)).setIcon("file-search").onClick(() => plugin.runFindPdf(files)));
	}
	if (!hasPdf && hasLibraryProxy(plugin.settings) && (!note || publisherPage(plugin, note.file))) {
		menu.addItem((item) =>
			item
				.setTitle(counted("Open with institutional access", n))
				.setIcon("landmark")
				.onClick(() => openViaLibrary(plugin, files)),
		);
	}
	menu.addSeparator();
	menu.addItem((item) => {
		item.setTitle(counted("Summarize (LLM)", n)).setIcon("sparkles").onClick(() => plugin.runSummarize(files));
		markAiItem(item, plugin, "summary");
	});
	menu.addItem((item) => {
		item.setTitle(counted("Suggest tags (LLM)", n)).setIcon("tags").onClick(() => plugin.runSuggestTags(files));
		markAiItem(item, plugin, "task");
	});
	menu.addItem((item) => {
		item.setTitle(counted("Fill a property (LLM)", n)).setIcon("text-cursor-input").onClick(() => plugin.runFillProperty(files));
		markAiItem(item, plugin, "task");
	});
	menu.addItem((item) => item.setTitle(counted("Set a property…", n)).setIcon("pencil").onClick(() => new SetPropertyModal(plugin.app, files).open()));
	if (n === 1 && options.noteOpen) {
		menu.addItem((item) => {
			item.setTitle("Add a section (LLM)").setIcon("list-plus").onClick(() => plugin.runAddSection(files[0]));
			markAiItem(item, plugin, "task");
		});
		menu.addItem((item) => {
			item.setTitle("Rewrite a section (LLM)").setIcon("pencil-line").onClick(() => plugin.runRewriteSection(files[0]));
			markAiItem(item, plugin, "task");
		});
	}
}

function publisherPage(plugin: PaperManagerPlugin, file: TFile): string {
	const fm = plugin.app.metadataCache.getFileCache(file)?.frontmatter ?? {};
	const doi = typeof fm.doi === "string" ? fm.doi.trim() : "";
	const url = readPaper(plugin.app, file, plugin.settings).url;
	return doi && !/^10\.48550\//i.test(doi) ? `https://doi.org/${doi}` : /^https?:/.test(url) ? url : "";
}

/** Opens the papers' pages through the library proxy (at most 25 at once). */
function openViaLibrary(plugin: PaperManagerPlugin, files: TFile[]): void {
	const pages = files.map((file) => publisherPage(plugin, file)).filter(Boolean);
	if (pages.length === 0) {
		new Notice("None of these papers has a DOI or link to open.");
		return;
	}
	for (const page of pages.slice(0, 25)) window.open(viaLibrary(plugin.settings, page), "_blank");
	if (pages.length > 25) new Notice(`Opened the first 25 of ${pages.length} papers.`);
}
