/**
 * Attaching a PDF to an existing paper note (drag and drop onto the table, or other features):
 * the PDF is stored in the PDF folder of the import settings under the note's name (the import file
 * name convention), and the note's pdf property is set.
 */
import { editFrontmatter } from "./frontmatter";
import { App, Notice, TFile, normalizePath } from "obsidian";
import { writeKey } from "./paper";
import type { PaperManagerSettings } from "./settings";

function isPdf(data: ArrayBuffer): boolean {
	return new TextDecoder().decode(new Uint8Array(data.slice(0, 5))).startsWith("%PDF");
}

function freePath(app: App, folder: string, name: string): string {
	let path = normalizePath(`${folder ? `${folder}/` : ""}${name}.pdf`);
	for (let i = 2; app.vault.getAbstractFileByPath(path); i++) path = normalizePath(`${folder ? `${folder}/` : ""}${name} ${i}.pdf`);
	return path;
}

/** source: a dropped file from outside Obsidian, or a PDF that is already in the vault (moved and renamed). */
export async function attachPdf(app: App, settings: PaperManagerSettings, note: TFile, source: File | TFile): Promise<boolean> {
	const folder = settings.import.pdfFolder.replace(/\/+$/, "");
	if (folder && !app.vault.getAbstractFileByPath(folder)) await app.vault.createFolder(folder);
	let path: string;
	try {
		if (source instanceof TFile) {
			if (source.extension !== "pdf") throw new Error(`${source.name} is not a PDF`);
			path = source.basename === note.basename && source.parent?.path === (folder || "/") ? source.path : freePath(app, folder, note.basename);
			if (path !== source.path) await app.fileManager.renameFile(source, path);
		} else {
			const data = await source.arrayBuffer();
			if (!isPdf(data)) throw new Error(`${source.name} is not a PDF`);
			path = freePath(app, folder, note.basename);
			await app.vault.createBinary(path, data);
		}
		await editFrontmatter(app, note, (fm: Record<string, unknown>) => {
			fm[writeKey(fm, settings.properties.pdf)] = `[[${path}]]`;
		});
		new Notice(`PDF attached: ${path}`);
		return true;
	} catch (e) {
		new Notice(`Could not attach the PDF: ${e instanceof Error ? e.message : String(e)}`);
		return false;
	}
}
