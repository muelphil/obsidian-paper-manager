/** Actions on papers shared by the base view and the note bar (edit properties, open, copy). */
import { editFrontmatter } from "./frontmatter";
import { App, Notice, PaneType, TFile, WorkspaceLeaf } from "obsidian";
import { formatReferences } from "../features/reference/reference";
import { readPaper, resolvePdf, writeKey, type Paper } from "./paper";
import type { PaperManagerSettings } from "./settings";

async function setProperty(app: App, file: TFile, spec: string, value: unknown): Promise<void> {
	try {
		await editFrontmatter(app, file, (fm: Record<string, unknown>) => {
			fm[writeKey(fm, spec)] = value;
		});
	} catch (e) {
		console.error("Paper Manager++: could not update frontmatter", e);
		new Notice(`Could not update "${file.basename}".`);
	}
}

export function setRating(app: App, settings: PaperManagerSettings, file: TFile, rating: number) {
	return setProperty(app, file, settings.properties.rating, rating);
}

export function setStatus(app: App, settings: PaperManagerSettings, file: TFile, status: string) {
	return setProperty(app, file, settings.properties.status, status);
}

/** Opens the paper note following the "where to open papers" setting (modifier keys win). */
export function openPaper(
	app: App,
	settings: PaperManagerSettings,
	file: TFile,
	modifier: PaneType | boolean = false,
): void {
	const target = modifier || (settings.openMode === "split" ? "split" : false);
	void app.workspace.getLeaf(target).openFile(file);
}

/** Opens the PDF on the left and the paper note on the right. */
export async function openSideBySide(app: App, paper: Paper): Promise<void> {
	const pdf = resolvePdf(app, paper);
	if (!pdf) {
		new Notice(paper.pdfLink ? `PDF not found: ${paper.pdfLink}` : "This paper has no PDF.");
		if (app.workspace.getActiveFile() !== paper.file) await app.workspace.getLeaf("tab").openFile(paper.file);
		return;
	}
	// An existing "PDF left, note right" arrangement is reused instead of splitting again.
	const existing = findSideBySide(app);
	if (existing) {
		await existing.pdf.openFile(pdf);
		await existing.note.openFile(paper.file);
		app.workspace.setActiveLeaf(existing.note, { focus: true });
		return;
	}
	const pdfLeaf = app.workspace.getLeaf("tab");
	await pdfLeaf.openFile(pdf);
	const noteLeaf = app.workspace.createLeafBySplit(pdfLeaf, "vertical");
	await noteLeaf.openFile(paper.file);
	lastPair = { pdf: pdfLeaf, note: noteLeaf };
}

let lastPair: { pdf: WorkspaceLeaf; note: WorkspaceLeaf } | null = null;

function alive(leaf: WorkspaceLeaf): boolean {
	return leaf.view?.containerEl.isConnected === true;
}

/**
 * The pair opened last, if both panes still show a PDF and a markdown note; otherwise any PDF pane in
 * the main area whose neighbouring pane (same split) shows a markdown note — e.g. after a restart.
 */
function findSideBySide(app: App): { pdf: WorkspaceLeaf; note: WorkspaceLeaf } | null {
	if (lastPair && alive(lastPair.pdf) && alive(lastPair.note) && lastPair.pdf.view.getViewType() === "pdf" && lastPair.note.view.getViewType() === "markdown") {
		return lastPair;
	}
	type Node = { parent?: Node; children?: Node[] };
	for (const pdfLeaf of app.workspace.getLeavesOfType("pdf")) {
		if (pdfLeaf.getRoot() !== app.workspace.rootSplit) continue;
		const tabs = (pdfLeaf as unknown as Node).parent;
		const split = tabs?.parent;
		if (!split?.children) continue;
		const index = split.children.indexOf(tabs as Node);
		const neighbour = split.children[index + 1] as unknown as { children?: WorkspaceLeaf[]; currentTab?: number } | undefined;
		const note = neighbour?.children?.[neighbour.currentTab ?? 0];
		if (note && note.view?.getViewType() === "markdown") {
			lastPair = { pdf: pdfLeaf, note };
			return lastPair;
		}
	}
	return null;
}

export async function copyReferences(
	app: App,
	settings: PaperManagerSettings,
	files: TFile[],
): Promise<void> {
	if (files.length === 0) return;
	const text = formatReferences(files.map((f) => readPaper(app, f, settings)));
	try {
		await navigator.clipboard.writeText(text);
		new Notice(files.length === 1 ? "Reference copied." : `${files.length} references copied.`);
	} catch (e) {
		console.error("Paper Manager++: clipboard write failed", e);
		new Notice("Could not write to the clipboard.");
	}
}
