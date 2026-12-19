/**
 * Feature 6: importing cited papers from PDFs.
 *
 * - Hovering a citation link in a PDF shows a popover with the bibliography entry and buttons:
 *   "Open" (paper already in the vault) or "Import" (looks the reference up and opens the import
 *   dialog at the Check step), plus "Copy".
 * - If PDF++ shows its own bibliography popover, the buttons are added to that popover instead.
 * - Command "Import paper from selected reference": select a bibliography entry in a PDF (or any
 *   text) and run it.
 */
import { MarkdownView, Notice, TFile, setIcon } from "obsidian";
import { openSideBySide } from "../../core/actions";
import { extractReferences } from "../import/parse";
import { emptyMetadata } from "../import/types";
import { isPaper, readPaper, resolvePdf } from "../../core/paper";
import type PaperManagerPlugin from "../../main";
import { LibraryIndex, resolveCitations } from "../import/resolve";
import { normalizeTitle } from "../import/similarity";
import { applyApiKeys } from "../import/sources/keys";
import { type PdfDocument, bibliographyEntry, isCitationDest } from "./bibliography";

/** A paper in the vault whose title occurs in the reference text. */
function findInLibrary(plugin: PaperManagerPlugin, reference: string): TFile | null {
	const ids = extractReferences(reference);
	if (ids.length) {
		const library = new LibraryIndex(plugin.app, plugin.settings);
		for (const { sourceId, id } of ids) {
			const meta = emptyMetadata(sourceId);
			if (sourceId === "doi") meta.doi = id;
			else if (sourceId === "arxiv") meta.arxivId = id;
			else continue;
			const file = library.find(meta);
			if (file) return file;
		}
	}
	const ref = normalizeTitle(reference);
	let best: TFile | null = null;
	let bestLength = 0;
	for (const file of plugin.app.vault.getMarkdownFiles()) {
		if (!isPaper(plugin.app, file, plugin.settings)) continue;
		const title = normalizeTitle(readPaper(plugin.app, file, plugin.settings).title);
		// Short generic titles ("Retrieval-Augmented Generation") occur inside many references.
		if (title.length >= 25 && title.split(" ").length >= 4 && title.length > bestLength && ref.includes(title)) {
			best = file;
			bestLength = title.length;
		}
	}
	return best;
}

export async function importReference(plugin: PaperManagerPlugin, reference: string): Promise<void> {
	const notice = new Notice("Looking up the reference…", 0);
	try {
		applyApiKeys(plugin.app, plugin.settings);
		const candidates = await resolveCitations([reference], new LibraryIndex(plugin.app, plugin.settings), () => undefined);
		notice.hide();
		plugin.runImport({ candidates, title: "Import cited paper" });
	} catch (e) {
		notice.hide();
		new Notice(`Lookup failed: ${e instanceof Error ? e.message : String(e)}`);
	}
}

/** Buttons for a reference: Open / Import, Copy. */
function actions(plugin: PaperManagerPlugin, parent: HTMLElement, reference: string, onAction: () => void): void {
	const bar = parent.createDiv("pm-cite-actions");
	const existing = findInLibrary(plugin, reference);
	const button = (icon: string, text: string, run: () => void, cta = false) => {
		const b = bar.createEl("button", { cls: cta ? "mod-cta" : "" });
		setIcon(b.createSpan(), icon);
		b.createSpan({ text });
		b.addEventListener("click", (evt) => {
			evt.preventDefault();
			evt.stopPropagation();
			onAction();
			run();
		});
	};
	if (existing) {
		bar.createSpan({ cls: "pm-cite-known", text: "In your vault" });
		button("file-text", "Open note", () => void plugin.app.workspace.getLeaf("split").openFile(existing), true);
		const paper = readPaper(plugin.app, existing, plugin.settings);
		if (resolvePdf(plugin.app, paper)) button("columns-2", "Note + PDF", () => void openSideBySide(plugin.app, paper));
	} else {
		button("download", "Import", () => void importReference(plugin, reference), true);
	}
	button("copy", "Copy", () => {
		void navigator.clipboard.writeText(reference);
		new Notice("Reference copied.");
	});
}

class CitePopover {
	el: HTMLElement | null = null;
	private hideTimer: number | null = null;

	constructor(private plugin: PaperManagerPlugin) {}

	show(anchor: HTMLElement, reference: string): void {
		this.hide();
		const el = activeDocument.body.createDiv("pm-cite-popover popover");
		el.createDiv({ cls: "pm-cite-text", text: reference });
		actions(this.plugin, el, reference, () => this.hide());
		const rect = anchor.getBoundingClientRect();
		const width = Math.min(460, window.innerWidth - 20);
		el.style.width = `${width}px`;
		el.style.left = `${Math.max(10, Math.min(rect.left, window.innerWidth - width - 10))}px`;
		const below = rect.bottom + 8;
		el.style.top = `${below + 180 > window.innerHeight ? Math.max(10, rect.top - 8 - 180) : below}px`;
		el.addEventListener("mouseenter", () => this.cancelHide());
		el.addEventListener("mouseleave", () => this.scheduleHide());
		this.el = el;
	}

	scheduleHide(): void {
		this.cancelHide();
		this.hideTimer = window.setTimeout(() => this.hide(), 400);
	}

	cancelHide(): void {
		if (this.hideTimer !== null) window.clearTimeout(this.hideTimer);
		this.hideTimer = null;
	}

	hide(): void {
		this.cancelHide();
		this.el?.remove();
		this.el = null;
	}
}

/** Obsidian's PDF view (internal API): the pdf.js document behind the viewer. */
interface PdfView {
	containerEl: HTMLElement;
	viewer?: { child?: { pdfViewer?: { pdfDocument?: PdfDocument } } };
}

function pdfDocumentFor(plugin: PaperManagerPlugin, el: HTMLElement): PdfDocument | null {
	for (const leaf of plugin.app.workspace.getLeavesOfType("pdf")) {
		const view = leaf.view as unknown as PdfView;
		if (view.containerEl.contains(el)) return view.viewer?.child?.pdfViewer?.pdfDocument ?? null;
	}
	return null;
}

export function registerPdfCite(plugin: PaperManagerPlugin): void {
	const popover = new CitePopover(plugin);
	const cache = new WeakMap<object, Map<string, string | null>>();
	let hoverTimer: number | null = null;
	let hovered: HTMLElement | null = null;

	plugin.register(() => popover.hide());

	plugin.registerDomEvent(activeDocument, "mouseover", (evt) => {
		if (!plugin.settings.pdf.citationHover) return;
		const target = evt.target as HTMLElement | null;
		const link = target?.closest?.(".annotationLayer a, .linkAnnotation a") as HTMLAnchorElement | null;
		if (!link) return;
		const href = link.getAttribute("href") ?? "";
		if (!href.startsWith("#")) return;
		let dest: string | unknown[] = decodeURIComponent(href.slice(1));
		if (typeof dest === "string" && dest.startsWith("[")) {
			try {
				dest = JSON.parse(dest) as unknown[];
			} catch {
				return;
			}
		} else if (typeof dest === "string" && !isCitationDest(dest)) {
			return;
		}
		const doc = pdfDocumentFor(plugin, link);
		if (!doc) return;
		if (hoverTimer !== null) window.clearTimeout(hoverTimer);
		popover.cancelHide();
		hovered = link;
		const showEntry = async () => {
			hoverTimer = null;
			// PDF++ may show its own bibliography popover: extend that one instead of adding a second.
			if (activeDocument.querySelector(".pdf-plus-bib-popover")) return;
			const key = typeof dest === "string" ? dest : JSON.stringify(dest);
			let perDoc = cache.get(doc);
			if (!perDoc) cache.set(doc, (perDoc = new Map<string, string | null>()));
			let reference = perDoc.get(key);
			if (reference === undefined) {
				try {
					reference = await bibliographyEntry(doc, dest);
				} catch (e) {
					console.debug("Paper Manager++: could not read the bibliography entry", e);
					reference = null;
				}
				perDoc.set(key, reference);
			}
			if (reference && link.isConnected && hovered === link) popover.show(link, reference);
		};
		hoverTimer = window.setTimeout(() => void showEntry(), 450);
		link.addEventListener(
			"mouseleave",
			() => {
				if (hoverTimer !== null) window.clearTimeout(hoverTimer);
				hoverTimer = null;
				if (hovered === link) hovered = null;
				if (popover.el) popover.scheduleHide();
			},
			{ once: true },
		);
	});

	// Add the buttons to PDF++'s bibliography popover when it appears.
	const observer = new MutationObserver((mutations) => {
		if (!plugin.settings.pdf.citationHover) return;
		for (const m of mutations) {
			for (const node of Array.from(m.addedNodes)) {
				if (!(node.instanceOf(HTMLElement))) continue;
				const pop = node.matches(".pdf-plus-bib-popover") ? node : node.querySelector?.(".pdf-plus-bib-popover");
				if (!pop?.instanceOf(HTMLElement) || pop.querySelector(".pm-cite-actions")) continue;
				window.setTimeout(() => {
					const text = (pop.innerText || "").replace(/\s+/g, " ").trim();
					// Inside PDF++'s content element: the popover itself lays its children out in a row.
					const content = pop.querySelector<HTMLElement>(":scope > div:not(.pm-cite-actions)") ?? pop;
					if ((text.length >= 20 || extractReferences(text).length) && !pop.querySelector(".pm-cite-actions")) actions(plugin, content, text, () => undefined);
				}, 300);
			}
		}
	});
	// Hover popovers are direct children of <body>, so the subtree does not need to be watched.
	observer.observe(activeDocument.body, { childList: true });
	plugin.register(() => observer.disconnect());

	plugin.addCommand({
		id: "import-selected-reference",
		name: "Import paper from selected reference",
		callback: () => {
			const editor = plugin.app.workspace.getActiveViewOfType(MarkdownView)?.editor;
			const text = (editor?.getSelection() || window.getSelection()?.toString() || "").replace(/\s+/g, " ").trim();
			if (text.length < 15) {
				new Notice("Select a reference first (e.g. a bibliography entry in a PDF).");
				return;
			}
			void importReference(plugin, text);
		},
	});
}
